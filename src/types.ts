import type { FilterPattern } from 'vite'

export interface SplitProfilerOptions {
  /**
   * Build an instrumented "profile" bundle that records which modules each
   * session uses, instead of analysing the build.
   * @default process.env.SPLIT_PROFILE === '1'
   */
  profile?: boolean
  /** Modules to measure, resolved against the Vite root. @default ['src/**'] */
  include?: FilterPattern
  /** Modules never to measure. @default [/node_modules/] */
  exclude?: FilterPattern
  /** Folder for recorded sessions and the report, relative to the Vite root. @default '.split-profile' */
  dir?: string
  /** URL path that the profile build posts sessions to; `vite preview` serves it. @default '/__split-profiler' */
  endpoint?: string
  thresholds?: Thresholds
  budget?: Budget
  /**
   * Add `<link rel="modulepreload">` to the HTML for lazy chunks that load on
   * almost every visit, so they stop costing an extra round trip.
   * @default false
   */
  autoPreloadHotChunks?: boolean
  /** Print the report in the terminal after a build. @default true */
  log?: boolean
}

export interface Thresholds {
  /** A module in the initial chunks is cold when fewer than this share of sessions use it. @default 0.05 */
  coldUsage?: number
  /** A lazy chunk is hot when at least this share of sessions load it… @default 0.9 */
  hotLazy?: number
  /** …with a median load time no later than this many ms after navigation start. @default 2000 */
  hotWithinMs?: number
  /** Give no advice, preload nothing and enforce no budget until this many sessions are recorded. @default 5 */
  minSessions?: number
}

export interface Budget {
  /** Fail the build when cold code in the initial chunks exceeds this many kB (minified, estimated). */
  coldEntryKb?: number
}

/** One recorded page session, as stored in `sessions.jsonl`. */
export interface SessionRecord {
  v: 1
  /** Session id. A later record with the same id replaces an earlier one. */
  sid: string
  /** Id of the profile build that produced the session. */
  build: string
  /** `location.pathname` of the page. */
  page: string
  /** ms since navigation start when the snapshot was taken. */
  t: number
  /** Module key → ms since navigation start when the module finished evaluating. */
  ready: Record<string, number>
  /** Keys of modules whose functions ran after the module finished evaluating. */
  hits: string[]
  /**
   * Keys of modules whose functions ran while the module was still evaluating,
   * such as `items.map(…)` in a data module. Missing in sessions from older builds.
   */
  init: string[]
}
