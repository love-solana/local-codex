/**
 * Scripts evaluated in an isolated world of the page. They share the DOM with
 * the page but not its JavaScript globals, so pages cannot tamper with the
 * element registry and our helpers cannot clash with page code.
 */

const HELPERS = String.raw`
const __ebb = (window.__ebb ??= {
  refs: new Map(),
  clean(s, len = 80) { return (s || '').replace(/\s+/g, ' ').trim().slice(0, len) },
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

export function snapshotScript(max: number): string {
  return String.raw`(() => {
${HELPERS}
const MAX = ${Math.max(20, Math.min(1500, Math.floor(max)))}
__ebb.refs = new Map()
const refs = __ebb.refs
const clean = __ebb.clean
let n = 0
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
  if (out.length >= MAX || SKIP.has(el.tagName)) return
  if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: false })) return
  const tag = el.tagName
  if (el.matches(INTERACTIVE) && visible(el)) {
    const ref = 'e' + ++n
    refs.set(ref, el)
    const r = el.getBoundingClientRect()
    const inView = r.bottom > 0 && r.right > 0 && r.top < view.innerHeight && r.left < view.innerWidth
    out.push('[' + ref + '] ' + describe(el, inView))
    if (LEAF.has(tag)) return
  } else if (/^H[1-6]$/.test(tag)) {
    const t = clean(el.innerText, 140)
    if (t) out.push(tag.toLowerCase() + ': ' + t)
  } else {
    let own = ''
    for (const c of el.childNodes) if (c.nodeType === 3) own += c.textContent + ' '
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

if (document.body) visit(document.body, window)
const truncated = out.length >= MAX
return {
  title: document.title,
  url: location.href,
  scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight },
  lines: out,
  truncated
}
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

export function pageTextScript(maxChars: number): string {
  return `(() => {
  const text = (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim()
  return { title: document.title, url: location.href, text: text.slice(0, ${Math.floor(maxChars)}), length: text.length }
})()`
}
