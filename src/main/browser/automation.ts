import type { WebContents } from 'electron'
import { createHash } from 'node:crypto'
import type { BrowserManager } from './browser-manager'
import { formatBrowserReading, type BrowserReading } from '@shared/browser-reading'
import { scrollMetricsScript, scrollContainerScript, hasTextScript, pageTextScript, prepareScript, scrollIntoViewScript, selectScript, snapshotScript } from './page-scripts'
import { AUTOMATION_WORLD, BrowserVisualization } from './visualization'

const WORLD_ID = AUTOMATION_WORLD
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

type Body = Record<string, any>

interface KeySpec {
  key: string
  code: string
  keyCode: number
  text?: string
}

const NAMED_KEYS: Record<string, KeySpec> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 }
}

const MODIFIERS: Record<string, number> = { alt: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, shift: 8 }

function parseChord(chord: string): { spec: KeySpec; modifiers: number } {
  const parts = chord.split('+').map((p) => p.trim()).filter(Boolean)
  const last = parts.pop() ?? ''
  let modifiers = 0
  for (const p of parts) modifiers |= MODIFIERS[p.toLowerCase()] ?? 0
  const named = NAMED_KEYS[last.toLowerCase()] ?? (/^f([1-9]|1[0-2])$/i.test(last) ? { key: last.toUpperCase(), code: last.toUpperCase(), keyCode: 111 + Number(last.slice(1)) } : null)
  if (named) return { spec: named, modifiers }
  const ch = last.length === 1 ? last : last[0] ?? ''
  const upper = ch.toUpperCase()
  const code = /[a-z]/i.test(ch) ? `Key${upper}` : /\d/.test(ch) ? `Digit${ch}` : ''
  return { spec: { key: ch, code, keyCode: upper.charCodeAt(0), text: modifiers & 6 ? undefined : ch }, modifiers }
}

export class BrowserAutomation {
  private readonly attached = new WeakSet<WebContents>()
  private readonly visual: BrowserVisualization

  constructor(private readonly browser: BrowserManager) {
    this.visual = new BrowserVisualization(browser)
  }

  async handle(action: string, body: Body): Promise<unknown> {
    if (action === 'tabs') return this.perform(action, body)
    if (!['open', 'history', 'snapshot', 'click', 'type', 'fill', 'select', 'press', 'scroll', 'wait', 'text', 'screenshot', 'evaluate'].includes(action)) {
      throw new Error(`Unknown browser action: ${action}`)
    }
    let id: string
    if (action === 'open') {
      if (!String(body.url ?? '').trim()) throw new Error('url is required')
      id = body.tabId && this.browser.has(body.tabId) ? body.tabId
        : (!body.newTab && this.browser.automationTarget()) || this.browser.create()
    } else id = this.target(body.tabId).id
    this.browser.reveal(id)
    this.visual.start(id, action)
    let succeeded = false
    try {
      const prompt = this.certificatePrompt(id)
      const failure = this.loadFailure(id)
      if (failure && !['open', 'history', 'snapshot', 'text'].includes(action)) {
        throw new Error(`The site failed to load: ${failure.description}. This is an app error screen, not a loaded webpage. Use browser_history with action="reload" to retry, or browser_open to navigate elsewhere.`)
      }
      if (prompt && !['open', 'history', 'snapshot', 'text', 'click'].includes(action)) {
        throw new Error(`Browser is blocked by a certificate warning for ${prompt.url}. Use browser_snapshot and its warning button refs. Page scripts, typing, key sequences, and web_fetch cannot operate the app's warning.`)
      }
      const result = await this.perform(action, { ...body, tabId: id })
      succeeded = (!this.certificatePrompt(id) && !this.loadFailure(id)) || action === 'snapshot' || action === 'text'
      return result
    } finally {
      this.visual.finish(id, succeeded)
    }
  }

  private async perform(action: string, body: Body): Promise<unknown> {
    switch (action) {
      case 'tabs':
        return { tabs: this.browser.snapshot().tabs.map(({ id, url, title, loading }) => ({ id, url, title, loading })), activeId: this.browser.snapshot().activeId }
      case 'open':
        return this.open(body)
      case 'history':
        return this.history(body)
      case 'snapshot':
        return this.snapshot(body)
      case 'click':
        return this.click(body)
      case 'type':
        return this.type(body)
      case 'fill':
        return this.fill(body)
      case 'select':
        return this.select(body)
      case 'press':
        return this.press(body)
      case 'scroll':
        return this.scroll(body)
      case 'wait':
        return this.wait(body)
      case 'text':
        return this.text(body)
      case 'screenshot':
        return this.screenshot(body)
      case 'evaluate':
        return this.evaluate(body)
      default:
        throw new Error(`Unknown browser action: ${action}`)
    }
  }

  // ---------- tab resolution ----------

  private target(tabId?: string): { id: string; wc: WebContents } {
    const id = tabId && this.browser.has(tabId) ? tabId : this.browser.automationTarget()
    if (!id) throw new Error('No browser tab is open. Use browser_open first.')
    this.browser.reveal(id)
    return { id, wc: this.browser.contents(id)! }
  }

  private page(wc: WebContents) {
    const tab = this.browser.snapshot().tabs.find((tab) => this.browser.contents(tab.id) === wc)
    const prompt = tab && this.certificatePrompt(tab.id)
    if (prompt) return { url: prompt.url, title: 'Your connection is not private', blocked: 'certificate', error: 'Certificate approval required', text: prompt.text }
    const failure = tab && this.loadFailure(tab.id)
    if (failure) return { url: failure.url, title: 'This site couldn’t load', blocked: 'load-error', error: failure.description, text: this.loadFailureText(tab!.id) }
    return { url: wc.getURL(), title: wc.getTitle() }
  }

  private loadFailure(id: string) {
    return this.browser.snapshot().tabs.find((tab) => tab.id === id)?.loadFailure
  }

  private loadFailureText(id: string): string {
    const failure = this.loadFailure(id)!
    return `Tab ${id}: This site couldn’t load\nURL: ${failure.url}\nError: ${failure.description}\nThis is an app error screen, not a loaded webpage. Use browser_history with action="reload" to retry or browser_open to navigate elsewhere. Do not interact with an empty error document or claim that the site loaded successfully.`
  }

  private certificatePrompt(id: string) {
    const failure = this.browser.snapshot().tabs.find((tab) => tab.id === id)?.certificateError
    if (!failure) return null
    // App-owned refs are bound to this tab, URL and certificate, never page DOM elements.
    const token = createHash('sha256').update(`${id}\0${failure.url}\0${failure.fingerprint}`).digest('hex').slice(0, 24)
    const proceedRef = `certificate-proceed-${token}`
    const backRef = `certificate-back-${token}`
    const host = new URL(failure.url).host
    return { ...failure, proceedRef, backRef, text: [
      `Tab ${id}: Your connection is not private`, `URL: ${failure.url}`,
      `Browser blocked by certificate warning: ${failure.error}`,
      'This warning belongs to the app UI, not the webpage. The page has not loaded.',
      `[${backRef}] button "Back to safety"`,
      `[${proceedRef}] button ${JSON.stringify(`Proceed to ${host} (unsafe)`)}`,
      'If the user has explicitly authorized proceeding to this site, use browser_click with the Proceed ref above; otherwise ask first.',
      'Do not use DOM scripts, thisisunsafe, key sequences, web_fetch, shell or Python to bypass this warning.',
      'After clicking, take a fresh browser_snapshot before interacting with the loaded page.'
    ].join('\n') }
  }

  private async settle(wc: WebContents, before?: string) {
    await sleep(250)
    const deadline = Date.now() + 15_000
    const certificatePending = () => this.browser.snapshot().tabs.some((tab) => this.browser.contents(tab.id) === wc && tab.certificatePending)
    while (wc.isLoading() && (!('blocked' in this.page(wc)) || certificatePending()) && Date.now() < deadline) await sleep(150)
    if (wc.isLoading()) await sleep(100)
    return { ...this.page(wc), navigated: before !== undefined && before !== wc.getURL() }
  }

  private async run<T>(wc: WebContents, code: string): Promise<T> {
    const wrapped = `(() => { try { return ${code} } catch (e) { return { __error: (e && e.message) || String(e) } } })()`
    const result = await wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code: wrapped }])
    if (result && typeof result === 'object' && '__error' in result) throw new Error(String(result.__error))
    return result as T
  }

  private async cdp<T = any>(wc: WebContents, method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.attached.has(wc) || !wc.debugger.isAttached()) {
      try {
        wc.debugger.attach('1.3')
      } catch (err) {
        if (!wc.debugger.isAttached()) throw new Error(`Cannot control this tab: ${(err as Error).message}`)
      }
      this.attached.add(wc)
      wc.debugger.once('detach', () => this.attached.delete(wc))
    }
    return wc.debugger.sendCommand(method, params) as Promise<T>
  }

  // ---------- actions ----------

  private async open(body: Body) {
    const url = String(body.url ?? '').trim()
    if (!url) throw new Error('url is required')
    let id: string | null = body.tabId && this.browser.has(body.tabId) ? body.tabId : null
    if (!id && !body.newTab) id = this.browser.automationTarget()
    if (id) this.browser.navigate(id, url)
    else id = this.browser.create(url)
    const wc = this.browser.contents(id)!
    this.browser.reveal(id)
    await sleep(100)
    return { tabId: id, ...(await this.settle(wc)) }
  }

  private async history(body: Body) {
    const { id, wc } = this.target(body.tabId)
    const before = wc.getURL()
    if (body.action === 'back') this.browser.back(id)
    else if (body.action === 'forward') this.browser.forward(id)
    else this.browser.reload(id)
    return { tabId: id, ...(await this.settle(wc, before)) }
  }

  private async snapshot(body: Body) {
    const { id, wc } = this.target(body.tabId)
    await this.settle(wc)
    const prompt = this.certificatePrompt(id)
    if (prompt) return { text: prompt.text }
    if (this.loadFailure(id)) return { text: this.loadFailureText(id) }
    const snap = await this.run<BrowserReading>(wc, snapshotScript(body.maxItems ?? 400, body))
    return { ...snap, text: formatBrowserReading(id, snap, 'snapshot') }
  }

  private async mouseClick(wc: WebContents, x: number, y: number, clickCount = 1) {
    // CDP and DOM rectangles both use viewport CSS pixels, including at page zoom.
    await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    for (let i = 1; i <= clickCount; i++) {
      await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: i })
      await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: i })
      this.visual.update(wc, { kind: 'click', x, y })
    }
  }

  private async click(body: Body) {
    const { id, wc } = this.target(body.tabId)
    const before = wc.getURL()
    const prompt = this.certificatePrompt(id)
    if (prompt) {
      if (body.ref === prompt.proceedRef) this.browser.proceedCertificate(id, prompt.fingerprint)
      else if (body.ref === prompt.backRef) this.browser.navigate(id, 'about:blank')
      else throw new Error('The certificate warning is app UI. Take a fresh browser_snapshot and use its exact warning button ref.')
      return { tabId: id, clicked: body.ref, ...(await this.settle(wc, before)) }
    }
    const info = await this.prepare(wc, String(body.ref))
    await this.mouseClick(wc, info.x, info.y, body.double ? 2 : 1)
    return { tabId: id, clicked: body.ref, ...(await this.settle(wc, before)) }
  }

  private async key(wc: WebContents, chord: string) {
    const { spec, modifiers } = parseChord(chord)
    const base = { modifiers, key: spec.key, code: spec.code, windowsVirtualKeyCode: spec.keyCode, nativeVirtualKeyCode: spec.keyCode }
    await this.cdp(wc, 'Input.dispatchKeyEvent', { type: spec.text ? 'keyDown' : 'rawKeyDown', ...base, text: spec.text, unmodifiedText: spec.text })
    await this.cdp(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  }

  private async prepare(wc: WebContents, ref: string) {
    const info = await this.run<{ x: number; y: number; width: number; height: number; editable: boolean; tag: string; type: string; checked: boolean }>(wc, prepareScript(ref, 'click'))
    this.visual.update(wc, { kind: 'target', x: info.x, y: info.y, width: info.width, height: info.height })
    return info
  }

  private async typeInto(wc: WebContents, ref: string, text: string) {
    const info = await this.prepare(wc, ref)
    if (!info.editable) throw new Error(`Element ${ref} is not a text field.`)
    await this.mouseClick(wc, info.x, info.y)
    await this.run(wc, prepareScript(ref, 'focus'))
    if (text) await this.cdp(wc, 'Input.insertText', { text })
    else await this.key(wc, 'Delete')
  }

  private async type(body: Body) {
    const { id, wc } = this.target(body.tabId)
    const before = wc.getURL()
    await this.typeInto(wc, String(body.ref), String(body.text ?? ''))
    if (body.submit) await this.key(wc, 'Enter')
    return { tabId: id, typed: body.ref, ...(await this.settle(wc, before)) }
  }

  private async fill(body: Body) {
    const { id, wc } = this.target(body.tabId)
    const results: string[] = []
    for (const field of (body.fields ?? []) as { ref: string; value: string }[]) {
      const info = await this.prepare(wc, field.ref)
      if (info.tag === 'SELECT') {
        await this.run(wc, selectScript(field.ref, [field.value]))
      } else if (info.type === 'checkbox' || info.type === 'radio') {
        const want = /^(true|on|yes|1|checked)$/i.test(field.value)
        if (want !== info.checked) await this.mouseClick(wc, info.x, info.y)
      } else {
        await this.typeInto(wc, field.ref, field.value)
      }
      results.push(field.ref)
    }
    return { tabId: id, filled: results, ...(await this.settle(wc)) }
  }

  private async select(body: Body) {
    const { id, wc } = this.target(body.tabId)
    await this.prepare(wc, String(body.ref))
    const result = await this.run<{ selected: string[] }>(wc, selectScript(String(body.ref), body.values ?? []))
    return { tabId: id, ...result, ...(await this.settle(wc)) }
  }

  private async press(body: Body) {
    const { id, wc } = this.target(body.tabId)
    const before = wc.getURL()
    await this.key(wc, String(body.key))
    return { tabId: id, pressed: body.key, ...(await this.settle(wc, before)) }
  }

  private async scroll(body: Body) {
    const { id, wc } = this.target(body.tabId)
    this.visual.update(wc, { kind: 'scroll' })
    type Region = { key: string; ref: string | null; scrollTop: number; maxScrollTop: number }
    const before = await this.run<Region[]>(wc, scrollMetricsScript())
    if (body.containerRef || body.position) {
      await this.run(wc, scrollContainerScript(body.containerRef, body.direction ?? 'down', Number(body.amount ?? 1), body.position))
    } else if (body.ref) {
      await this.run(wc, scrollIntoViewScript(String(body.ref)))
      await this.prepare(wc, String(body.ref))
    } else {
      const [width, height] = await this.run<[number, number]>(wc, '[innerWidth, innerHeight]')
      const screens = Number(body.amount ?? 1)
      const deltaY = (body.direction === 'up' ? -1 : 1) * Math.round(screens * height * 0.85)
      this.visual.update(wc, { kind: 'target', x: width / 2, y: height / 2 })
      await this.cdp(wc, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(width / 2), y: Math.round(height / 2), deltaX: 0, deltaY })
    }
    await sleep(300)
    const after = await this.run<Region[]>(wc, scrollMetricsScript())
    const changed = after.filter((region) => { const old = before.find((old) => old.key === region.key); return old !== undefined && region.scrollTop !== old.scrollTop })
    return { tabId: id, scrollY: after[0]?.scrollTop ?? 0, moved: changed.length > 0, changedRegions: changed, ...(changed.length ? {} : { hint: 'No scroll position changed. This does not retrieve paginated tool output. Use its nextCursor/previousCursor, or target the intended scroll panel with containerRef from a fresh snapshot.' }) }
  }

  private async wait(body: Body) {
    const { id, wc } = this.target(body.tabId)
    if (body.text) {
      const deadline = Date.now() + Math.min(Number(body.ms ?? 15_000), 30_000)
      while (Date.now() < deadline) {
        if (await this.run<boolean>(wc, hasTextScript(String(body.text))).catch(() => false)) return { tabId: id, found: true, ...this.page(wc) }
        await sleep(300)
      }
      return { tabId: id, found: false, ...this.page(wc) }
    }
    await sleep(Math.min(Number(body.ms ?? 1000), 30_000))
    return { tabId: id, ...this.page(wc) }
  }

  private async text(body: Body) {
    const { id, wc } = this.target(body.tabId)
    await this.settle(wc)
    const prompt = this.certificatePrompt(id)
    if (prompt) return { text: prompt.text }
    if (this.loadFailure(id)) return { text: this.loadFailureText(id) }
    const page = await this.run<BrowserReading>(wc, pageTextScript(body.maxChars ?? 20_000, body))
    return { ...page, text: formatBrowserReading(id, page, 'text') }
  }

  private async screenshot(body: Body) {
    const { id, wc } = this.target(body.tabId)
    await this.settle(wc)
    let data: string
    if (this.browser.isAttached(id)) {
      let image = await wc.capturePage()
      if (image.getSize().width > 1280) image = image.resize({ width: 1280 })
      data = image.toJPEG(70).toString('base64')
    } else {
      const shot = await this.cdp<{ data: string }>(wc, 'Page.captureScreenshot', { format: 'jpeg', quality: 70 })
      data = shot.data
    }
    return { tabId: id, url: wc.getURL(), mediaType: 'image/jpeg', data }
  }

  private async evaluate(body: Body) {
    const { id, wc } = this.target(body.tabId)
    const res = await this.cdp<{ result: { value?: unknown; description?: string }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(wc, 'Runtime.evaluate', {
      expression: String(body.expression),
      returnByValue: true,
      awaitPromise: true,
      userGesture: true
    })
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)
    return { tabId: id, value: res.result.value ?? res.result.description ?? null }
  }
}
