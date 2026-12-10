export function renderHeader(root: HTMLElement, title: string): void {
  const header = document.createElement('h1')
  header.textContent = `${title} · ${formatDate(new Date())}`
  root.append(header)
}

function formatDate(date: Date): string {
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}
