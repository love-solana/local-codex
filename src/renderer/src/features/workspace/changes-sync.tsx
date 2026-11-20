import { useEffect } from 'react'
import type { ProjectChangesResponse } from '@shared/tool-results'
import { agentApi } from '@/lib/services'
import { useChatPrefs } from '@/features/chat/chat-store'
import { useChanges } from './changes-store'

export function ProjectChangesSync({ enabled }: { enabled: boolean }) {
  const projectId = useChatPrefs((s) => s.projectId)
  useEffect(() => {
    const store = useChanges.getState
    store().selectProject(projectId)
    if (!enabled || !projectId) return
    let cancelled = false
    let cursor = 0
    let timer: ReturnType<typeof setTimeout>
    const sync = async () => {
      try {
        const result = await agentApi<ProjectChangesResponse>(`/api/projects/${encodeURIComponent(projectId)}/changes?after=${cursor}`)
        if (!cancelled) { store().receive(projectId, result); cursor = result.cursor }
      } catch (error) {
        if (!cancelled) store().fail(projectId, (error as Error).message)
      } finally {
        if (!cancelled) timer = setTimeout(sync, document.hidden ? 5000 : 1500)
      }
    }
    void sync()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [enabled, projectId])
  return null
}
