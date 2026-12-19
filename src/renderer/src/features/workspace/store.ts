import { create } from 'zustand'
import type { BrowserState, BrowserTabState } from '@shared/ipc'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'

export type ToolKind = 'files' | 'terminal' | 'changes' | 'cartable'
export type WorkspaceTabKind = 'launcher' | 'browser' | ToolKind

export interface WorkspaceTab {
  id: string
  kind: WorkspaceTabKind
  projectId?: string | null
  projectPath?: string
  projectName?: string
}

interface WorkspaceSession {
  tabs: WorkspaceTab[]
  activeId: string | null
  visible: boolean
  fullView: boolean
  recentUrls: { url: string; title: string }[]
}

interface WorkspaceStore {
  projectId: string | null
  parked: Record<string, WorkspaceSession>
  switchProject(projectId: string | null): void
  visible: boolean
  toggleVisible(visible?: boolean): void
  fullView: boolean
  toggleFullView(): void
  tabs: WorkspaceTab[]
  activeId: string | null
  browser: BrowserState
  overlays: number
  freezing: boolean
  snapshot: string | null
  addressFocusToken: number

  applyBrowserState(state: BrowserState): void
  newTab(input?: string, revealWorkspace?: boolean): Promise<void>
  openBrowser(input?: string, replaceId?: string): Promise<void>
  recentUrls: { url: string; title: string }[]
  openTool(kind: ToolKind, replaceId?: string): void
  activate(id: string | null): void
  closeTab(id: string): void
  focusAddress(): void
  pushOverlay(): Promise<void>
  popOverlay(): void
}

const api = () => window.desktop.browser
let toolCounter = 0
const scopeKey = (id: string | null) => id ?? '__no_project__'
const workspaceVisibleKey = 'workspace:visible'
const savedWorkspaceVisible = (): boolean => localStorage.getItem(workspaceVisibleKey) !== 'false'
const saveWorkspaceVisible = (visible: boolean): void => localStorage.setItem(workspaceVisibleKey, String(visible))
const recentsKey = (id: string | null) => `browser:recents:${scopeKey(id)}`
let creatingBrowsers = 0
const savedRecents = (projectId: string | null): { url: string; title: string }[] => {
  try { const entries = JSON.parse(localStorage.getItem(recentsKey(projectId)) || '[]'); return Array.isArray(entries) ? entries.filter((entry) => typeof entry.url === 'string' && /^https?:/.test(entry.url) && typeof entry.title === 'string').slice(0, 12) : [] } catch { return [] }
}

function sessionState(state: WorkspaceSession): WorkspaceSession {
  return { tabs: state.tabs, activeId: state.activeId, visible: state.visible, fullView: state.fullView, recentUrls: state.recentUrls }
}
const emptySession = (projectId: string | null): WorkspaceSession => ({ tabs: [], activeId: null, visible: savedWorkspaceVisible(), fullView: false, recentUrls: savedRecents(projectId) })

export const useWorkspace = create<WorkspaceStore>((set, get) => ({
  projectId: useChatPrefs.getState().projectId,
  parked: {},
  switchProject(projectId) {
    const prev = get()
    if (prev.projectId === projectId) return
    const parked = { ...prev.parked, [scopeKey(prev.projectId)]: sessionState(prev) }
    const next = parked[scopeKey(projectId)] ?? emptySession(projectId)
    delete parked[scopeKey(projectId)]
    saveWorkspaceVisible(next.visible)
    set({ ...next, parked, projectId, snapshot: null, freezing: false })
    const tab = next.tabs.find((tab) => tab.id === next.activeId)
    // Detach the old project's native browser view before React paints the new pane.
    void window.desktop?.browser.activate(tab?.kind === 'browser' ? tab.id : null, projectId)
  },
  visible: savedWorkspaceVisible(),
  toggleVisible: (visible) => set((state) => {
    const next = visible ?? !state.visible
    saveWorkspaceVisible(next)
    return { visible: next, fullView: next ? state.fullView : false }
  }),
  fullView: false,
  toggleFullView: () => set((state) => {
    saveWorkspaceVisible(true)
    return { visible: true, fullView: !state.fullView }
  }),
  tabs: [],
  activeId: null,
  browser: { tabs: [], activeId: null },
  overlays: 0,
  freezing: false,
  snapshot: null,
  addressFocusToken: 0,
  recentUrls: savedRecents(useChatPrefs.getState().projectId),

  applyBrowserState(state) {
    const prev = get()
    const ids = new Set(state.tabs.map((tab) => tab.id))
    const agentTab = state.tabs.find((tab) => tab.projectId === prev.projectId && tab.activity?.phase === 'running'
      && tab.activity.actionId !== prev.browser.tabs.find((old) => old.id === tab.id)?.activity?.actionId)
    const known = new Set([...prev.tabs, ...Object.values(prev.parked).flatMap((session) => session.tabs)].map((tab) => tab.id))
    const adopted = state.tabs.filter((tab) => !known.has(tab.id) && (tab.projectId !== undefined || !creatingBrowsers)).map((tab) => ({ id: tab.id, kind: 'browser' as const, projectId: tab.projectId === undefined ? prev.projectId : tab.projectId }))
    const update = (session: WorkspaceSession, projectId: string | null, added: WorkspaceTab[] = []) => {
      const tabs = [...session.tabs.filter((tab) => tab.kind !== 'browser' || ids.has(tab.id)), ...added]
      let activeId = session.activeId
      if (projectId === prev.projectId && agentTab) activeId = agentTab.id
      if (added.some((tab) => tab.id === state.activeId)) activeId = state.activeId
      if (projectId === prev.projectId && state.activeId !== prev.browser.activeId && tabs.some((tab) => tab.id === state.activeId)) activeId = state.activeId
      if (activeId && !tabs.some((tab) => tab.id === activeId)) activeId = tabs.at(-1)?.id ?? null
      const recentUrls = [...session.recentUrls]
      for (const tab of state.tabs) {
        if (!tabs.some((item) => item.id === tab.id) || !/^https?:/.test(tab.url) || tab.loading || tab.error) continue
        if (prev.browser.tabs.some((old) => old.id === tab.id && old.url === tab.url && old.title === tab.title && !old.loading)) continue
        const existing = recentUrls.findIndex((entry) => entry.url === tab.url)
        if (existing >= 0) recentUrls.splice(existing, 1)
        recentUrls.unshift({ url: tab.url, title: tab.title || tab.url })
      }
      recentUrls.splice(12)
      try { localStorage.setItem(recentsKey(projectId), JSON.stringify(recentUrls)) } catch { /* Keep in-memory history. */ }
      return { ...sessionState(session), tabs, activeId, recentUrls }
    }
    const sessions = { ...prev.parked }
    for (const tab of adopted) if (tab.projectId !== prev.projectId && !sessions[scopeKey(tab.projectId ?? null)]) sessions[scopeKey(tab.projectId ?? null)] = emptySession(tab.projectId ?? null)
    const parked = Object.fromEntries(Object.entries(sessions).map(([key, session]) => {
      const owner = key === '__no_project__' ? null : key
      return [key, update(session, owner, adopted.filter((tab) => tab.projectId === owner))]
    }))
    if (agentTab) saveWorkspaceVisible(true)
    set({ ...update(prev, prev.projectId, adopted.filter((tab) => tab.projectId === prev.projectId)), ...(agentTab ? { visible: true } : {}), parked, browser: state })
  },

  async newTab(input, revealWorkspace = true) {
    if (input) return get().openBrowser(input)
    const id = `launcher-${++toolCounter}`
    if (revealWorkspace) saveWorkspaceVisible(true)
    set((state) => ({ ...(revealWorkspace ? { visible: true } : {}), tabs: [...state.tabs, { id, kind: 'launcher', projectId: state.projectId }], activeId: id }))
    await api().activate(null, get().projectId)
  },

  async openBrowser(input, replaceId) {
    const projectId = get().projectId
    saveWorkspaceVisible(true)
    set({ visible: true })
    creatingBrowsers++
    let id: string
    try { id = await api().create(input, projectId) }
    finally { creatingBrowsers-- }
    // The user can switch projects while IPC creates the native tab.
    const state = get()
    const session = state.projectId === projectId ? sessionState(state) : state.parked[scopeKey(projectId)] ?? emptySession(projectId)
    const tab: WorkspaceTab = { id, kind: 'browser', projectId }
    const tabs = replaceId ? session.tabs.filter((item) => item.id !== id).map((item) => item.id === replaceId ? tab : item) : [...session.tabs.filter((item) => item.id !== id), tab]
    if (!tabs.some((item) => item.id === id)) tabs.push(tab)
    const next = { ...session, tabs, activeId: id }
    if (state.projectId === projectId) set(next)
    else set({ parked: { ...state.parked, [scopeKey(projectId)]: next } })
    get().applyBrowserState(await api().getState())
    if (get().projectId === projectId) { get().activate(id); get().focusAddress() }
    else {
      const active = get().tabs.find((item) => item.id === get().activeId)
      void api().activate(active?.kind === 'browser' ? active.id : null, get().projectId)
    }
  },

  openTool(kind, replaceId) {
    saveWorkspaceVisible(true)
    set({ visible: true })
    const project = useChatData.getState().projects.find((item) => item.id === useChatPrefs.getState().projectId)
    const existing = !replaceId && get().tabs.find((t) => t.kind === kind && (kind !== 'terminal' || t.projectPath === project?.path))
    if (existing) { get().activate(existing.id); return }
    const id = `${kind}-${++toolCounter}`
    const { tabs } = get()
    const replaced = replaceId ? tabs.find((t) => t.id === replaceId) : undefined
    const tab = { id, kind, projectId: get().projectId, projectPath: project?.path, projectName: project?.name }
    const next = replaced ? tabs.map((t) => (t.id === replaceId ? tab : t)) : [...tabs, tab]
    set({ tabs: next })
    if (replaced?.kind === 'browser') api().close(replaced.id)
    get().activate(id)
  },

  activate(id) {
    const tab = get().tabs.find((t) => t.id === id)
    set({ activeId: tab ? tab.id : null })
    api().activate(tab?.kind === 'browser' ? tab.id : null, get().projectId)
  },

  closeTab(id) {
    const { tabs, activeId } = get()
    const index = tabs.findIndex((t) => t.id === id)
    if (index === -1) return
    const closing = tabs[index]
    const rest = tabs.filter((t) => t.id !== id)
    const next = activeId === id ? (rest[index] ?? rest[index - 1] ?? null) : rest.find((t) => t.id === activeId)
    set({ tabs: rest })
    if (closing.kind === 'browser') api().close(id)
    get().activate(next?.id ?? null)
  },

  focusAddress() {
    set((s) => ({ addressFocusToken: s.addressFocusToken + 1 }))
  },

  async pushOverlay() {
    const overlays = get().overlays + 1
    set({ overlays, freezing: overlays === 1 })
    if (overlays !== 1) return

    const projectId = get().projectId
    const tab = activeBrowserTab(get())
    const snapshot = tab?.url ? await api().capture(tab.id).catch(() => null) : null
    if (get().overlays > 0 && get().projectId === projectId) set({ snapshot, freezing: false })
    else set({ freezing: false })
  },

  popOverlay() {
    const overlays = Math.max(0, get().overlays - 1)
    set({ overlays })
    if (overlays === 0) {
      setTimeout(() => {
        if (get().overlays === 0) set({ snapshot: null })
      }, 120)
    }
  }
}))

export function activeBrowserTab(state: Pick<WorkspaceStore, 'activeId' | 'tabs' | 'browser'>): BrowserTabState | null {
  const tab = state.tabs.find((t) => t.id === state.activeId)
  if (!tab || tab.kind !== 'browser') return null
  return state.browser.tabs.find((t) => t.id === tab.id) ?? null
}

export function useActiveBrowserTab(): BrowserTabState | null {
  return useWorkspace((s) => activeBrowserTab(s))
}

// All ways of selecting a chat/project update the same preference store. Switch
// synchronously so no render can pair the new chat with the old project's tabs.
useChatPrefs.subscribe((state, previous) => {
  if (state.projectId !== previous.projectId) useWorkspace.getState().switchProject(state.projectId)
})
