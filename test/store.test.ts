import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GLOBAL } from '../src/instrument.ts'
import { recordSplitProfile } from '../src/playwright.ts'
import { appendSession, parseSession, readSessions, SESSIONS_FILE } from '../src/store.ts'

const tempDir = () => mkdtempSync(join(tmpdir(), 'split-profiler-'))

describe('store', () => {
  it('rejects malformed records and drops bad fields', () => {
    expect(parseSession(null)).toBeNull()
    expect(parseSession({ v: 2, sid: 'x', ready: {}, hits: [] })).toBeNull()
    expect(parseSession({ v: 1, sid: '', ready: {}, hits: [] })).toBeNull()
    expect(parseSession({ v: 1, sid: 'x', ready: [], hits: [] })).toBeNull()
    expect(parseSession({ v: 1, sid: 'x', ready: { a: 1, b: 'no' }, hits: ['a', 3] })).toEqual({
      v: 1,
      sid: 'x',
      build: '',
      page: '',
      t: 0,
      ready: { a: 1 },
      hits: ['a'],
      init: [],
    })
  })

  it('keeps only the latest snapshot of each session and skips broken lines', () => {
    const dir = tempDir()
    const base = { v: 1 as const, build: 'b', page: '/', ready: { a: 1 }, init: [] }
    appendSession(dir, { ...base, sid: 's1', t: 100, hits: [] })
    appendSession(dir, { ...base, sid: 's2', t: 50, hits: [] })
    appendSession(dir, { ...base, sid: 's1', t: 900, hits: ['a'] })
    writeFileSync(join(dir, SESSIONS_FILE), '{not json\n', { flag: 'a' })

    const sessions = readSessions(dir).sort((a, b) => a.sid.localeCompare(b.sid))
    expect(sessions.map((s) => [s.sid, s.t, s.hits])).toEqual([
      ['s1', 900, ['a']],
      ['s2', 50, []],
    ])
  })

  it('returns no sessions when nothing was recorded', () => {
    expect(readSessions(join(tempDir(), 'missing'))).toEqual([])
  })
})

describe('recordSplitProfile', () => {
  // The fake page runs the function in this process, like page.evaluate does in the browser.
  const page = { evaluate: async (fn: () => unknown) => fn() }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('saves the snapshot of a profile build page', async () => {
    const root = tempDir()
    vi.stubGlobal(GLOBAL, {
      h: {},
      r: {},
      snapshot: () => ({ v: 1, sid: 'abc', build: 'b', page: '/', t: 10, ready: { 'src/a.ts': 3 }, hits: ['src/a.ts'] }),
    })
    expect(await recordSplitProfile(page, { root })).toBe(true)
    expect(readSessions(join(root, '.split-profile'))).toEqual([
      { v: 1, sid: 'abc', build: 'b', page: '/', t: 10, ready: { 'src/a.ts': 3 }, hits: ['src/a.ts'], init: [] },
    ])
  })

  it('works without the inline runtime and gives the session an id', async () => {
    const root = tempDir()
    vi.stubGlobal(GLOBAL, { h: { 'src/a.ts': 1 }, r: { 'src/a.ts': 3 } })
    vi.stubGlobal('location', { pathname: '/orders' })
    expect(await recordSplitProfile(page, { root, dir: 'profile' })).toBe(true)
    const [session] = readSessions(join(root, 'profile'))
    expect(session).toMatchObject({ page: '/orders', ready: { 'src/a.ts': 3 }, hits: ['src/a.ts'] })
    expect(session!.sid).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('returns false on a page that is not a profile build', async () => {
    expect(await recordSplitProfile(page, { root: tempDir() })).toBe(false)
  })
})
