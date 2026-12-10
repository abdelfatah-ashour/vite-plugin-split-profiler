import MagicString, { type SourceMap } from 'magic-string'

/** Global object that the profile build records into. */
export const GLOBAL = '__SPLIT_PROFILE__'

const STATE = '__spState$'
const KEY = '__spKey$'

/**
 * Creates the shared state, or fills in what is missing when the collector or
 * another module created it first. `h`: used, `r`: ready time, `e`: ran while loading.
 */
export function stateInit(target: string): string {
  return (
    `${target}=globalThis.${GLOBAL}||(globalThis.${GLOBAL}={});` +
    `${target}.h=${target}.h||{};${target}.r=${target}.r||{};${target}.e=${target}.e||{};`
  )
}

/**
 * Marks the module as used once it has finished evaluating. Calls made while it
 * initialises only mark `e`: they show the module runs code, not that anyone uses it.
 * `STATE &&` guards against calls that arrive before the preamble ran (import cycles).
 */
const HIT = `${STATE}&&(${STATE}.r[${KEY}]?${STATE}.h[${KEY}]=1:${STATE}.e[${KEY}]=1)`

interface AstNode {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

export interface InstrumentResult {
  code: string
  map: SourceMap
  /** Number of functions that received a usage marker. */
  functions: number
}

/**
 * Adds usage markers to every function in a module, plus a preamble and an
 * end-of-module "ready" marker. Returns null when the module has no functions,
 * since usage cannot be measured there; such modules are reported as unmeasured.
 */
export function instrument(code: string, ast: AstNode, key: string, id: string): InstrumentResult | null {
  const s = new MagicString(code)
  let functions = 0

  walk(ast, (node) => {
    if (
      node.type !== 'FunctionDeclaration' &&
      node.type !== 'FunctionExpression' &&
      node.type !== 'ArrowFunctionExpression'
    ) {
      return
    }
    const body = node.body as AstNode | null | undefined
    if (!body) return
    functions++
    if (body.type === 'BlockStatement') {
      const at = afterDirectives(body.body as AstNode[], body.start + 1)
      s.appendLeft(at.pos, `${at.afterDirective ? ';' : ''}${HIT};`)
    } else {
      // Expression-bodied arrow: `x => expr` becomes `x => (HIT, expr)`.
      s.prependRight(body.start, `(${HIT},`)
      s.appendLeft(body.end, ')')
    }
  })

  if (functions === 0) return null

  const program = ast.body as AstNode[]
  const top = afterDirectives(program, 0)
  const preamble =
    `${top.afterDirective ? ';' : ''}var ${STATE},${KEY}=${JSON.stringify(key)};${stateInit(STATE)}`
  if (top.pos === 0) s.prepend(preamble)
  else s.appendLeft(top.pos, preamble)

  s.append(
    // globalThis.performance: the module may have its own `performance` binding.
    `\n;${STATE}&&!${STATE}.r[${KEY}]&&(${STATE}.r[${KEY}]=Math.max(1,Math.round(globalThis.performance.now())));\n`,
  )

  return {
    code: s.toString(),
    map: s.generateMap({ hires: 'boundary', source: id, includeContent: true }),
    functions,
  }
}

/** Position right after a leading run of directives ("use strict", "use client"…), or `fallback`. */
function afterDirectives(statements: AstNode[], fallback: number): { pos: number; afterDirective: boolean } {
  let pos = fallback
  let afterDirective = false
  for (const statement of statements) {
    if (statement.type !== 'ExpressionStatement' || typeof statement.directive !== 'string') break
    pos = statement.end
    afterDirective = true
  }
  return { pos, afterDirective }
}

function walk(node: unknown, visit: (node: AstNode) => void): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  const n = node as AstNode
  if (typeof n.type === 'string') visit(n)
  for (const key in n) {
    if (key === 'loc' || key === 'range') continue
    const value = n[key]
    if (value && typeof value === 'object') walk(value, visit)
  }
}
