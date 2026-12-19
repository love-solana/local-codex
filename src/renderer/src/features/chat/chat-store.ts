import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { agentApi, backendApi } from '@/lib/services'
import type { ModelGroup, Project } from '@/lib/types'
import { reasoningConfig, selectedEffort } from '@shared/reasoning'

export type ChatMode = 'chat' | 'agent'
export type ThemePreference = 'light' | 'dark' | 'system'
export type SettingsSection = 'providers' | 'models' | 'mcp' | 'automations' | 'services' | 'general'

export interface ModelChoice {
  providerId: string
  modelId: string
}

interface ChatPrefs {
  theme: ThemePreference
  mode: ChatMode
  model: ModelChoice | null
  reasoningEfforts: Record<string, string>
  setReasoningEffort(value?: string): void
  setTheme(theme: ThemePreference): void
  autoApprove: boolean
  projectId: string | null
  sidebarOpen: boolean
  setMode(mode: ChatMode): void
  setModel(model: ModelChoice | null): void
  setAutoApprove(value: boolean): void
  setProjectId(id: string | null): void
  toggleSidebar(open?: boolean): void
}

export const useChatPrefs = create<ChatPrefs>()(
  persist(
    (set) => ({
      mode: 'chat',
      theme: 'dark',
      reasoningEfforts: {},
      setReasoningEffort: (value) => set((s) => {
        if (!s.model) return {}
        const key = JSON.stringify([s.model.providerId, s.model.modelId])
        const reasoningEfforts = { ...s.reasoningEfforts }
        if (value) reasoningEfforts[key] = value
        else delete reasoningEfforts[key]
        return { reasoningEfforts }
      }),
      setTheme: (theme) => set({ theme }),
      model: null,
      autoApprove: false,
      projectId: null,
      sidebarOpen: true,
      setMode: (mode) => set({ mode }),
      setModel: (model) => set({ model }),
      setAutoApprove: (autoApprove) => set({ autoApprove }),
      setProjectId: (projectId) => set({ projectId }),
      toggleSidebar: (open) => set((s) => ({ sidebarOpen: open ?? !s.sidebarOpen }))
    }),
    { name: 'chat:prefs' }
  )
)

interface ChatData {
  threadActivity: Record<string, number>
  touchThread(id: string, timestamp?: number): void
  projects: Project[]
  models: ModelGroup[]
  modelsLoading: boolean
  modelsLoadFailed: boolean
  scheduledOpen: boolean
  cartableOpen: boolean
  setCartableOpen(open: boolean): void
  setScheduledOpen(open: boolean): void
  settingsOpen: boolean
  settingsSection: SettingsSection
  /** A thread another surface (e.g. an automation run) asked the chat to open. */
  pendingThreadId: string | null
  openThread(id: string): void
  clearPendingThread(): void
  loadProjects(): Promise<void>
  loadModels(refresh?: boolean): Promise<void>
  addProject(path: string): Promise<Project>
  removeProject(id: string): Promise<void>
  openSettings(section?: SettingsSection): void
  closeSettings(): void
}

let modelLoadId = 0

export const useChatData = create<ChatData>((set, get) => ({
  threadActivity: {},
  touchThread: (id, timestamp = Date.now()) => set((s) => ({ threadActivity: { ...s.threadActivity, [id]: Math.max(s.threadActivity[id] ?? 0, timestamp) } })),
  projects: [],
  models: [],
  modelsLoading: false,
  modelsLoadFailed: false,
  scheduledOpen: false,
  cartableOpen: false,
  setCartableOpen: (cartableOpen) => set({ cartableOpen, scheduledOpen: false }),
  setScheduledOpen: (scheduledOpen) => set({ scheduledOpen, cartableOpen: false }),
  settingsOpen: false,
  settingsSection: 'providers',
  pendingThreadId: null,
  openThread: (id) => set({ pendingThreadId: id, settingsOpen: false, scheduledOpen: false, cartableOpen: false }),
  clearPendingThread: () => set({ pendingThreadId: null }),

  async loadProjects() {
    set({ projects: await backendApi<Project[]>('/projects') })
  },

  async loadModels(refresh = false) {
    const loadId = ++modelLoadId
    set({ modelsLoading: true, modelsLoadFailed: false })
    try {
      const models = await agentApi<ModelGroup[]>(refresh ? '/api/models?refresh=1' : '/api/models')
      if (loadId !== modelLoadId) return
      set({ models })
      const prefs = useChatPrefs.getState()
      const current = prefs.model
      const valid = current && models.some((g) => g.providerId === current.providerId && g.models.some((m) => m.id === current.modelId))
      if (!valid) {
        const first = models.find((g) => g.models.length)
        prefs.setModel(first ? { providerId: first.providerId, modelId: first.models[0].id } : null)
      }
    } catch (error) {
      if (loadId === modelLoadId) set({ modelsLoadFailed: true })
      throw error
    } finally {
      if (loadId === modelLoadId) set({ modelsLoading: false })
    }
  },

  async addProject(path) {
    const project = await backendApi<Project>('/projects', { method: 'POST', body: { path } })
    await get().loadProjects()
    return project
  },

  async removeProject(id) {
    await backendApi(`/projects/${id}`, { method: 'DELETE' })
    if (useChatPrefs.getState().projectId === id) useChatPrefs.getState().setProjectId(null)
    await get().loadProjects()
  },

  openSettings: (section) => set((s) => ({ settingsOpen: true, settingsSection: section ?? s.settingsSection })),
  closeSettings: () => set({ settingsOpen: false })
}))

export function currentReasoningEffort(): string | undefined {
  const { model, reasoningEfforts } = useChatPrefs.getState()
  if (!model) return undefined
  const group = useChatData.getState().models.find((g) => g.providerId === model.providerId)
  const info = group?.models.find((m) => m.id === model.modelId)
  const config = info?.reasoningConfig ?? (group ? reasoningConfig(group.kind, model.modelId, undefined, info?.reasoning) : undefined)
  const value = reasoningEfforts[JSON.stringify([model.providerId, model.modelId])]
  return selectedEffort(config, value)
}
