import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { appendSession, parseSession } from './store.ts'

/** Anything with Playwright's (or Puppeteer's) `page.evaluate`. */
export interface PageLike {
  evaluate(fn: () => unknown): Promise<unknown>
}

export interface RecordOptions {
  /** Vite root the sessions belong to. @default process.cwd() */
  root?: string
  /** Same as the plugin's `dir` option. @default '.split-profile' */
  dir?: string
}

/**
 * Saves the current page's session from a profile build. Call it at the end
 * of an e2e test, before the page closes. Returns false when the page is not
 * a profile build. Sessions also sent by the page's own beacon share its id,
 * so they are not counted twice.
 *
 * @example
 * test.afterEach(async ({ page }) => { await recordSplitProfile(page) })
 */
export async function recordSplitProfile(page: PageLike, options: RecordOptions = {}): Promise<boolean> {
  // Runs in the page: it is serialised, so it must not use anything from this module's scope.
  // The global's name is written out here; a test checks that it matches GLOBAL.
  const snapshot = await page.evaluate(() => {
    const state = (globalThis as Record<string, any>)['__SPLIT_PROFILE__']
    if (!state) return null
    if (typeof state.snapshot === 'function') return state.snapshot()
    return {
      v: 1,
      sid: '',
      build: '',
      page: location.pathname,
      t: Math.round(performance.now()),
      ready: state.r,
      hits: Object.keys(state.h),
      init: Object.keys(state.e ?? {}),
    }
  })

  if (!snapshot || typeof snapshot !== 'object') return false
  const raw = snapshot as { sid?: unknown }
  if (!raw.sid) raw.sid = randomUUID()
  const record = parseSession(raw)
  if (!record) return false
  appendSession(resolve(options.root ?? process.cwd(), options.dir ?? '.split-profile'), record)
  return true
}
