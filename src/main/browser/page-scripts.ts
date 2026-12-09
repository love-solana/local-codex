/**
 * Scripts evaluated in an isolated world of the page. They share the DOM with
 * the page but not its JavaScript globals, so pages cannot tamper with the
 * element registry and our helpers cannot clash with page code.
 */

const HELPERS = String.raw`
const __ebb = (window.__ebb ??= {
  refs: new Map(),
  clean(s, len = 80) { const value = (s || '').replace(/\s+/g, ' ').trim(); return value.length > len ? value.slice(0, len) + '…' : value },
  center(el) {
    const r = el.getBoundingClientRect()
    let x = r.left + r.width / 2, y = r.top + r.height / 2
    let w = el.ownerDocument.defaultView
    while (w && w.frameElement) {
      const f = w.frameElement.getBoundingClientRect()
      x += f.left; y += f.top
      w = w.parent
    }
    return { x, y, width: r.width, height: r.height }
  },
  get(ref) {
    const el = this.refs.get(ref)
    if (!el || !el.isConnected) throw new Error('Element ' + ref + ' is gone. Take a new browser_snapshot and use its refs.')
    return el
  }
})
`


/** Shared by paged DOM snapshots and text reads; captures stay stable across pages. */
const READING_HELPERS = String.raw`
${HELPERS}
__ebb.readings ??= new Map()
__ebb.readSequence ??= 0
__ebb.nextRef ??= 0
__ebb.domVersion ??= 0
if (!__ebb.readObserver) {
  __ebb.readObserver = new MutationObserver(records => {
    if (records.some(r => {
      if ((r.target.nodeType === 1 ? r.target : r.target.parentElement)?.closest('ebb-agent-visual')) return false
      if (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].every(node => node.nodeType === 1 && node.tagName === 'EBB-AGENT-VISUAL')) return false
      return true
    })) __ebb.domVersion++
  })
  __ebb.readObserver.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
}
const hiddenTag = el => ['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','HEAD','SVG','EBB-AGENT-VISUAL'].includes(el.tagName?.toUpperCase())
const rendered = el => {
  const style = el.ownerDocument.defaultView.getComputedStyle(el)
  return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && Number(style.opacity) > .05
}
const clipOf = el => {
  const doc = el.ownerDocument, view = doc.defaultView
  let clip = { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight }
  const positioned = style => ['fixed', 'absolute'].includes(style.position) ? style.position : null
  let escape = positioned(view.getComputedStyle(el))
  for (let parent = el.parentElement || el.getRootNode()?.host; parent; parent = parent.parentElement || parent.getRootNode()?.host) {
    const style = view.getComputedStyle(parent)
    // The root's overflow clips at the viewport, not at a possibly zero-height html box.
    if (parent === doc.documentElement) continue
    const containingBlock = style.transform !== 'none' || style.perspective !== 'none' || style.filter !== 'none' || /layout|paint|strict|content/.test(style.contain) || /transform|perspective|filter/.test(style.willChange)
    if (escape) {
      // Out-of-flow descendants escape intermediate overflow ancestors until
      // their containing block; fixed overlays commonly escape a locked body.
      if (!containingBlock && (escape === 'fixed' || style.position === 'static')) continue
      escape = null
    }
    const r = parent.getBoundingClientRect()
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { clip.left = Math.max(clip.left, r.left); clip.right = Math.min(clip.right, r.right) }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { clip.top = Math.max(clip.top, r.top); clip.bottom = Math.min(clip.bottom, r.bottom) }
    escape = positioned(style)
  }
  return clip
}
const intersects = (r, clip) => r.bottom > clip.top && r.right > clip.left && r.top < clip.bottom && r.left < clip.right && r.width > 0 && r.height > 0
const inViewport = el => {
  if (!intersects(el.getBoundingClientRect(), clipOf(el))) return false
  const frame = el.ownerDocument.defaultView.frameElement
  return !frame || inViewport(frame)
}
const visibleText = (node, viewport) => {
  if (!viewport) return node.textContent || ''
  const el = node.parentElement || node.getRootNode()?.host
  if (!el) return ''
  const frame = el.ownerDocument.defaultView.frameElement
  if (frame && !inViewport(frame)) return ''
  const clip = clipOf(el), range = el.ownerDocument.createRange()
  const read = (start, end) => {
    if (end <= start) return ''
    range.setStart(node, start); range.setEnd(node, end)
    const rects = Array.from(range.getClientRects())
    if (!rects.some(r => intersects(r, clip))) return ''
    if (end - start <= 1 || rects.every(r => r.top >= clip.top && r.bottom <= clip.bottom && r.left >= clip.left && r.right <= clip.right)) return node.textContent.slice(start, end)
    const mid = Math.floor((start + end) / 2)
    return read(start, mid) + read(mid, end)
  }
  return read(0, node.textContent.length)
}
const newCapture = (kind, data, opts, extra = {}) => {
  const id = 'r' + Date.now().toString(36) + '-' + (++__ebb.readSequence)
  const entry = { id, kind, url: location.href, title: document.title, version: __ebb.domVersion, capturedAt: new Date().toISOString(), scope: opts.scope, ref: opts.ref, query: opts.query, ...data, ...extra }
  __ebb.readings.set(id, entry)
  while (__ebb.readings.size > 4) __ebb.readings.delete(__ebb.readings.keys().next().value)
  return entry
}
const resolveCapture = (kind, cursor) => {
  const match = /^(r[\w-]+):(\d+)$/.exec(cursor || '')
  const entry = match && __ebb.readings.get(match[1])
  if (!entry || entry.kind !== kind || entry.url !== location.href) throw new Error('Reading cursor expired or belongs to another page. Start a fresh read with the same scope/ref.')
  return { entry, offset: Number(match[2]) }
}
const metadata = (entry, start, end, total, size) => ({
  captureId: entry.id, capturedAt: entry.capturedAt, title: entry.title, url: entry.url,
  scope: entry.scope, ref: entry.ref, query: entry.query,
  start, end, total, hasMore: end < total, stale: entry.version !== __ebb.domVersion,
  nextCursor: end < total ? entry.id + ':' + end : undefined,
  previousCursor: start > 0 ? entry.id + ':' + Math.max(0, start - size) : undefined,
  collectionLimited: Boolean(entry.collectionLimited)
})
`
export interface ReadingOptions {
  scope?: 'viewport' | 'document'
  ref?: string
  cursor?: string
  position?: 'start' | 'end'
  offset?: number
  query?: string
  occurrence?: 'first' | 'last'
}

export function snapshotScript(max: number, options: ReadingOptions = {}): string {
  return String.raw`(() => {
${READING_HELPERS}
const opts = ${JSON.stringify(options)}
opts.scope ??= 'viewport'
const MAX = ${Math.max(20, Math.min(1500, Math.floor(max)))}
if (opts.cursor) {
  const {entry, offset} = resolveCapture('snapshot', opts.cursor)
  __ebb.refs = entry.refs
  const end = Math.min(entry.lines.length, offset + MAX)
  return { ...metadata(entry, offset, end, entry.lines.length, MAX), lines: entry.lines.slice(offset, end) }
}
const root = opts.ref ? __ebb.get(opts.ref) : document.body
__ebb.refs = new Map()
const refs = __ebb.refs
const clean = __ebb.clean
let visits = 0
let collectionLimited = false
const out = []
const INTERACTIVE = 'a[href],button,input:not([type="hidden"]),textarea,select,summary,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="tab"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="option"],[role="switch"],[role="combobox"],[role="textbox"],[role="searchbox"],[role="slider"],[role="spinbutton"],[contenteditable=""],[contenteditable="true"],[onclick],[tabindex]:not([tabindex="-1"])'
const LEAF = new Set(['A', 'BUTTON', 'SELECT', 'TEXTAREA', 'INPUT', 'SUMMARY'])
const SKIP = new Set(['EBB-AGENT-VISUAL', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'svg', 'SVG', 'HEAD', 'META', 'LINK'])

const visible = (el) => {
  const r = el.getBoundingClientRect()
  if (r.width < 1 || r.height < 1) return false
  const s = getComputedStyle(el)
  return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05
}
const labelOf = (el) => {
  const doc = el.ownerDocument
  const aria = el.getAttribute('aria-label')
  if (aria) return aria
  const by = el.getAttribute('aria-labelledby')
  if (by) {
    const t = by.split(/\s+/).map((id) => doc.getElementById(id)?.innerText || '').join(' ')
    if (t.trim()) return t
  }
  if (el.labels && el.labels.length) return Array.from(el.labels).map((l) => l.innerText).join(' ')
  return el.getAttribute('alt') || el.getAttribute('title') || ''
}
const INPUT_ROLES = { checkbox: 'checkbox', radio: 'radio', submit: 'button', button: 'button', reset: 'button', image: 'button', range: 'slider', search: 'searchbox', password: 'password', number: 'spinbutton', file: 'file-input', date: 'date', 'datetime-local': 'datetime', time: 'time', color: 'color' }
const roleOf = (el) => {
  const r = el.getAttribute('role')
  if (r) return r
  const tag = el.tagName
  if (tag === 'A') return 'link'
  if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button'
  if (tag === 'INPUT') return INPUT_ROLES[(el.getAttribute('type') || 'text').toLowerCase()] || 'textbox'
  if (tag === 'TEXTAREA') return 'textbox'
  if (tag === 'SELECT') return 'combobox'
  if (el.isContentEditable) return 'textbox'
  return 'clickable'
}
const describe = (el, inView) => {
  const tag = el.tagName
  let name = clean(labelOf(el))
  if (!name && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') name = clean(el.innerText || el.textContent)
  const parts = [roleOf(el), name ? JSON.stringify(name) : '']
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const type = (el.type || '').toLowerCase()
    if (type === 'checkbox' || type === 'radio') parts.push(el.checked ? 'checked' : 'unchecked')
    else if (type === 'password') parts.push(el.value ? 'value=•••' : 'empty')
    else if (type !== 'submit' && type !== 'button') parts.push('value=' + JSON.stringify(clean(el.value, 60)))
    if (el.placeholder && el.placeholder !== name) parts.push('placeholder=' + JSON.stringify(clean(el.placeholder, 40)))
    if (el.required) parts.push('required')
  } else if (el.isContentEditable && tag !== 'BODY') {
    parts.push('value=' + JSON.stringify(clean(el.innerText, 60)))
  }
  if (tag === 'SELECT') {
    const opts = Array.from(el.options).slice(0, 15).map((o) => (o.selected ? '*' : '') + clean(o.label, 30))
    parts.push('options=[' + opts.join(' | ') + (el.options.length > 15 ? ' | …' : '') + ']')
  }
  for (const attr of ['aria-checked', 'aria-expanded', 'aria-selected', 'aria-pressed']) {
    const v = el.getAttribute(attr)
    if (v) parts.push(attr.slice(5) + '=' + v)
  }
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') parts.push('disabled')
  if (tag === 'A') {
    const href = el.getAttribute('href') || ''
    if (href && !href.startsWith('javascript:') && href !== '#') parts.push('href=' + clean(href, 70))
  }
  if (!inView) parts.push('(offscreen)')
  return parts.filter(Boolean).join(' ')
}

const visit = (el, view) => {
  if (++visits > 100000) { collectionLimited = true; return }
  if (SKIP.has(el.tagName) || hiddenTag(el) || !rendered(el)) return
  if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: false }) && el.ownerDocument.defaultView.getComputedStyle(el).display !== 'contents') return
  const tag = el.tagName
  const inView = inViewport(el)
  const included = opts.scope === 'document' || inView
  const scrollable = el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0 && /auto|scroll/.test(el.ownerDocument.defaultView.getComputedStyle(el).overflowY)
  const region = scrollable || el.matches('main,article,section,dialog,[role=region],[role=dialog],[role=log],[role=feed],[role=list],[role=table],[role=grid]')
  if (included && (el.matches(INTERACTIVE) || region) && visible(el)) {
    const ref = 'e' + ++__ebb.nextRef
    refs.set(ref, el)
    out.push('[' + ref + '] ' + (region && !el.matches(INTERACTIVE) ? 'region ' + JSON.stringify(clean(labelOf(el) || el.querySelector('h1,h2,h3')?.innerText || el.tagName.toLowerCase())) : describe(el, inView)) + (scrollable ? ' scrollTop=' + Math.round(el.scrollTop) + '/' + Math.max(0, el.scrollHeight - el.clientHeight) : ''))
    if (LEAF.has(tag)) return
  } else if (included && /^H[1-6]$/.test(tag)) {
    const t = clean(el.innerText, 140)
    if (t) out.push(tag.toLowerCase() + ': ' + t)
  } else if (included) {
    let own = ''
    for (const c of el.childNodes) if (c.nodeType === 3) own += visibleText(c, opts.scope === 'viewport') + ' '
    own = clean(own, 200)
    if (own.length > 1 && !/^H[1-6]$/.test(el.parentElement?.tagName || '')) out.push('text: ' + own)
  }
  if (el.shadowRoot) for (const c of el.shadowRoot.children) visit(c, view)
  if (tag === 'IFRAME' || tag === 'FRAME') {
    try {
      const doc = el.contentDocument
      if (doc && doc.body) {
        out.push('frame ' + JSON.stringify(clean(el.title || el.name || doc.title, 40)) + ':')
        visit(doc.body, el.contentWindow)
      }
    } catch {}
  }
  for (const c of el.children) visit(c, view)
}

if (root) visit(root, root.ownerDocument.defaultView)
const lines = opts.query ? out.filter(line => line.toLocaleLowerCase().includes(opts.query.toLocaleLowerCase())) : out
const entry = newCapture('snapshot', { lines, refs }, opts, { collectionLimited })
const start = opts.position === 'end' ? Math.max(0, lines.length - MAX) : Math.min(lines.length, Math.max(0, Math.floor(opts.offset || 0)))
const end = Math.min(lines.length, start + MAX)
return { ...metadata(entry, start, end, lines.length, MAX), lines: lines.slice(start, end) }
})()`
}

export function prepareScript(ref: string, mode: 'click' | 'focus'): string {
  return String.raw`(() => {
${HELPERS}
const el = __ebb.get(${JSON.stringify(ref)})
el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
const type = (el.type || '').toLowerCase()
const info = {
  tag: el.tagName,
  type,
  checked: Boolean(el.checked),
  editable: el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'file', 'range', 'color'].includes(type)) || el.isContentEditable,
  ...__ebb.center(el)
}
if (${JSON.stringify(mode)} === 'focus') {
  el.focus()
  try {
    if (typeof el.select === 'function') el.select()
    else if (el.isContentEditable) {
      const range = el.ownerDocument.createRange()
      range.selectNodeContents(el)
      const sel = el.ownerDocument.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
    }
  } catch {}
}
return info
})()`
}

export function selectScript(ref: string, values: string[]): string {
  return String.raw`(() => {
${HELPERS}
const el = __ebb.get(${JSON.stringify(ref)})
if (el.tagName !== 'SELECT') throw new Error('Element is not a <select>; click it and pick an option instead.')
const wanted = ${JSON.stringify(values)}
const opts = Array.from(el.options)
const chosen = []
if (el.multiple) opts.forEach((o) => (o.selected = false))
for (const v of wanted) {
  const lower = v.toLowerCase()
  const o = opts.find((o) => o.value === v || o.label.trim() === v || o.text.trim() === v) || opts.find((o) => o.label.toLowerCase().includes(lower))
  if (!o) continue
  if (el.multiple) o.selected = true
  else el.value = o.value
  chosen.push(o.label.trim())
}
if (!chosen.length) throw new Error('No option matched ' + JSON.stringify(wanted) + '. Options: ' + opts.slice(0, 30).map((o) => o.label.trim()).join(' | '))
el.dispatchEvent(new Event('input', { bubbles: true }))
el.dispatchEvent(new Event('change', { bubbles: true }))
return { selected: chosen }
})()`
}

export function scrollIntoViewScript(ref: string): string {
  return String.raw`(() => {
${HELPERS}
__ebb.get(${JSON.stringify(ref)}).scrollIntoView({ block: 'center', behavior: 'instant' })
return { y: Math.round(scrollY) }
})()`
}

export function hasTextScript(text: string): string {
  return `(document.body?.innerText || '').toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`
}

export function pageTextScript(maxChars: number, options: ReadingOptions = {}): string {
  return String.raw`(() => {
${READING_HELPERS}
const opts = ${JSON.stringify(options)}
opts.scope ??= 'document'
const size = ${Math.max(500, Math.min(100000, Math.floor(maxChars)))}
let entry, start = Math.max(0, Math.floor(opts.offset || 0)), matchCount
if (opts.cursor) {
  const saved = resolveCapture('text', opts.cursor)
  entry = saved.entry; start = saved.offset
} else {
  const root = opts.ref ? __ebb.get(opts.ref) : document.body
  const chunks = []
  const BLOCK = /^(DIV|P|LI|TR|TD|TH|H[1-6]|MAIN|SECTION|ARTICLE|BR|PRE|BLOCKQUOTE)$/
  const visit = el => {
    if (hiddenTag(el) || !rendered(el)) return
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: false }) && el.ownerDocument.defaultView.getComputedStyle(el).display !== 'contents') return
    const viewport = opts.scope === 'viewport'
    const block = BLOCK.test(el.tagName)
    if (block) chunks.push('\n')
    for (const node of el.childNodes) {
      if (node.nodeType === 3) chunks.push(visibleText(node, viewport).replace(/\s+/g, ' '))
      else if (node.nodeType === 1) visit(node)
    }
    if (el.shadowRoot) for (const child of el.shadowRoot.childNodes) { if (child.nodeType === 3) chunks.push(visibleText(child, viewport).replace(/\s+/g, ' ')); else if (child.nodeType === 1) visit(child) }
    if (el.tagName === 'IFRAME') {
      try { if (el.contentDocument?.body && (!viewport || inViewport(el))) { chunks.push('\n[Frame: ' + el.contentDocument.URL + ']\n'); visit(el.contentDocument.body) } } catch {}
    }
    if (block) chunks.push('\n')
  }
  if (root) visit(root)
  const text = chunks.join('').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  entry = newCapture('text', { text }, opts)
  if (opts.position === 'end') start = Math.max(0, text.length - size)
  if (opts.query) {
    const needle = opts.query.toLocaleLowerCase(), haystack = text.toLocaleLowerCase()
    let index = haystack.indexOf(needle), chosen = -1
    matchCount = 0
    while (index !== -1) { if (chosen === -1 || opts.occurrence === 'last') chosen = index; matchCount++; index = haystack.indexOf(needle, index + Math.max(1, needle.length)) }
    if (chosen === -1) return { ...metadata(entry, 0, 0, text.length, size), text: '', matchCount: 0, nextCursor: undefined, previousCursor: undefined }
    start = Math.max(0, chosen - Math.floor(size / 4))
  }
}
start = Math.min(start, entry.text.length)
const end = Math.min(entry.text.length, start + size)
return { ...metadata(entry, start, end, entry.text.length, size), text: entry.text.slice(start, end), matchCount }
})()`
}

export function scrollMetricsScript(): string {
  return String.raw`(() => {
${HELPERS}
const regions = [{ key: 'document', ref: null, scrollTop: Math.round(scrollY), maxScrollTop: Math.max(0, document.documentElement.scrollHeight - innerHeight) }]
__ebb.scrollIds ??= new WeakMap()
__ebb.nextScrollId ??= 0
const visit = root => {
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('ebb-agent-visual')) continue
    if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(el.ownerDocument.defaultView.getComputedStyle(el).overflowY)) {
      if (!__ebb.scrollIds.has(el)) __ebb.scrollIds.set(el, 'scroll-' + ++__ebb.nextScrollId)
      const ref = Array.from(__ebb.refs).find(([, node]) => node === el)?.[0] || null
      regions.push({ key: __ebb.scrollIds.get(el), ref, scrollTop: Math.round(el.scrollTop), maxScrollTop: el.scrollHeight - el.clientHeight })
    }
    if (el.shadowRoot) visit(el.shadowRoot)
    if (el.tagName === 'IFRAME') { try { if (el.contentDocument) visit(el.contentDocument) } catch {} }
  }
}
visit(document)
return regions
})()`
}

export function scrollContainerScript(ref: string | undefined, direction: string, amount: number, position?: string): string {
  return String.raw`(() => {
${HELPERS}
const el = ${ref ? `__ebb.get(${JSON.stringify(ref)})` : 'document.scrollingElement'}
if (!el) throw new Error('No scroll container is available.')
const height = el === document.scrollingElement ? innerHeight : el.clientHeight
const delta = ${direction === 'up' ? -1 : 1} * height * .85 * ${Number.isFinite(amount) ? Math.max(0, Math.min(amount, 100)) : 1}
if (${JSON.stringify(position)} === 'end') el.scrollTo({ top: el.scrollHeight, behavior: 'instant' })
else if (${JSON.stringify(position)} === 'start') el.scrollTo({ top: 0, behavior: 'instant' })
else el.scrollBy({ top: delta, behavior: 'instant' })
return true
})()`
}
