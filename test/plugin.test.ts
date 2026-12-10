import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview, type Plugin, type Rolldown } from 'vite'
import { describe, expect, it } from 'vitest'
import splitProfiler, { type SplitProfilerOptions } from '../src/index.ts'
import { appendSession, readSessions } from '../src/store.ts'

const exampleRoot = fileURLToPath(new URL('../example', import.meta.url))

async function buildExample(options: SplitProfilerOptions) {
  const plugin = splitProfiler({ log: false, ...options })
  const result = await build({
    root: exampleRoot,
    configFile: false,
    logLevel: 'silent',
    plugins: [plugin],
    build: { write: false },
  })
  const output = (Array.isArray(result) ? result[0] : result) as Rolldown.RolldownOutput
  const html = output.output.find((file) => file.fileName === 'index.html') as Rolldown.OutputAsset
  const chunks = output.output.filter((file): file is Rolldown.OutputChunk => file.type === 'chunk')
  return { plugin, html: String(html.source), chunks }
}

function recordFixtureSessions(dir: string, count: number) {
  for (let i = 0; i < count; i++) {
    appendSession(dir, {
      v: 1,
      sid: `fixture-${i}`,
      build: 'test',
      page: '/',
      t: 3_000,
      ready: { 'src/main.ts': 30, 'src/header.ts': 20, 'src/export-csv.ts': 25, 'src/dashboard.ts': 80 + i },
      hits: ['src/main.ts', 'src/header.ts', 'src/dashboard.ts'],
      init: [],
    })
  }
}

describe('plugin on the example app', () => {
  it('profile build: instruments app modules and adds the collector to the entry chunk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'split-profiler-'))
    const { html, chunks } = await buildExample({ profile: true, dir })

    // In the JS, not the HTML, so frameworks that render their own HTML get it too.
    expect(html).not.toContain('__SPLIT_PROFILE__')
    const entry = chunks.find((chunk) => chunk.isEntry)!
    expect(entry.code).toMatch(/sendBeacon/)
    expect(entry.code).toMatch(/["'`]\/__split-profiler["'`]/)
    for (const lazy of chunks.filter((chunk) => !chunk.isEntry)) expect(lazy.code).not.toMatch(/sendBeacon/)

    const code = chunks.map((chunk) => chunk.code).join('\n')
    // The minifier may print the key as "…", '…' or `…`.
    const keyLiteral = (key: string) => new RegExp(`["'\`]${key.replaceAll('.', '\\.')}["'\`]`)
    for (const key of ['src/main.ts', 'src/header.ts', 'src/export-csv.ts', 'src/dashboard.ts', 'src/settings.ts']) {
      expect(code).toMatch(keyLiteral(key))
    }
    // data.ts has no functions, so it is left unmeasured.
    expect(code).not.toMatch(keyLiteral('src/data.ts'))
  })

  it('normal build: reports cold modules and preloads hot lazy chunks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'split-profiler-'))
    recordFixtureSessions(dir, 3)
    const { plugin, html, chunks } = await buildExample({
      dir,
      autoPreloadHotChunks: true,
      thresholds: { minSessions: 3 },
    })

    expect(chunks.map((chunk) => chunk.code).join('\n')).not.toContain('__SPLIT_PROFILE__')

    const analysis = plugin.api!.lastAnalysis!
    expect(analysis.sessions).toBe(3)
    // Sizes are measured on the final code, so they match the files Vite writes.
    const entry = chunks.find((chunk) => chunk.isEntry)!
    expect(analysis.initialBytes).toBe(Buffer.byteLength(entry.code))
    expect(analysis.cold.map((module) => module.key)).toEqual(['src/export-csv.ts'])
    expect(analysis.cold[0]!.chain!.slice(-2)).toEqual(['src/main.ts', 'src/export-csv.ts'])
    expect(analysis.cold[0]!.bytes).toBeGreaterThan(0)

    expect(analysis.hot).toHaveLength(1)
    const dashboard = analysis.hot[0]!.fileName
    expect(dashboard).toMatch(/^assets\/dashboard-.+\.js$/)
    expect(html).toMatch(new RegExp(`<link rel="modulepreload" crossorigin href="/${dashboard}">`))
    expect(existsSync(join(dir, 'report.json'))).toBe(true)
  })

  it('normal build: does not preload or enforce budgets before minSessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'split-profiler-'))
    recordFixtureSessions(dir, 2)
    const { html } = await buildExample({
      dir,
      autoPreloadHotChunks: true,
      thresholds: { minSessions: 3 },
      budget: { coldEntryKb: 0.001 },
    })
    expect(html).not.toContain('dashboard-')
  })

  it('preview: saves posted sessions ahead of plugins that handle every request', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'split-profiler-'))
    const outDir = mkdtempSync(join(tmpdir(), 'split-profiler-out-'))
    writeFileSync(join(outDir, 'index.html'), '<!doctype html>')
    const catchAll: Plugin = {
      name: 'catch-all', // like @cloudflare/vite-plugin, which sends every request to the worker
      configurePreviewServer(server) {
        server.middlewares.use((_req, res) => {
          res.statusCode = 404
          res.end()
        })
      },
    }
    const port = 43_000 + Math.floor(Math.random() * 2_000)
    const server = await preview({
      root: exampleRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [catchAll, splitProfiler({ dir, log: false })],
      build: { outDir },
      preview: { port, strictPort: true },
    })
    try {
      const session = { v: 1, sid: 'preview-1', build: 'b', page: '/', t: 10, ready: { 'src/a.ts': 3 }, hits: [], init: [] }
      const ok = await fetch(`http://localhost:${port}/__split-profiler`, {
        method: 'POST',
        body: JSON.stringify(session),
      })
      expect(ok.status).toBe(204)
      const bad = await fetch(`http://localhost:${port}/__split-profiler`, { method: 'POST', body: '{"v":2}' })
      expect(bad.status).toBe(400)
      expect(readSessions(dir)).toEqual([session])
    } finally {
      await server.close()
    }
  })

  it('normal build: fails when cold code exceeds the budget', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'split-profiler-'))
    recordFixtureSessions(dir, 3)
    await expect(
      buildExample({ dir, thresholds: { minSessions: 3 }, budget: { coldEntryKb: 0.001 } }),
    ).rejects.toThrow(/exceeds the 0.001 kB budget/)
  })
})
