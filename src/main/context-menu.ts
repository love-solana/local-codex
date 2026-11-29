import { Menu, clipboard, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron'
import type { ContextMenuRequest } from '@shared/ipc'
import { IPC } from '@shared/ipc'

export function editMenu(editable: boolean, selected: boolean): MenuItemConstructorOptions[] {
  return editable ? [
    { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
    { role: 'cut', enabled: selected }, { role: 'copy', enabled: selected }, { role: 'paste' },
    { role: 'selectAll' },
  ] : [...(selected ? [{ role: 'copy' as const, label: 'Copy selected text' }] : []), { role: 'selectAll' }]
}

export function showAppContextMenu(win: BrowserWindow, value: unknown): Promise<string | null> {
  const request = value as ContextMenuRequest | null
  if (!request || !Array.isArray(request.items) || request.items.length > 40) throw new Error('Invalid context menu')
  return new Promise((resolve) => {
    let chosen: string | null = null
    const items: MenuItemConstructorOptions[] = request.items.flatMap((item) => {
      if (!item || typeof item.id !== 'string' || typeof item.label !== 'string' || item.label.length > 150) return []
      return [ ...(item.separator ? [{ type: 'separator' as const }] : []), { id: item.id, label: item.label, enabled: item.enabled !== false, click: () => { chosen = item.id } } ]
    })
    const editing = request.standard === false ? [] : editMenu(request.editable === true, request.selected === true)
    const template = [...editing, ...(editing.length && items.length ? [{ type: 'separator' as const }] : []), ...items]
    if (!template.length) { resolve(null); return }
    Menu.buildFromTemplate(template).popup({ window: win, callback: () => resolve(chosen) })
  })
}

/** Native browser pages are separate WebContents and cannot use renderer menus. */
export function attachBrowserContextMenu(wc: WebContents, win: BrowserWindow, openTab: (url: string) => void): void {
  wc.on('context-menu', (_event, params) => {
    const items = editMenu(params.isEditable, Boolean(params.selectionText))
    const append = (...next: MenuItemConstructorOptions[]) => { if (items.length) items.push({ type: 'separator' }); items.push(...next) }
    if (params.selectionText) append({ label: 'Quote selection in chat', click: () => win.webContents.send(IPC.app.quoteSelection, params.selectionText) })
    if (params.linkURL) {
      const url = params.linkURL
      append({ label: 'Open link in new tab', enabled: /^https?:/i.test(url), click: () => openTab(url) }, { label: 'Copy link address', click: () => clipboard.writeText(url) })
    }
    if (params.mediaType === 'image' && params.srcURL) append(
      { label: 'Copy image', click: () => wc.copyImageAt(params.x, params.y) },
      { label: 'Copy image address', click: () => clipboard.writeText(params.srcURL) },
      { label: 'Save image as…', click: () => wc.downloadURL(params.srcURL) },
    )
    append(
      { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Forward', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: 'Reload page', click: () => wc.reload() },
      { label: 'Copy page address', click: () => clipboard.writeText(wc.getURL()) },
      { label: 'Open page in new tab', enabled: /^https?:/i.test(wc.getURL()), click: () => openTab(wc.getURL()) },
    )
    append({ label: 'Inspect element', click: () => wc.inspectElement(params.x, params.y) })
    Menu.buildFromTemplate(items).popup({ window: win })
  })
}
