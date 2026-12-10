import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { GLOBAL } from '../src/instrument.ts'
import { runtimeScript } from '../src/runtime.ts'

function loadRuntime({ shadowed = false } = {}) {
  const beacons: Array<{ url: string; body: string }> = []
  const listeners: Record<string, () => void> = {}
  const context = vm.createContext({
    performance,
    location: { pathname: '/orders' },
    document: { visibilityState: 'hidden' },
    navigator: {
      sendBeacon: (url: string, body: string) => {
        beacons.push({ url, body })
        return true
      },
    },
    addEventListener: (type: string, listener: () => void) => {
      listeners[type] = listener
    },
  })
  const script = runtimeScript('/app/__split-profiler', 'build-1')
  // In a real chunk the app's own top-level bindings can shadow these globals.
  const code = shadowed
    ? `(function(){var location={},document={},navigator={},performance={},addEventListener=null,fetch=null;${script}})()`
    : script
  vm.runInContext(code, context)
  return { state: (context as Record<string, any>)[GLOBAL], beacons, listeners }
}

it('reads browser globals through globalThis, even when the chunk shadows them', () => {
  const { state, beacons, listeners } = loadRuntime({ shadowed: true })
  state.r['src/a.ts'] = 12
  listeners.pagehide!()
  expect(beacons).toHaveLength(1)
  expect(JSON.parse(beacons[0]!.body)).toMatchObject({ page: '/orders', ready: { 'src/a.ts': 12 } })
})

describe('runtime', () => {
  it('sends a snapshot when the page is hidden, once per change', () => {
    const { state, beacons, listeners } = loadRuntime()
    state.r['src/a.ts'] = 12

    listeners.visibilitychange!()
    listeners.pagehide!() // fires right after: nothing changed, so nothing is sent
    expect(beacons).toHaveLength(1)
    expect(beacons[0]!.url).toBe('/app/__split-profiler')
    expect(JSON.parse(beacons[0]!.body)).toMatchObject({
      v: 1,
      build: 'build-1',
      page: '/orders',
      ready: { 'src/a.ts': 12 },
      hits: [],
      init: [],
    })

    state.h['src/a.ts'] = 1
    listeners.pagehide!()
    expect(beacons).toHaveLength(2)
    const [first, second] = beacons.map((beacon) => JSON.parse(beacon.body))
    expect(second.hits).toEqual(['src/a.ts'])
    expect(second.sid).toBe(first.sid)
  })
})
