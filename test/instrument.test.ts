import vm from 'node:vm'
import { parseAst, parseSync } from 'vite'
import { describe, expect, it } from 'vitest'
import { GLOBAL, instrument } from '../src/instrument.ts'

type Ast = Parameters<typeof instrument>[1]

// Rolldown's `this.parse` may or may not keep ParenthesizedExpression nodes; cover both.
const parsers: Array<[string, (code: string) => Ast]> = [
  ['parseAst', (code) => parseAst(code) as unknown as Ast],
  ['parseSync (preserveParens)', (code) => parseSync('m.js', code, { preserveParens: true }).program as unknown as Ast],
]

function run(code: string) {
  const context = vm.createContext({ performance })
  vm.runInContext(code, context)
  return context as Record<string, any>
}

describe.each(parsers)('instrument with %s', (_name, parse) => {
  const transform = (code: string, key = 'src/m.ts') => instrument(code, parse(code), key, '/root/' + key)

  it('records a hit only for calls made after the module finished evaluating', () => {
    const source = `
      "use strict";
      const label = "héllo 🎉";
      const helper = () => 1;
      function init() { return helper() }
      const value = init();
      const asObject = (x) => ({ x, label });
      const nested = (a) => (b) => a + b;
      class Box { get size() { return 1 } method() { return 2 } }
      globalThis.later = () => asObject(value).x + nested(1)(2) + new Box().method();
    `
    const result = transform(source)!
    expect(result.functions).toBe(8)

    const context = run(result.code)
    const state = context[GLOBAL]
    expect(state.r['src/m.ts']).toBeGreaterThan(0)
    expect(state.h['src/m.ts']).toBeUndefined() // init() ran during evaluation only…
    expect(state.e['src/m.ts']).toBe(1) // …which is recorded separately

    expect(context.later()).toBe(1 + 3 + 2)
    expect(state.h['src/m.ts']).toBe(1)
  })

  it('keeps directives first and produces valid module code', () => {
    const source = `"use client"
import { a } from './a.js'
export function f() { "use strict"; return a }
export const g = async () => await f()
export default () => ({ ok: true })
`
    const result = transform(source)!
    const program = parseAst(result.code) as unknown as { body: Array<{ directive?: string }> }
    expect(program.body[0]!.directive).toBe('use client')
    expect(result.code).toMatch(/"use strict";;__spState\$/)
  })

  it('leaves modules without functions alone', () => {
    expect(transform('export const table = { a: 1, b: [1, 2, 3] }')).toBeNull()
  })

  it('returns a source map', () => {
    const result = transform('export function f() { return 1 }')!
    expect(result.map.sources).toEqual(['/root/src/m.ts'])
    expect(result.map.mappings.length).toBeGreaterThan(0)
  })
})
