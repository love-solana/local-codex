import type { ContextMenuItem } from '@shared/ipc'
import { useWorkspace } from '@/features/workspace/store'

export interface MenuAction extends ContextMenuItem { run(): void | Promise<unknown> }
type MenuEvent = { preventDefault(): void; stopPropagation(): void; target: EventTarget | null }
export const copyText = (text: string) => navigator.clipboard.writeText(text)

export function quoteInChat(text: string): void {
  const composer = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message input"]')
  if (!composer) return
  if (useWorkspace.getState().fullView) useWorkspace.getState().toggleFullView()
  const quote = text.split('\n').map((line) => `> ${line}`).join('\n')
  const value = `${composer.value}${composer.value ? '\n\n' : ''}${quote}\n\n`
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(composer, value)
  composer.dispatchEvent(new Event('input', { bubbles: true }))
  composer.focus()
  composer.setSelectionRange(value.length, value.length)
  requestAnimationFrame(() => { composer.focus(); composer.setSelectionRange(value.length, value.length) })
}

export function showContextMenu(event: MenuEvent, actions: MenuAction[] = [], options: { editing?: boolean; standard?: boolean } = {}): void {
  if (!window.desktop?.contextMenu) return
  event.preventDefault()
  event.stopPropagation()
  const target = event.target instanceof Element ? event.target : null
  const field = target?.closest('input, textarea, [contenteditable="true"]')
  const editable = options.editing !== false && Boolean(field && !field.matches(':disabled, [readonly], input[type="checkbox"], input[type="radio"], input[type="range"], input[type="file"], input[type="color"], input[type="button"], input[type="submit"], input[type="reset"]'))
  const selected = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    ? (field.selectionEnd ?? 0) > (field.selectionStart ?? 0) : Boolean(window.getSelection()?.toString())
  const selection = window.getSelection()?.toString() || ''
  const contextual = [...actions]
  const tool = target?.closest('[data-slot="tool-fallback-root"]')
  const toolTrigger = tool?.querySelector<HTMLButtonElement>('[data-slot="tool-fallback-trigger"]')
  if (toolTrigger) contextual.push({ id: 'toggle-tool-details', label: toolTrigger.getAttribute('aria-expanded') === 'true' ? 'Hide action details' : 'Show action details', run: () => toolTrigger.click() })
  const group = target?.closest('[data-slot="tool-group-root"]')
  const groupTrigger = group?.querySelector<HTMLButtonElement>('[data-slot="tool-group-trigger"]')
  if (groupTrigger) contextual.push({ id: 'toggle-tool-group', label: groupTrigger.getAttribute('aria-expanded') === 'true' ? 'Collapse activity group' : 'Expand activity group', run: () => groupTrigger.click() })
  if (selection && !editable && options.standard !== false && document.querySelector('textarea[aria-label="Message input"]')) contextual.push({ id: 'quote-selection', label: 'Quote selection in chat', separator: actions.length > 0, run: () => quoteInChat(selection) })
  const pre = target?.closest('pre')
  if (pre) contextual.push({ id: 'copy-code', label: 'Copy text block', run: () => copyText(pre.innerText) })
  const link = target?.closest<HTMLAnchorElement>('a[href]')
  if (link) {
    const url = link.href
    contextual.push({ id: 'copy-link', label: 'Copy link address', run: () => copyText(url) })
    if (/^https?:/i.test(url)) contextual.push({ id: 'open-link', label: 'Open link in browser tab', run: () => useWorkspace.getState().openBrowser(url) })
  }
  const image = target?.closest<HTMLImageElement>('img')
  if (image) contextual.push({ id: 'copy-image-url', label: 'Copy image address', run: () => copyText(image.currentSrc || image.src) })
  const unique = contextual.filter((item, index) => contextual.findIndex((other) => other.id === item.id) === index)
  void window.desktop.contextMenu({ editable, selected, standard: options.standard, items: unique.map(({ run: _run, ...item }) => item) }).then((id) => unique.find((item) => item.id === id)?.run()).catch((error) => {
    console.error('Context menu action failed:', error)
    window.dispatchEvent(new CustomEvent('context-menu-error', { detail: String(error?.message || error) }))
  })
}

export function installContextMenus(): void {
  window.desktop?.onQuoteSelection?.(quoteInChat)
  document.addEventListener('contextmenu', (event) => {
    if (!event.defaultPrevented) showContextMenu(event)
  })
  // Surface failures without interrupting chat or sending messages.
  window.addEventListener('context-menu-error', (event) => {
    const notice = document.createElement('div')
    notice.setAttribute('role', 'alert')
    notice.className = 'fixed bottom-4 left-4 z-50 max-w-sm rounded-lg border bg-popover px-4 py-3 text-sm text-popover-foreground shadow-lg'
    notice.textContent = (event as CustomEvent<string>).detail
    document.body.append(notice)
    setTimeout(() => notice.remove(), 5000)
  })
}
