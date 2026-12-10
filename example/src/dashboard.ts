import type { Row } from './data'

export function renderDashboard(root: HTMLElement, rows: Row[]): void {
  const paid = rows.filter((row) => row.status === 'paid')
  const revenue = paid.reduce((sum, row) => sum + row.total, 0)
  const section = document.createElement('section')
  const title = document.createElement('h2')
  title.textContent = 'Dashboard'
  const summary = document.createElement('p')
  summary.textContent = `${rows.length} orders · ${paid.length} paid · $${revenue.toFixed(2)} revenue`
  section.append(title, summary)
  root.append(section)
}
