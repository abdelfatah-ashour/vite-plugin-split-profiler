import { renderHeader } from './header'
import { exportRowsAsCsv } from './export-csv'
import { rows } from './data'

const app = document.querySelector<HTMLDivElement>('#app')!
renderHeader(app, 'Orders')

const actions = document.createElement('p')
actions.innerHTML = '<button id="export">Export CSV</button> <button id="settings">Settings</button>'
app.append(actions)

// Statically imported, but only needed when someone clicks: a "cold" module.
document.querySelector('#export')!.addEventListener('click', () => {
  const output = document.createElement('pre')
  output.textContent = exportRowsAsCsv(rows)
  app.append(output)
})

// Lazy and rarely opened: correctly split, so not reported.
document.querySelector('#settings')!.addEventListener('click', async () => {
  const { openSettings } = await import('./settings')
  openSettings(app)
})

// Lazy, but loaded on every visit right after start: a "hot" lazy chunk.
import('./dashboard').then(({ renderDashboard }) => renderDashboard(app, rows))
