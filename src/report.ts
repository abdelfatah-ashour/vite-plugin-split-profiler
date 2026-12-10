import { styleText } from 'node:util'
import type { Analysis, AnalyzeOptions } from './analyze.ts'

const MAX_ROWS = 15

export function formatReport(analysis: Analysis, options: AnalyzeOptions, { preloaded = false } = {}): string {
  const bold = (text: string) => styleText('bold', text)
  const dim = (text: string) => styleText('dim', text)
  const yellow = (text: string) => styleText('yellow', text)
  const cyan = (text: string) => styleText('cyan', text)

  const lines: string[] = ['']
  lines.push(`${bold(cyan('split-profiler'))} ${dim(`· ${analysis.sessions} recorded session(s)`)}`)
  if (!analysis.enough) {
    lines.push(
      yellow(
        `  Only ${analysis.sessions} of the ${options.minSessions} sessions needed: this is a preview, ` +
          'and no preloads or budgets are applied yet.',
      ),
    )
  }
  const coldShare = analysis.initialBytes ? Math.round((analysis.coldBytes / analysis.initialBytes) * 100) : 0
  lines.push(
    `  Initial JS ${kb(analysis.initialBytes)} · measured ${kb(analysis.measuredBytes)} · ` +
      `cold ${bold(kb(analysis.coldBytes))} (${coldShare}%)`,
  )

  lines.push('', bold(`Cold code in the initial chunks (used in < ${pct(options.coldUsage)} of sessions)`))
  if (analysis.cold.length === 0) lines.push(dim('  none'))
  for (const module of analysis.cold.slice(0, MAX_ROWS)) {
    lines.push(
      `  ${yellow(kb(module.bytes).padStart(9))}  ${module.key}  ` +
        dim(`used in ${pct(module.usage)} of ${module.sessions} sessions · ${module.chunk}`),
    )
    if (module.chain && module.chain.length > 1) {
      lines.push(`  ${' '.repeat(9)}  ${dim('imported via ' + shortChain(module.chain).join(' → '))}`)
    }
  }
  if (analysis.cold.length > MAX_ROWS) lines.push(dim(`  …and ${analysis.cold.length - MAX_ROWS} more in report.json`))
  if (analysis.cold.length > 0) lines.push(dim('  → load these behind a dynamic import() where they are first needed'))

  lines.push(
    '',
    bold(
      `Lazy chunks that load on almost every visit ` +
        `(≥ ${pct(options.hotLazy)} of sessions, median ≤ ${options.hotWithinMs} ms)`,
    ),
  )
  if (analysis.hot.length === 0) lines.push(dim('  none'))
  for (const chunk of analysis.hot.slice(0, MAX_ROWS)) {
    lines.push(
      `  ${yellow(kb(chunk.bytes).padStart(9))}  ${chunk.fileName}  ` +
        dim(`loaded in ${pct(chunk.loadRate)} of sessions, median ${Math.round(chunk.medianMs)} ms`),
    )
  }
  if (analysis.hot.length > 0) {
    lines.push(
      dim(
        preloaded
          ? '  → added <link rel="modulepreload"> for these to the HTML'
          : '  → import these statically, or set autoPreloadHotChunks to preload them',
      ),
    )
  }

  if (analysis.budgetKb !== undefined) {
    const status = analysis.overBudget ? styleText('red', 'over budget') : styleText('green', 'within budget')
    lines.push('', `  Cold-code budget ${analysis.budgetKb} kB: ${kb(analysis.coldBytes)} · ${status}`)
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * Starts the chain at the app's own code, and inside a dependency keeps only where it is
 * entered and the module itself: the hops between are elided. report.json keeps it all.
 */
export function shortChain(chain: string[]): string[] {
  const dependency = (key: string) => key.includes('node_modules/')
  const firstOwn = chain.findIndex((key) => !dependency(key))
  const start = firstOwn > 0 ? firstOwn : 0
  const short = start > 0 ? ['…'] : []
  for (let i = start; i < chain.length; i++) {
    const key = chain[i]!
    if (i > start && i < chain.length - 1 && dependency(key) && dependency(chain[i - 1]!)) {
      if (short.at(-1) !== '…') short.push('…')
    } else {
      short.push(key)
    }
  }
  return short
}

function kb(bytes: number): string {
  return `${(bytes / 1000).toFixed(2)} kB`
}

function pct(share: number): string {
  return `${Math.round(share * 100)}%`
}
