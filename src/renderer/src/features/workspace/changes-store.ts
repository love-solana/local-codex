import { create } from 'zustand'
import type { FileChangeResult } from '@shared/tool-results'
import { useWorkspace } from './store'

export interface ChangeEntry extends FileChangeResult { id: string }

interface ChangesStore {
  entries: ChangeEntry[]
  selectedId: string | null
  remember(id: string, result: FileChangeResult): void
  select(id: string): void
  open(id: string, result: FileChangeResult): void
}

export const useChanges = create<ChangesStore>((set, get) => ({
  entries: [],
  selectedId: null,
  remember(id, result) {
    set((s) => s.entries.some((e) => e.id === id)
      ? s
      : { entries: [...s.entries, { ...result, id }] })
  },
  select: (selectedId) => set({ selectedId }),
  open(id, result) {
    get().remember(id, result)
    set({ selectedId: id })
    useWorkspace.getState().openTool('changes')
  },
}))
