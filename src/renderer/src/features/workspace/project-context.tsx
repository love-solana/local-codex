import { createContext, useContext } from 'react'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'

// Parked panes retain their owning project even when the chat selection changes.
export const WorkspaceProject = createContext<string | null | undefined>(undefined)

export function useWorkspaceProjectId() {
  const owner = useContext(WorkspaceProject)
  const selected = useChatPrefs((state) => state.projectId)
  return owner === undefined ? selected : owner
}

export function useWorkspaceProject() {
  const projectId = useWorkspaceProjectId()
  return useChatData((state) => state.projects.find((project) => project.id === projectId))
}
