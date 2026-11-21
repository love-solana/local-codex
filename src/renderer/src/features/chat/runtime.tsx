import { useMemo, type ReactNode } from 'react'
import {
  AssistantRuntimeProvider,
  useAui,
  useRemoteThreadListRuntime,
  type RemoteThreadListAdapter,
  type ThreadHistoryAdapter,
  type ThreadMessage
} from '@assistant-ui/react'
import { AssistantChatTransport, useChatRuntime } from '@assistant-ui/ai-sdk'
import { lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai'
import { createAssistantStream } from 'assistant-stream'
import { agentApi, backendApi } from '@/lib/services'
import type { ThreadRecord } from '@/lib/types'
import { useChatPrefs } from './chat-store'
import { recoveryFetch } from './recovery'

interface StoredMessage {
  id: string
  parent_id: string | null
  format: string
  content: Record<string, unknown>
}

function useThreadAdapters() {
  const aui = useAui()
  const history = useMemo<ThreadHistoryAdapter>(
    () => ({
      async load() {
        return { messages: [] }
      },
      async append() {},
      withFormat: (fmt) => ({
        async load() {
          const { remoteId } = aui.threadListItem().getState()
          if (!remoteId) return { messages: [] }
          const rows = await backendApi<StoredMessage[]>(`/threads/${remoteId}/messages`)
          return {
            messages: rows
              .filter((row) => row.format === fmt.format)
              .map((row) => fmt.decode({ id: row.id, parent_id: row.parent_id, format: row.format, content: row.content as never }))
          }
        },
        async append(item) {
          const { remoteId } = await aui.threadListItem().initialize()
          await backendApi(`/threads/${remoteId}/messages`, {
            method: 'POST',
            body: { id: fmt.getId(item.message), parent_id: item.parentId, format: fmt.format, content: fmt.encode(item) }
          })
        },
        async update(item, localMessageId) {
          const { remoteId } = await aui.threadListItem().initialize()
          await backendApi(`/threads/${remoteId}/messages/${localMessageId}`, {
            method: 'PATCH',
            body: { format: fmt.format, content: fmt.encode(item) }
          }).catch(async () => {
            await backendApi(`/threads/${remoteId}/messages`, {
              method: 'POST',
              body: { id: localMessageId, parent_id: item.parentId, format: fmt.format, content: fmt.encode(item) }
            })
          })
        }
      })
    }),
    [aui]
  )
  return useMemo(() => ({ history }), [history])
}

function toMeta(t: ThreadRecord) {
  return {
    status: t.status,
    remoteId: t.id,
    title: t.title ?? undefined,
    lastMessageAt: new Date(t.updated_at),
    custom: { projectId: t.project_id, mode: t.mode }
  }
}

function plainMessages(messages: readonly ThreadMessage[]) {
  return messages.slice(0, 4).map((m) => ({
    id: m.id,
    role: m.role,
    parts: m.content.flatMap((p) => (p.type === 'text' ? [{ type: 'text' as const, text: p.text }] : []))
  }))
}

const threadListAdapter: RemoteThreadListAdapter = {
  async list() {
    const rows = await backendApi<ThreadRecord[]>('/threads')
    return { threads: rows.map(toMeta) }
  },
  async initialize(_threadId, options) {
    const prefs = useChatPrefs.getState()
    const projectId = (options?.custom?.projectId as string | null | undefined) ?? prefs.projectId
    const thread = await backendApi<ThreadRecord>('/threads', { method: 'POST', body: { project_id: projectId, mode: prefs.mode } })
    return { remoteId: thread.id }
  },
  async rename(remoteId, title) {
    await backendApi(`/threads/${remoteId}`, { method: 'PATCH', body: { title } })
  },
  async updateCustom(remoteId, custom) {
    await backendApi(`/threads/${remoteId}`, {
      method: 'PATCH',
      body: { project_id: (custom?.projectId as string | null | undefined) ?? null, ...(custom?.mode ? { mode: custom.mode } : {}) }
    })
  },
  async archive(remoteId) {
    await backendApi(`/threads/${remoteId}`, { method: 'PATCH', body: { status: 'archived' } })
  },
  async unarchive(remoteId) {
    await backendApi(`/threads/${remoteId}`, { method: 'PATCH', body: { status: 'regular' } })
  },
  async delete(remoteId) {
    await backendApi(`/threads/${remoteId}`, { method: 'DELETE' })
  },
  async fetch(remoteId) {
    return toMeta(await backendApi<ThreadRecord>(`/threads/${remoteId}`))
  },
  async generateTitle(remoteId, messages) {
    const model = useChatPrefs.getState().model
    return createAssistantStream(async (controller) => {
      const { title } = await agentApi<{ title: string }>(`/api/threads/${remoteId}/title`, {
        method: 'POST',
        body: { messages: plainMessages(messages), providerId: model?.providerId, modelId: model?.modelId }
      })
      controller.appendText(title)
    })
  },
  unstable_useAdapters: useThreadAdapters
}

export function ChatRuntimeProvider({ agentUrl, token, children }: { agentUrl: string; token: string; children: ReactNode }) {
  const transport = useMemo(
    () =>
      new AssistantChatTransport({
        api: `${agentUrl}/api/chat`,
        headers: () => ({ Authorization: `Bearer ${token}` }),
        fetch: recoveryFetch(agentUrl, token),
        body: () => {
          const prefs = useChatPrefs.getState()
          return {
            requestId: crypto.randomUUID(),
            mode: prefs.mode,
            providerId: prefs.model?.providerId,
            modelId: prefs.model?.modelId,
            projectId: prefs.projectId,
            autoApprove: prefs.autoApprove
          }
        }
      }),
    [agentUrl, token]
  )

  const runtime = useRemoteThreadListRuntime({
    runtimeHook: () =>
      useChatRuntime({
        transport,
        sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses
      }),
    adapter: threadListAdapter
  })

  return <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
}
