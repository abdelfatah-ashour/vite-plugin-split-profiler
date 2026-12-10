import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import MagicString from 'magic-string'
import { createFilter, type HtmlTagDescriptor, type Plugin, type ResolvedConfig, type Rolldown } from 'vite'
import { analyze, findImportChain, type Analysis, type AnalyzeOptions, type ChunkInput } from './analyze.ts'
import { instrument } from './instrument.ts'
import { moduleKey as toModuleKey } from './key.ts'
import { formatReport } from './report.ts'
import { runtimeScript } from './runtime.ts'
import { appendSession, parseSession, readSessions, SESSIONS_FILE } from './store.ts'
import type { SplitProfilerOptions } from './types.ts'

export type { Analysis, ColdModule, HotChunk } from './analyze.ts'
export type { Budget, SessionRecord, SplitProfilerOptions, Thresholds } from './types.ts'

const MAX_BODY_BYTES = 5_000_000

export interface SplitProfilerApi {
  /** The analysis of the most recent client build, if one ran with recorded sessions. */
  readonly lastAnalysis: Analysis | undefined
}

export default function splitProfiler(options: SplitProfilerOptions = {}): Plugin<SplitProfilerApi> {
  const profile = options.profile ?? process.env.SPLIT_PROFILE === '1'
  const log = options.log ?? true
  const analyzeOptions: AnalyzeOptions = {
    coldUsage: options.thresholds?.coldUsage ?? 0.05,
    hotLazy: options.thresholds?.hotLazy ?? 0.9,
    hotWithinMs: options.thresholds?.hotWithinMs ?? 2000,
    minSessions: options.thresholds?.minSessions ?? 5,
    budgetKb: options.budget?.coldEntryKb,
  }

  let config: ResolvedConfig
  let dir: string
  let endpointUrl: string
  let filter: (id: unknown) => boolean
  let buildId = ''
  let instrumented = 0
  let pendingLog: string | undefined
  let lastAnalysis: Analysis | undefined

  const moduleKey = (id: string): string => toModuleKey(config.root, id)

  const analysisFor = (
    bundle: Rolldown.OutputBundle,
    { entryIds, gzip }: { entryIds?: Iterable<string>; gzip: boolean },
  ): Analysis | null => {
    const sessions = readSessions(dir)
    if (sessions.length === 0) return null
    return analyze(toChunkInputs(bundle, moduleKey, gzip), sessions, analyzeOptions, entryIds)
  }

  return {
    name: 'vite-plugin-split-profiler',
    // Run after framework plugins, so every module is plain JavaScript by now.
    enforce: 'post',

    api: {
      get lastAnalysis() {
        return lastAnalysis
      },
    },

    configResolved(resolved) {
      config = resolved
      dir = resolve(config.root, options.dir ?? '.split-profile')
      filter = createFilter(options.include ?? ['src/**'], options.exclude ?? [/node_modules/], {
        resolve: config.root,
      })
      const endpoint = '/' + (options.endpoint ?? '/__split-profiler').replace(/^\/+/, '')
      endpointUrl = config.base.startsWith('/') ? config.base.replace(/\/+$/, '') + endpoint : endpoint
    },

    buildStart() {
      if (profile) buildId = Date.now().toString(36)
      instrumented = 0
    },

    transform(code, id) {
      if (!profile || config.command !== 'build') return null
      if (this.environment.config.consumer !== 'client') return null
      if (id.startsWith('\0') || !filter(id.split('?', 1)[0])) return null

      let ast: unknown
      try {
        ast = this.parse(code)
      } catch {
        return null // not JavaScript (or not parseable): leave it unmeasured
      }
      const result = instrument(code, ast as Parameters<typeof instrument>[1], moduleKey(id), id)
      if (!result) return null
      instrumented++
      return { code: result.code, map: result.map }
    },

    // The collector goes into the entry chunks rather than the HTML, so it also works when a
    // framework renders the HTML itself (SSR, TanStack Start, SvelteKit…).
    renderChunk(code, chunk) {
      if (!profile || !chunk.isEntry || this.environment.config.consumer !== 'client') return null
      const s = new MagicString(code)
      s.prepend(runtimeScript(endpointUrl, buildId) + '\n')
      return { code: s.toString(), map: s.generateMap({ hires: 'boundary' }) }
    },

    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (config.command !== 'build' || profile) return
        if (!options.autoPreloadHotChunks || !ctx.bundle) return
        // Only the hot-chunk list is needed here; sizes are measured later, on the final code.
        const analysis = analysisFor(ctx.bundle, { gzip: false })
        if (!analysis?.enough) return
        const files = [...new Set(analysis.hot.flatMap((chunk) => chunk.preload))]
        return files.map(
          (file): HtmlTagDescriptor => ({
            tag: 'link',
            attrs: { rel: 'modulepreload', crossorigin: true, href: config.base + file },
            injectTo: 'head',
          }),
        )
      },
    },

    generateBundle: {
      // After Vite's own generateBundle work, so chunk sizes match the files written to disk.
      order: 'post',
      handler(_outputOptions, bundle) {
        if (this.environment.config.consumer !== 'client') return

        if (profile) {
          pendingLog = profileBuildMessage(instrumented, relative(process.cwd(), join(dir, SESSIONS_FILE)))
          return
        }

        // Scripts that an HTML entry loads directly run on every visit and cannot be made lazy.
        const entryIds: string[] = []
        for (const id of this.getModuleIds()) {
          const info = this.getModuleInfo(id)
          if (!info) continue
          const loadedByHtml = info.importers.some((importer) => {
            return importer.split('?', 1)[0]!.endsWith('.html') && this.getModuleInfo(importer)?.isEntry
          })
          if (info.isEntry || loadedByHtml) entryIds.push(id)
        }

        const analysis = analysisFor(bundle, { entryIds, gzip: true })
        if (!analysis) {
          pendingLog =
            `\nsplit-profiler: no recorded sessions in ${relative(process.cwd(), dir) || '.'} yet. ` +
            'Run a profile build (SPLIT_PROFILE=1) to collect some.\n'
          return
        }

        for (const module of analysis.cold) {
          const chain = findImportChain(module.ids[0]!, (id) => {
            const info = this.getModuleInfo(id)
            return info ? { importers: info.importers, isEntry: info.isEntry } : null
          })
          if (chain) module.chain = chain.map(moduleKey)
        }
        lastAnalysis = analysis

        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'report.json'), JSON.stringify(analysis, null, 2) + '\n')

        const text = formatReport(analysis, analyzeOptions, {
          preloaded: Boolean(options.autoPreloadHotChunks) && analysis.enough,
        })
        if (analysis.overBudget) {
          config.logger.info(text)
          this.error(
            `split-profiler: ${(analysis.coldBytes / 1000).toFixed(2)} kB of cold code in the initial chunks ` +
              `exceeds the ${analysis.budgetKb} kB budget.`,
          )
        }
        pendingLog = text
      },
    },

    // Printed at the very end, after Vite's list of output files.
    closeBundle() {
      if (pendingLog && log) config.logger.info(pendingLog)
      pendingLog = undefined
    },

    // 'pre': ahead of plugins that send every request to their own runtime (Cloudflare, for example).
    configurePreviewServer: {
      order: 'pre',
      handler(server) {
        server.middlewares.use((req, res, next) => {
          if (req.method !== 'POST' || req.url?.split('?', 1)[0] !== endpointUrl) return next()
          const parts: Buffer[] = []
          let size = 0
          req.on('data', (part: Buffer) => {
            size += part.length
            if (size <= MAX_BODY_BYTES) parts.push(part)
          })
          req.on('end', () => {
            let record = null
            try {
              if (size <= MAX_BODY_BYTES) record = parseSession(JSON.parse(Buffer.concat(parts).toString('utf8')))
            } catch {
              record = null
            }
            if (!record) {
              res.statusCode = size > MAX_BODY_BYTES ? 413 : 400
              res.end()
              return
            }
            appendSession(dir, record)
            if (log) {
              config.logger.info(
                `split-profiler: saved session ${record.sid.slice(0, 8)} (${record.page}, ` +
                  `${Object.keys(record.ready).length} modules loaded, ${record.hits.length} used)`,
                { timestamp: true },
              )
            }
            res.statusCode = 204
            res.end()
          })
        })
      },
    },
  }
}

function toChunkInputs(
  bundle: Rolldown.OutputBundle,
  moduleKey: (id: string) => string,
  gzip: boolean,
): ChunkInput[] {
  const chunks: ChunkInput[] = []
  for (const output of Object.values(bundle)) {
    if (output.type !== 'chunk') continue
    chunks.push({
      fileName: output.fileName,
      isEntry: output.isEntry,
      isDynamicEntry: output.isDynamicEntry,
      facadeModuleId: output.facadeModuleId,
      imports: output.imports,
      bytes: Buffer.byteLength(output.code),
      gzipBytes: gzip ? gzipSync(output.code).length : 0,
      modules: Object.entries(output.modules)
        .filter(([id]) => !id.startsWith('\0'))
        .map(([id, module]) => ({ id, key: moduleKey(id), renderedLength: module.renderedLength })),
    })
  }
  return chunks
}

function profileBuildMessage(instrumented: number, sessionsFile: string): string {
  return [
    '',
    `split-profiler: PROFILE BUILD. ${instrumented} module(s) instrumented. Do not deploy this build.`,
    '  1. Serve it with `vite preview`. Sessions are saved to ' + sessionsFile + '.',
    '  2. Use the app, or run your e2e suite and call recordSplitProfile(page) after each test.',
    '  3. Build normally to get the report.',
    '',
  ].join('\n')
}
