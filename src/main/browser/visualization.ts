import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import type { BrowserAgentActivity } from '@shared/ipc'
import type { BrowserManager } from './browser-manager'
import { visualScript, type VisualUpdate } from './visualization-script'

export const AUTOMATION_WORLD = 1999

const LABELS: Record<string, string> = {
  open: 'Opening page', history: 'Navigating page', snapshot: 'Inspecting page',
  click: 'Clicking element', type: 'Entering text', fill: 'Filling form',
  select: 'Selecting option', press: 'Pressing key', scroll: 'Scrolling page',
  wait: 'Waiting for page', text: 'Reading page', screenshot: 'Capturing screenshot',
  evaluate: 'Running page script'
}

interface Session {
  visible: boolean
  activity: BrowserAgentActivity
  clearTimer?: ReturnType<typeof setTimeout>
}

/** Visual feedback is best effort: a navigation or an unsupported document must never fail an action. */
export class BrowserVisualization {
  private readonly sessions = new WeakMap<WebContents, Session>()

  constructor(private readonly browser: BrowserManager) {}

  start(tabId: string, action: string): void {
    const wc = this.browser.contents(tabId)
    if (!wc) return
    const previous = this.sessions.get(wc)
    clearTimeout(previous?.clearTimer)
    if (!previous) {
      wc.on('dom-ready', () => {
        const session = this.sessions.get(wc)
        if (session?.visible) this.update(wc, session.activity.phase === 'running'
          ? { kind: 'status', label: session.activity.label }
          : { kind: 'finish', label: session.activity.label, failed: session.activity.phase === 'failed' })
      })
      wc.once('destroyed', () => clearTimeout(this.sessions.get(wc)?.clearTimer))
    }
    const activity: BrowserAgentActivity = {
      actionId: randomUUID(), action, label: LABELS[action] ?? 'Using browser',
      phase: 'running', timestamp: Date.now()
    }
    this.sessions.set(wc, { activity, visible: true })
    this.browser.setAgentActivity(tabId, activity)
    this.update(wc, { kind: 'status', label: activity.label })
  }

  update(wc: WebContents, update: VisualUpdate): void {
    if (wc.isDestroyed()) return
    void wc.executeJavaScriptInIsolatedWorld(AUTOMATION_WORLD, [{ code: visualScript(update) }]).catch(() => {})
  }

  finish(tabId: string, succeeded: boolean): void {
    const wc = this.browser.contents(tabId)
    if (!wc) return
    const session = this.sessions.get(wc)
    if (!session) return
    session.activity = {
      ...session.activity, phase: succeeded ? 'succeeded' : 'failed', timestamp: Date.now(),
      label: succeeded ? 'Action completed' : 'Browser action failed'
    }
    this.browser.setAgentActivity(tabId, session.activity)
    this.update(wc, { kind: 'finish', label: session.activity.label, failed: !succeeded })
    session.clearTimer = setTimeout(() => {
      if (this.sessions.get(wc) !== session) return
      session.visible = false
      this.browser.setAgentActivity(tabId, null)
      this.update(wc, { kind: 'clear' })
      // Keep the session entry so the navigation listener is installed only once.
    }, 1600)
    session.clearTimer.unref()
  }
}
