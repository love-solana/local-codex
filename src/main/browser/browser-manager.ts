import { POINT_INSPECTION } from './point-inspection'
import type { BrowserPointTarget } from '@shared/browser-annotations'
import { randomUUID } from 'node:crypto'
import { BrowserWindow, WebContentsView, session, type Session, type WebContents } from 'electron'
import { IPC, type BrowserAgentActivity, type BrowserState, type BrowserTabState, type Fingerprint, type Viewport } from '@shared/ipc'
import { toNavigableUrl } from './url'
import { attachShortcuts } from '../shortcuts'
import { attachBrowserContextMenu } from '../context-menu'

const PARTITION = 'persist:browser'
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock'])

interface Tab {
  navigationVersion?: number
  lastCertificate?: NonNullable<BrowserTabState['certificateError']>
  view: WebContentsView
  state: BrowserTabState
}

let configuredSession: Session | null = null

function originOf(url: string): string {
  try { return new URL(url).origin } catch { return '' }
}

function browserSession(): Session {
  if (configuredSession) return configuredSession
  const ses = session.fromPartition(PARTITION)
  ses.setUserAgent(ses.getUserAgent().replace(/ (Electron|electron-browser-builtin)\/\S+/g, ''))
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission))
  })
  configuredSession = ses
  return ses
}

export class BrowserManager {
  private readonly certificateExceptions = new Map<string, string>()
  private readonly tabs = new Map<string, Tab>()
  private projectId: string | null = null
  private activeId: string | null = null
  private attachedId: string | null = null
  private viewport: Viewport = { rect: null, visible: false }

  constructor(private readonly win: BrowserWindow) {
    win.on('closed', () => this.destroyAll())
  }

  create(input?: string, projectId: string | null = this.projectId): string {
    const id = randomUUID()
    const view = new WebContentsView({
      webPreferences: {
        session: browserSession(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    })
    view.setBackgroundColor('#00000000')

    const tab: Tab = {
      view,
      state: {
        id,
        projectId,
        url: '',
        title: 'New tab',
        favicon: null,
        loading: false,
        canGoBack: false,
        canGoForward: false,
        error: null
      }
    }
    this.tabs.set(id, tab)
    this.wire(tab)
    if (projectId === this.projectId) this.activeId = id

    if (input) this.navigate(id, input)
    else this.sync()
    return id
  }

  close(id: string): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (this.attachedId === id) this.detach()
    this.tabs.delete(id)
    tab.view.webContents.close()
    if (this.activeId === id) this.activeId = null
    this.sync()
  }

  activate(id: string | null, projectId?: string | null): void {
    if (projectId !== undefined) this.projectId = projectId
    if (id !== null && (!this.tabs.has(id) || this.tabs.get(id)!.state.projectId !== this.projectId)) return
    this.activeId = id
    this.sync()
  }

  navigate(id: string, input: string): void {
    const tab = this.tabs.get(id)
    const url = toNavigableUrl(input)
    if (!tab || !url) return
    tab.state.url = url
    tab.state.error = null
    tab.state.loadFailure = null
    if (!tab.state.certificatePending || tab.state.certificateError?.url !== url) {
      tab.state.certificateError = null
      tab.state.certificatePending = false
    }
    tab.state.insecure = this.certificateExceptions.has(originOf(url))
    const version = tab.navigationVersion = (tab.navigationVersion ?? 0) + 1
    tab.view.webContents.loadURL(url).catch((error: Error & { errno?: number }) => {
      if (!this.tabs.has(id) || tab.navigationVersion !== version || tab.state.url !== url || error.errno === -3) return
      this.failNavigation(tab, url, error.errno ?? -2, error.message)
    })
    this.sync()
  }

  back(id: string): void {
    this.withContents(id, (wc) => wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack())
  }

  forward(id: string): void {
    this.withContents(id, (wc) => wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward())
  }

  reload(id: string): void {
    const tab = this.tabs.get(id)
    if (tab?.state.certificateError) { this.navigate(id, tab.state.certificateError.url); return }
    this.withContents(id, (wc) => wc.reload())
  }

  /** App UI and browser warning refs approve only the exact currently failed certificate. */
  proceedCertificate(id: string, fingerprint: string): void {
    const tab = this.tabs.get(id)
    const failure = tab?.state.certificateError
    if (!tab || !failure || failure.fingerprint !== fingerprint) return
    this.certificateExceptions.set(originOf(failure.url), fingerprint)
    tab.state.certificatePending = true
    this.navigate(id, failure.url)
  }

  stop(id: string): void {
    this.withContents(id, (wc) => wc.stop())
  }

  openDevTools(id: string): void {
    this.withContents(id, (wc) => wc.openDevTools({ mode: 'detach' }))
  }

  setViewport(viewport: Viewport): void {
    this.viewport = viewport
    this.sync()
  }

  async capture(id: string): Promise<string | null> {
    const tab = this.tabs.get(id)
    if (!tab || this.attachedId !== id) return null
    const image = await tab.view.webContents.capturePage()
    return image.isEmpty() ? null : image.toDataURL()
  }

  async inspectPoint(id: string, x: number, y: number, expectedUrl: string): Promise<BrowserPointTarget | null> {
    const wc = this.contents(id)
    if (!wc || wc.getURL() !== expectedUrl || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 1 || y > 1) return null
    return wc.executeJavaScriptInIsolatedWorld(1998, [{ code: `(${POINT_INSPECTION})(${JSON.stringify({ x, y })})` }])
  }

  async fingerprint(id: string): Promise<Fingerprint | null> {
    const tab = this.tabs.get(id)
    if (!tab || !tab.state.url) return null
    return tab.view.webContents.executeJavaScript(`(() => ({
      userAgent: navigator.userAgent,
      webdriver: navigator.webdriver,
      brands: navigator.userAgentData ? navigator.userAgentData.brands.map(b => b.brand + ' ' + b.version) : null,
      languages: navigator.languages,
      plugins: navigator.plugins.length,
      webgl: (() => {
        try {
          const gl = document.createElement('canvas').getContext('webgl')
          const ext = gl.getExtension('WEBGL_debug_renderer_info')
          return gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
        } catch { return null }
      })()
    }))()`)
  }

  has(id: string): boolean {
    return this.tabs.has(id)
  }

  setAgentActivity(id: string, activity: BrowserAgentActivity | null): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    tab.state.activity = activity
    this.emit()
  }

  contents(id: string): WebContents | null {
    const tab = this.tabs.get(id)
    return tab && !tab.view.webContents.isDestroyed() ? tab.view.webContents : null
  }

  isAttached(id: string): boolean {
    return this.attachedId === id
  }

  /** The tab an agent acts on when it does not name one: the active tab, else the newest tab with a page. */
  automationTarget(): string | null {
    const active = this.activeId ? this.tabs.get(this.activeId) : undefined
    if (active?.state.url) return active.state.id
    const withPage = [...this.tabs.values()].filter((t) => t.state.url && t.state.projectId === this.projectId)
    return withPage.at(-1)?.state.id ?? active?.state.id ?? null
  }

  /** Brings a tab to the front so the user can watch the agent work in it. */
  reveal(id: string): void {
    if (this.activeId === id || !this.tabs.has(id) || this.tabs.get(id)!.state.projectId !== this.projectId) return
    this.activate(id)
  }

  snapshot(): BrowserState {
    return {
      tabs: [...this.tabs.values()].map((t) => ({ ...t.state })),
      activeId: this.activeId
    }
  }

  private wire(tab: Tab): void {
    const wc = tab.view.webContents
    attachBrowserContextMenu(wc, this.win, (url) => { this.create(url, tab.state.projectId ?? null) })
    const { state } = tab
    const refresh = (): void => {
      state.url = state.certificateError?.url || state.loadFailure?.url || wc.getURL() || state.url
      state.title = wc.getTitle() || state.url || 'New tab'
      state.loading = wc.isLoading()
      state.canGoBack = wc.navigationHistory.canGoBack()
      state.canGoForward = wc.navigationHistory.canGoForward()
      this.emit()
    }

    wc.setWindowOpenHandler(({ url }) => {
      this.create(url, state.projectId ?? null)
      return { action: 'deny' }
    })
    wc.on('certificate-error', (event, url, error, certificate, callback, isMainFrame) => {
      event.preventDefault()
      const origin = originOf(url)
      const fingerprint = certificate.fingerprint
      const approved = this.certificateExceptions.get(origin) === fingerprint
      if (isMainFrame) tab.lastCertificate = { url, error, fingerprint, issuer: certificate.issuerName }
      if (approved) {
        if (isMainFrame) state.insecure = true
        callback(true)
        this.emit()
        return
      }
      if (isMainFrame) {
        state.url = url
        state.insecure = true
        state.certificateError = { url, error, fingerprint, issuer: certificate.issuerName }
        state.certificatePending = false
        this.sync()
      }
      callback(false)
    })
    wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace) return
      if (state.certificateError?.url !== url) {
        state.certificateError = null
        state.certificatePending = false
      }
      state.loadFailure = null
      state.insecure = this.certificateExceptions.has(originOf(url))
    })
    wc.on('did-start-loading', () => {
      state.error = null
      refresh()
    })
    wc.on('did-stop-loading', refresh)
    wc.on('did-navigate', (_event, url, code, statusText) => {
      state.url = url
      state.certificateError = null
      state.certificatePending = false
      state.loadFailure = code >= 400 ? { url, code, description: `HTTP ${code}${statusText ? ` ${statusText}` : ''}` } : null
      state.error = state.loadFailure?.description ?? null
      refresh()
      this.sync()
    })
    wc.on('did-navigate-in-page', refresh)
    wc.on('page-title-updated', refresh)
    wc.on('page-favicon-updated', (_e, favicons) => {
      state.favicon = favicons[0] ?? null
      this.emit()
    })
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return
      this.failNavigation(tab, url, code, description)
    })
    wc.on('render-process-gone', (_e, details) => {
      state.error = `Page crashed: ${details.reason}`
      refresh()
    })
    attachShortcuts(wc, this.win)
  }

  private failNavigation(tab: Tab, url: string, code: number, description: string): void {
    const state = tab.state
    state.url = url
    state.loading = false
    state.certificatePending = false
    state.error = `${description} (${code}) ${url}`
    if (code <= -200 && code > -300 && tab.lastCertificate?.url === url) {
      state.certificateError = { ...tab.lastCertificate, error: description }
      state.insecure = true
      this.certificateExceptions.delete(originOf(url))
    } else if (!state.certificateError) state.loadFailure = { url, code, description }
    this.sync()
  }

  private sync(): void {
    const tab = this.activeId ? this.tabs.get(this.activeId) : undefined
    const { rect, visible } = this.viewport

    if (!tab || tab.state.certificateError || tab.state.loadFailure || tab.state.projectId !== this.projectId || !tab.state.url || !visible || !rect || rect.width <= 0 || rect.height <= 0) {
      this.detach()
    } else {
      if (this.attachedId !== tab.state.id) {
        this.detach()
        this.win.contentView.addChildView(tab.view)
        this.attachedId = tab.state.id
      }
      tab.view.setBounds(rect)
    }
    this.emit()
  }

  private detach(): void {
    if (!this.attachedId) return
    const tab = this.tabs.get(this.attachedId)
    if (tab && !this.win.isDestroyed()) this.win.contentView.removeChildView(tab.view)
    this.attachedId = null
  }

  private withContents(id: string, fn: (wc: WebContents) => unknown): void {
    const tab = this.tabs.get(id)
    if (tab && !tab.view.webContents.isDestroyed()) fn(tab.view.webContents)
  }

  private emit(): void {
    if (this.win.isDestroyed()) return
    this.win.webContents.send(IPC.browser.state, this.snapshot())
  }

  private destroyAll(): void {
    for (const tab of this.tabs.values()) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
    }
    this.tabs.clear()
    this.certificateExceptions.clear()
    this.attachedId = null
  }
}
