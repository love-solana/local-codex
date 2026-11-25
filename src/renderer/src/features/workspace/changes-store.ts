import { createStore, useStore } from 'zustand'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { useWorkspaceProjectId } from './project-context'
import type { FileChangeResult, ProjectChangesResponse, ReviewScope } from '@shared/tool-results'
import { useWorkspace } from './store'

export interface ChangeEntry extends FileChangeResult { id: string }

interface ChangesStore {
  entries: ChangeEntry[]
  selectedId: string | null
  scope: ReviewScope | 'snapshot'
  setScope(scope: ReviewScope | 'snapshot'): void
  projectId: string | null
  projectPath: string | null
  loading: boolean
  error: string | null
  warning: string | null
  receive(projectId: string, response: ProjectChangesResponse): void
  fail(projectId: string, error: string): void
  remember(id: string, result: FileChangeResult): void
  select(id: string): void
  open(id: string, result: FileChangeResult): void
}

const stores = new Map<string | null, ReturnType<typeof createChangesStore>>()
function createChangesStore(projectId: string | null) {
  return createStore<ChangesStore>((set, get) => ({
    entries: [],
    selectedId: null,
    scope: 'last-turn',
    setScope: (scope) => set({ scope, selectedId: null }),
    projectId,
    projectPath: useChatData.getState().projects.find((project) => project.id === projectId)?.path ?? null,
    loading: Boolean(projectId),
    error: null,
    warning: null,
    receive(projectId, response) {
      if (get().projectId !== projectId) return
      const incoming = response.entries.map((entry) => ({ ...entry, id: entry.id! }))
      set((s) => {
        const merged = new Map(s.entries.map((entry) => [entry.id, entry]))
        for (const entry of incoming) merged.set(entry.id, entry)
        return { entries: [...merged.values()].slice(-400), projectPath: s.projectPath ?? response.projectPath, loading: false, error: null, warning: response.warning ?? null }
      })
    },
    fail(projectId, error) { if (get().projectId === projectId) set({ loading: false, error }) },
    remember(id, result) {
      const owner = useChatData.getState().projects.find((project) => project.path === result.projectPath)
      if (owner && owner.id !== projectId) { getProjectChangesStore(owner.id).getState().remember(id, result); return }
      const key = result.id ?? id
      set((s) => s.entries.some((e) => e.id === key)
        ? s
        : { entries: [...s.entries, { ...result, id: key }].slice(-400) })
    },
    select: (selectedId) => set({ selectedId }),
    open(id, result) {
      const owner = useChatData.getState().projects.find((project) => project.path === result.projectPath)
      if (owner && owner.id !== projectId) { getProjectChangesStore(owner.id).getState().open(id, result); return }
      get().remember(id, result)
      set({ selectedId: result.id ?? id, projectPath: result.projectPath, scope: 'snapshot' })
      if (useChatPrefs.getState().projectId === projectId) useWorkspace.getState().openTool('changes')
    },
  }))
}

export function getProjectChangesStore(projectId: string | null) {
  let store = stores.get(projectId)
  if (!store) { store = createChangesStore(projectId); stores.set(projectId, store) }
  return store
}

export function useChanges<T = ChangesStore>(selector: (state: ChangesStore) => T = ((state) => state as unknown as T)) {
  const projectId = useWorkspaceProjectId()
  return useStore(getProjectChangesStore(projectId), selector)
}
useChanges.getState = () => getProjectChangesStore(useChatPrefs.getState().projectId).getState()
