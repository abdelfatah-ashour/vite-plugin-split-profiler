import { describe, expect, it } from 'vitest'
import { analyze, findImportChain, type AnalyzeOptions, type ChunkInput } from '../src/analyze.ts'
import { shortChain } from '../src/report.ts'
import type { SessionRecord } from '../src/types.ts'

const options: AnalyzeOptions = { coldUsage: 0.05, hotLazy: 0.9, hotWithinMs: 2000, minSessions: 3 }

const chunks: ChunkInput[] = [
  {
    fileName: 'assets/index.js',
    isEntry: true,
    isDynamicEntry: false,
    facadeModuleId: '/app/src/main.ts',
    imports: ['assets/vendor.js'],
    bytes: 10_000,
    gzipBytes: 4_000,
    modules: [
      { id: '/app/src/main.ts', key: 'src/main.ts', renderedLength: 1_000 },
      { id: '/app/src/header.ts', key: 'src/header.ts', renderedLength: 1_000 },
      { id: '/app/src/export.ts', key: 'src/export.ts', renderedLength: 6_000 },
      { id: '/app/src/constants.ts', key: 'src/constants.ts', renderedLength: 2_000 },
    ],
  },
  {
    fileName: 'assets/vendor.js',
    isEntry: false,
    isDynamicEntry: false,
    facadeModuleId: null,
    imports: [],
    bytes: 5_000,
    gzipBytes: 2_000,
    modules: [{ id: '/app/node_modules/lib/index.js', key: 'node_modules/lib/index.js', renderedLength: 5_000 }],
  },
  {
    fileName: 'assets/dashboard.js',
    isEntry: false,
    isDynamicEntry: true,
    facadeModuleId: '/app/src/dashboard.ts',
    imports: ['assets/index.js', 'assets/charts.js'],
    bytes: 3_000,
    gzipBytes: 1_000,
    modules: [{ id: '/app/src/dashboard.ts', key: 'src/dashboard.ts', renderedLength: 3_000 }],
  },
  {
    fileName: 'assets/charts.js',
    isEntry: false,
    isDynamicEntry: false,
    facadeModuleId: null,
    imports: [],
    bytes: 8_000,
    gzipBytes: 3_000,
    modules: [{ id: '/app/src/charts.ts', key: 'src/charts.ts', renderedLength: 8_000 }],
  },
  {
    fileName: 'assets/settings.js',
    isEntry: false,
    isDynamicEntry: true,
    facadeModuleId: '/app/src/settings.ts',
    imports: ['assets/index.js'],
    bytes: 2_000,
    gzipBytes: 800,
    modules: [{ id: '/app/src/settings.ts', key: 'src/settings.ts', renderedLength: 2_000 }],
  },
]

function session(
  sid: string,
  extra: { ready?: Record<string, number>; hits?: string[]; init?: string[] } = {},
): SessionRecord {
  return {
    v: 1,
    sid,
    build: 'b',
    page: '/',
    t: 5_000,
    ready: { 'src/main.ts': 20, 'src/header.ts': 15, 'src/export.ts': 18, 'src/dashboard.ts': 60, ...extra.ready },
    hits: ['src/main.ts', 'src/header.ts', 'src/dashboard.ts', ...(extra.hits ?? [])],
    init: extra.init ?? [],
  }
}

describe('analyze', () => {
  const sessions = [
    session('a'),
    session('b'),
    session('c'),
    session('d', { ready: { 'src/settings.ts': 4_000 }, hits: ['src/settings.ts'] }),
  ]

  it('reports initial-chunk modules that sessions load but do not use', () => {
    const result = analyze(chunks, sessions, options)
    expect(result.enough).toBe(true)
    expect(result.initialChunks.sort()).toEqual(['assets/index.js', 'assets/vendor.js'])
    expect(result.cold.map((m) => m.key)).toEqual(['src/export.ts'])
    expect(result.cold[0]).toMatchObject({ bytes: 6_000, gzipBytes: 2_400, usage: 0, sessions: 4 })
    // constants.ts and the vendor lib have no profile data: not measured, not blamed.
    expect(result.measuredBytes).toBe(8_000)
    expect(result.coldBytes).toBe(6_000)
  })

  it('never reports the entry module itself', () => {
    const lazyEntry = sessions.map((s) => ({ ...s, hits: s.hits.filter((h) => h !== 'src/main.ts') }))
    expect(analyze(chunks, lazyEntry, options).cold.map((m) => m.key)).not.toContain('src/main.ts')
  })

  it('never reports modules passed as entries, such as scripts an HTML entry loads', () => {
    expect(analyze(chunks, sessions, options, ['/app/src/export.ts']).cold).toEqual([])
  })

  it('does not call a module cold when its code only ran while it loaded (a data module)', () => {
    const dataModule = sessions.map((s) => ({ ...s, init: ['src/export.ts'] }))
    const result = analyze(chunks, dataModule, options)
    expect(result.cold).toEqual([])
    expect(result.measuredBytes).toBe(2_000) // left out of "measured" too
  })

  it('skips the eager stub of a file whose other part a plugin moved to a lazy chunk', () => {
    const split: ChunkInput = {
      fileName: 'assets/export-component.js',
      isEntry: false,
      isDynamicEntry: true,
      facadeModuleId: '/app/src/export.ts?tsr-split=component',
      imports: ['assets/index.js'],
      bytes: 1_000,
      gzipBytes: 500,
      modules: [{ id: '/app/src/export.ts?tsr-split=component', key: 'src/export.ts?tsr-split=component', renderedLength: 1_000 }],
    }
    expect(analyze([...chunks, split], sessions, options).cold).toEqual([])
  })

  it('finds lazy chunks that load early in nearly every session, with what to preload', () => {
    const result = analyze(chunks, sessions, options)
    expect(result.hot).toEqual([
      {
        fileName: 'assets/dashboard.js',
        loadRate: 1,
        medianMs: 60,
        bytes: 3_000,
        preload: ['assets/dashboard.js', 'assets/charts.js'],
      },
    ])
  })

  it('does not call a lazy chunk hot when it loads late or rarely', () => {
    const late = sessions.map((s) => ({ ...s, ready: { ...s.ready, 'src/dashboard.ts': 9_000 } }))
    expect(analyze(chunks, late, options).hot).toEqual([])
    const { 'src/dashboard.ts': _skipped, ...withoutDashboard } = session('e').ready
    const rare = [...sessions, { ...session('e'), ready: withoutDashboard }]
    expect(analyze(chunks, rare, options).hot).toEqual([]) // 4 of 5 sessions = 80% < 90%
  })

  it('flags a budget only once there are enough sessions', () => {
    expect(analyze(chunks, sessions, { ...options, budgetKb: 5 }).overBudget).toBe(true)
    expect(analyze(chunks, sessions, { ...options, budgetKb: 7 }).overBudget).toBe(false)
    const few = analyze(chunks, sessions.slice(0, 2), { ...options, budgetKb: 5 })
    expect(few.enough).toBe(false)
    expect(few.overBudget).toBe(false)
  })
})

describe('findImportChain', () => {
  const graph: Record<string, { importers: string[]; isEntry: boolean }> = {
    main: { importers: [], isEntry: true },
    app: { importers: ['main'], isEntry: false },
    toolbar: { importers: ['app'], isEntry: false },
    button: { importers: ['toolbar', 'menu'], isEntry: false },
    menu: { importers: ['app'], isEntry: false },
    orphan: { importers: [], isEntry: false },
  }
  const get = (id: string) => graph[id] ?? null

  it('returns the shortest chain from an entry', () => {
    expect(findImportChain('button', get)).toEqual(['main', 'app', 'toolbar', 'button'])
  })

  it('returns null when no entry imports the module', () => {
    expect(findImportChain('orphan', get)).toBeNull()
  })

  it('is shown from the first module of the app itself', () => {
    expect(
      shortChain([
        'node_modules/@tanstack/react-start/dist/plugin/default-entry/client.tsx',
        'node_modules/@tanstack/start-client-core/dist/esm/client/hydrateStart.js',
        'src/router.tsx',
        'src/routes/privacy.tsx',
      ]),
    ).toEqual(['…', 'src/router.tsx', 'src/routes/privacy.tsx'])
    expect(shortChain(['index.html', 'src/main.ts'])).toEqual(['index.html', 'src/main.ts'])
  })

  it('keeps only where a dependency is entered and the module itself', () => {
    expect(
      shortChain([
        'node_modules/@tanstack/react-start/client.tsx',
        'src/lib/schema.ts',
        'node_modules/zod/index.js',
        'node_modules/zod/v4/classic/external.js',
        'node_modules/zod/v4/core/to-json-schema.js',
      ]),
    ).toEqual(['…', 'src/lib/schema.ts', 'node_modules/zod/index.js', '…', 'node_modules/zod/v4/core/to-json-schema.js'])
    expect(shortChain(['node_modules/a/entry.js', 'node_modules/a/b.js', 'node_modules/a/c.js', 'node_modules/d/e.js'])).toEqual([
      'node_modules/a/entry.js',
      '…',
      'node_modules/d/e.js',
    ])
  })
})
