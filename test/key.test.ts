import { describe, expect, it } from 'vitest'
import { moduleKey } from '../src/key.ts'

describe('moduleKey', () => {
  it('is the root-relative path', () => {
    expect(moduleKey('/app', '/app/src/routes/about.tsx')).toBe('src/routes/about.tsx')
  })

  it('keeps the query, so split sub-modules get their own key', () => {
    expect(moduleKey('/app', '/app/src/routes/about.tsx?tsr-split=component')).toBe(
      'src/routes/about.tsx?tsr-split=component',
    )
    expect(moduleKey('/app', '/app/src/App.vue?vue&type=script&setup=true&lang.ts')).toBe(
      'src/App.vue?vue&type=script&setup=true&lang.ts',
    )
  })

  it('leaves non-path ids alone', () => {
    expect(moduleKey('/app', 'virtual:tanstack-start-client-entry')).toBe('virtual:tanstack-start-client-entry')
  })
})
