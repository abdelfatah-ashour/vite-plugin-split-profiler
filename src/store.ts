import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionRecord } from './types.ts'

export const SESSIONS_FILE = 'sessions.jsonl'

/** Validates an untrusted value (a beacon body, a page snapshot) as a session record. */
export function parseSession(value: unknown): SessionRecord | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.v !== 1 || typeof v.sid !== 'string' || v.sid === '') return null
  if (!v.ready || typeof v.ready !== 'object' || Array.isArray(v.ready)) return null
  if (!Array.isArray(v.hits)) return null

  const ready: Record<string, number> = {}
  for (const [key, time] of Object.entries(v.ready as Record<string, unknown>)) {
    if (typeof time === 'number' && Number.isFinite(time)) ready[key] = time
  }
  return {
    v: 1,
    sid: v.sid,
    build: typeof v.build === 'string' ? v.build : '',
    page: typeof v.page === 'string' ? v.page : '',
    t: typeof v.t === 'number' && Number.isFinite(v.t) ? v.t : 0,
    ready,
    hits: v.hits.filter((hit): hit is string => typeof hit === 'string'),
    init: Array.isArray(v.init) ? v.init.filter((key): key is string => typeof key === 'string') : [],
  }
}

export function appendSession(dir: string, record: SessionRecord): void {
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, SESSIONS_FILE), JSON.stringify(record) + '\n')
}

/**
 * Reads every recorded session. A page sends a new snapshot each time it is
 * hidden, so for each session id only the latest snapshot (largest `t`) is kept.
 */
export function readSessions(dir: string): SessionRecord[] {
  const file = join(dir, SESSIONS_FILE)
  if (!existsSync(file)) return []
  const latest = new Map<string, SessionRecord>()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let record: SessionRecord | null
    try {
      record = parseSession(JSON.parse(line))
    } catch {
      continue
    }
    if (!record) continue
    const previous = latest.get(record.sid)
    if (!previous || record.t >= previous.t) latest.set(record.sid, record)
  }
  return [...latest.values()]
}
