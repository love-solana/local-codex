import { create } from 'zustand'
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
  selectProject(projectId: string | null): void
  receive(projectId: string, response: ProjectChangesResponse): void
  fail(projectId: string, error: string): void
  remember(id: string, result: FileChangeResult): void
  select(id: string): void
  open(id: string, result: FileChangeResult): void
}

export const useChanges = create<ChangesStore>((set, get) => ({
  entries: [],
  selectedId: null,
  scope: 'last-turn',
  setScope: (scope) => set({ scope, selectedId: null }),
  projectId: null,
  projectPath: null,
  loading: false,
  error: null,
  warning: null,
  selectProject(projectId) {
    set({ projectId, projectPath: null, selectedId: null, scope: 'last-turn', loading: Boolean(projectId), error: null, warning: null })
  },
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
    const key = result.id ?? id
    set((s) => s.entries.some((e) => e.id === key)
      ? s
      : { entries: [...s.entries, { ...result, id: key }].slice(-400) })
  },
  select: (selectedId) => set({ selectedId }),
  open(id, result) {
    get().remember(id, result)
    set({ selectedId: result.id ?? id, projectPath: result.projectPath, scope: 'snapshot' })
    useWorkspace.getState().openTool('changes')
  },
}))
