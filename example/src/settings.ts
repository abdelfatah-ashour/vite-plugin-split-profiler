export function openSettings(root: HTMLElement): void {
  const dialog = document.createElement('dialog')
  dialog.innerHTML = '<p>Settings</p><form method="dialog"><button>Close</button></form>'
  root.append(dialog)
  dialog.showModal()
}
