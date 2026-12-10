import type { SessionRecord } from './types.ts'

export interface ChunkModule {
  id: string
  /** Root-relative path, matching the keys recorded by the profile build. */
  key: string
  /** Rendered length in the chunk, after tree-shaking and before minification. */
  renderedLength: number
}

export interface ChunkInput {
  fileName: string
  isEntry: boolean
  isDynamicEntry: boolean
  facadeModuleId: string | null
  imports: string[]
  /** Final (minified) size of the chunk in bytes. */
  bytes: number
  /** Gzipped size of the chunk in bytes. */
  gzipBytes: number
  modules: ChunkModule[]
}

export interface ColdModule {
  key: string
  ids: string[]
  chunk: string
  /** Estimated minified bytes: the module's share of its chunk. */
  bytes: number
  /** Estimated gzipped bytes, by the same share. */
  gzipBytes: number
  /** Share of sessions that used the module. */
  usage: number
  /** Sessions in which the module was loaded. */
  sessions: number
  /** Import chain from an entry to this module (root-relative paths), when known. */
  chain?: string[]
}

export interface HotChunk {
  fileName: string
  /** Share of all sessions that loaded the chunk. */
  loadRate: number
  /** Median ms after navigation start at which the chunk finished evaluating. */
  medianMs: number
  bytes: number
  /** The chunk plus its static imports that are not already in the initial chunks. */
  preload: string[]
}

export interface Analysis {
  sessions: number
  /** False until `minSessions` sessions are recorded: advice is shown but not acted on. */
  enough: boolean
  initialChunks: string[]
  initialBytes: number
  /** Bytes of initial-chunk modules that the profile has data for. */
  measuredBytes: number
  coldBytes: number
  cold: ColdModule[]
  hot: HotChunk[]
  budgetKb?: number
  overBudget: boolean
}

export interface AnalyzeOptions {
  coldUsage: number
  hotLazy: number
  hotWithinMs: number
  minSessions: number
  budgetKb?: number
}

/**
 * @param entryIds Module ids that cannot be made lazy beyond the chunk facades,
 *   such as the `<script type="module">` sources of an HTML entry.
 */
export function analyze(
  chunks: ChunkInput[],
  sessions: SessionRecord[],
  options: AnalyzeOptions,
  entryIds: Iterable<string> = [],
): Analysis {
  const byFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
  const initial = staticClosure(
    chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName),
    byFile,
  )
  const entryModules = new Set(entryIds)
  for (const chunk of chunks) {
    if (chunk.isEntry && chunk.facadeModuleId) entryModules.add(chunk.facadeModuleId)
  }

  // How many sessions loaded each module, used it, or ran its code while loading it.
  const loaded = new Map<string, number>()
  const used = new Map<string, number>()
  const ranWhileLoading = new Set<string>()
  for (const session of sessions) {
    for (const key of Object.keys(session.ready)) loaded.set(key, (loaded.get(key) ?? 0) + 1)
    for (const key of new Set(session.hits)) {
      if (key in session.ready) used.set(key, (used.get(key) ?? 0) + 1)
    }
    for (const key of session.init) ranWhileLoading.add(key)
  }

  // A plugin that splits one file into an eager part and a lazy `file?query` part
  // (TanStack Router's `?tsr-split=component`, for example) leaves a stub that the
  // router needs eagerly. It is already split as far as it goes: never advise on it.
  const splitFiles = new Set<string>()
  for (const chunk of chunks) {
    if (initial.has(chunk.fileName)) continue
    for (const module of chunk.modules) {
      const queryAt = module.key.indexOf('?')
      if (queryAt > 0) splitFiles.add(module.key.slice(0, queryAt))
    }
  }

  let initialBytes = 0
  let measuredBytes = 0
  const coldByKey = new Map<string, ColdModule>()

  for (const fileName of initial) {
    const chunk = byFile.get(fileName)
    if (!chunk) continue
    const rendered = chunk.modules.reduce((sum, m) => sum + m.renderedLength, 0)
    initialBytes += chunk.bytes
    if (rendered === 0) continue

    for (const module of chunk.modules) {
      if (module.renderedLength === 0) continue
      const share = module.renderedLength / rendered
      const bytes = chunk.bytes * share
      const loadedIn = loaded.get(module.key) ?? 0
      if (loadedIn === 0) continue // no profile data: excluded, or has no functions
      const usedIn = used.get(module.key) ?? 0
      // Its functions only ever ran while it loaded (a data module mapping over its items):
      // its exports may still be read, which is not measured, so it cannot be called cold.
      if (usedIn === 0 && ranWhileLoading.has(module.key)) continue
      measuredBytes += bytes
      if (entryModules.has(module.id)) continue // an entry cannot be made lazy
      if (splitFiles.has(module.key)) continue

      const usage = usedIn / loadedIn
      if (usage >= options.coldUsage) continue
      const existing = coldByKey.get(module.key)
      if (existing) {
        existing.ids.push(module.id)
        existing.bytes += bytes
        existing.gzipBytes += chunk.gzipBytes * share
      } else {
        coldByKey.set(module.key, {
          key: module.key,
          ids: [module.id],
          chunk: fileName,
          bytes,
          gzipBytes: chunk.gzipBytes * share,
          usage,
          sessions: loadedIn,
        })
      }
    }
  }

  const cold = [...coldByKey.values()]
    .map((m) => ({ ...m, bytes: Math.round(m.bytes), gzipBytes: Math.round(m.gzipBytes) }))
    .sort((a, b) => b.bytes - a.bytes)
  const coldBytes = cold.reduce((sum, m) => sum + m.bytes, 0)

  const hot: HotChunk[] = []
  for (const chunk of chunks) {
    if (!chunk.isDynamicEntry || initial.has(chunk.fileName)) continue
    const keys = [...new Set(chunk.modules.filter((m) => m.renderedLength > 0).map((m) => m.key))].filter((key) =>
      loaded.has(key),
    )
    if (keys.length === 0 || sessions.length === 0) continue

    const loadTimes: number[] = []
    for (const session of sessions) {
      let first = Infinity
      for (const key of keys) {
        const time = session.ready[key]
        if (time !== undefined && time < first) first = time
      }
      if (first !== Infinity) loadTimes.push(first)
    }
    const loadRate = loadTimes.length / sessions.length
    const medianMs = median(loadTimes)
    if (loadRate >= options.hotLazy && medianMs <= options.hotWithinMs) {
      const preload = [...staticClosure([chunk.fileName], byFile)].filter((file) => !initial.has(file))
      hot.push({ fileName: chunk.fileName, loadRate, medianMs, bytes: chunk.bytes, preload })
    }
  }
  hot.sort((a, b) => b.loadRate - a.loadRate || a.medianMs - b.medianMs)

  const enough = sessions.length >= options.minSessions
  const overBudget = enough && options.budgetKb !== undefined && coldBytes > options.budgetKb * 1000

  return {
    sessions: sessions.length,
    enough,
    initialChunks: [...initial],
    initialBytes,
    measuredBytes: Math.round(measuredBytes),
    coldBytes,
    cold,
    hot,
    budgetKb: options.budgetKb,
    overBudget,
  }
}

/**
 * Shortest chain of static imports from an entry module to `target`,
 * walking importers backwards. Returns null when no entry is reachable.
 */
export function findImportChain(
  target: string,
  getModule: (id: string) => { importers: readonly string[]; isEntry: boolean } | null,
  maxVisited = 20_000,
): string[] | null {
  const parent = new Map<string, string | null>([[target, null]])
  const queue = [target]
  for (let i = 0; i < queue.length && parent.size <= maxVisited; i++) {
    const id = queue[i]!
    const info = getModule(id)
    if (!info) continue
    if (info.isEntry) {
      const chain: string[] = []
      for (let cur: string | null = id; cur !== null; cur = parent.get(cur) ?? null) chain.push(cur)
      return chain
    }
    for (const importer of info.importers) {
      if (parent.has(importer)) continue
      parent.set(importer, id)
      queue.push(importer)
    }
  }
  return null
}

function staticClosure(start: string[], byFile: Map<string, ChunkInput>): Set<string> {
  const seen = new Set<string>()
  const queue = [...start]
  while (queue.length > 0) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const imported of byFile.get(file)?.imports ?? []) queue.push(imported)
  }
  return seen
}

function median(values: number[]): number {
  if (values.length === 0) return Infinity
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}
