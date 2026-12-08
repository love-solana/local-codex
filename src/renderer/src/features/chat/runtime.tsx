import { BrowserAnnotationBridge } from './browser-annotations'
import { EMPTY_MCP_SELECTION, useMcpSelection } from './mcp-store'
import { useMessageDirection } from './message-direction'
import { useStoredMessageTimes } from './message-time'
import { currentReasoningEffort } from './chat-store'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
  AssistantRuntimeProvider,
  useAui,
  useAuiState,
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
import { useChatData, useChatPrefs } from './chat-store'
import { recoveryFetch } from './recovery'
import { dataAttachmentAdapter } from './data-attachments'

interface StoredMessage {
  id: string
  parent_id: string | null
  format: string
  content: Record<string, unknown>
  created_at?: string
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
          useStoredMessageTimes.setState((state) => ({
            times: { ...state.times, ...Object.fromEntries(rows.filter((row) => row.created_at).map((row) => [row.id, row.created_at!])) }
          }))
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
          useChatData.getState().touchThread(remoteId)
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
          useChatData.getState().touchThread(remoteId)
        }
      })
    }),
    [aui]
  )
  const attachments = useMemo(() => dataAttachmentAdapter(() => aui.threadListItem().initialize()), [aui])
  return useMemo(() => ({ history, attachments }), [history, attachments])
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
    const custom = options?.custom
    const projectId = custom && Object.hasOwn(custom, 'projectId') ? custom.projectId : prefs.projectId
    const mode = custom?.mode ?? prefs.mode
    const thread = await backendApi<ThreadRecord>('/threads', { method: 'POST', body: { project_id: projectId, mode } })
    useMcpSelection.getState().initialize(_threadId, thread.id)
    useMessageDirection.getState().initialize(_threadId, thread.id)
    useChatData.getState().touchThread(thread.id, new Date(thread.updated_at).getTime())
    return { remoteId: thread.id }
  },
  async rename(remoteId, title) {
    await backendApi(`/threads/${remoteId}`, { method: 'PATCH', body: { title } })
  },
  async updateCustom(remoteId, custom) {
    await backendApi(`/threads/${remoteId}`, {
      method: 'PATCH',
      body: { ...(custom && Object.hasOwn(custom, 'projectId') ? { project_id: custom.projectId } : {}), ...(custom?.mode ? { mode: custom.mode } : {}) }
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
    const completed = messages.find((message) => message.role === 'assistant' &&
      message.status?.type === 'complete' && typeof message.metadata.custom?.workedMs === 'number' &&
      message.content.some((part) => part.type === 'text' && part.text.trim()))
    const modelId = completed?.metadata.custom?.modelId
    const providerId = completed?.metadata.custom?.providerId
    return createAssistantStream(async (controller) => {
      // The SDK requests titles on send and after cancellation too.
      const firstUser = messages.find((message) => message.role === 'user')
      if (!completed || !firstUser) return
      const { title } = await agentApi<{ title: string }>(`/api/threads/${remoteId}/title`, {
        method: 'POST',
        body: { messages: plainMessages([firstUser, completed]), completed: true, providerId, modelId }
      })
      controller.appendText(title)
    })
  },
  unstable_useAdapters: useThreadAdapters
}

/** Keep the draft's context on the thread before initialize(), then restore it on selection. */
function ThreadContextSync() {
  const aui = useAui()
  const item = useAuiState((s) => s.threads.threadItems.find((t) => t.id === s.threads.mainThreadId))
  const projectId = useChatPrefs((s) => s.projectId)
  const mode = useChatPrefs((s) => s.mode)
  const restored = useRef<string | null>(null)
  useEffect(() => {
    if (!item) return
    useMcpSelection.setState({ activeChat: item.remoteId ?? item.id })
    if (!item.remoteId) {
      restored.current = null
      if (item.custom?.projectId !== projectId || item.custom?.mode !== mode) {
        aui.threads().item({ id: item.id }).updateCustom({ ...item.custom, projectId, mode })
      }
      return
    }
    if (restored.current === item.id || !item.custom || !Object.hasOwn(item.custom, 'projectId')) return
    restored.current = item.id
    const prefs = useChatPrefs.getState()
    prefs.setProjectId((item.custom.projectId as string | null) ?? null)
    if (item.custom.mode === 'chat' || item.custom.mode === 'agent') prefs.setMode(item.custom.mode)
  }, [aui, item, projectId, mode])
  return null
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
            reasoningEffort: currentReasoningEffort(),
            projectId: prefs.projectId,
            mcpSelection: useMcpSelection.getState().chats[useMcpSelection.getState().activeChat] ?? EMPTY_MCP_SELECTION,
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

  return <AssistantRuntimeProvider runtime={runtime}><ThreadContextSync /><BrowserAnnotationBridge />{children}</AssistantRuntimeProvider>
}
