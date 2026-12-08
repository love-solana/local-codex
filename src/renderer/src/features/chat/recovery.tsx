import { CompactionNotice } from './compaction-notice'
import { createRecoveryFetch } from './recovery-transport'
import { create } from 'zustand'
import { useEffect, useRef, useState } from 'react'
import { TriangleAlert, Wifi } from 'lucide-react'
import { useAuiState } from '@assistant-ui/react'
import { useAISDKChat } from '@assistant-ui/ai-sdk'
import { classifyChatError, transitionRecovery, type RecoveryState } from '@shared/chat-errors'

export const useRecovery = create<{ records: Record<string, RecoveryState>; put(id: string, state: RecoveryState): void }>((set) => ({
  records: {},
  put: (id, state) => set((prev) => ({ records: Object.fromEntries([...Object.entries(prev.records).filter(([key]) => key !== id), [id, transitionRecovery(prev.records[id], state)]].slice(-100)) })),
}))

export function recoveryFetch(agentUrl: string, token: string): typeof fetch {
  return createRecoveryFetch(agentUrl, token, { begin: (id, state) => useRecovery.getState().put(id, state), put: (id, state) => {
    const current = useRecovery.getState().records[id]
    // A late callback from an older retry must not update the replacement run.
    if (current?.requestId && current.requestId !== state.requestId) return
    useRecovery.getState().put(id, state)
  } })
}

function ReconnectionStatus({ state }: { state: RecoveryState }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [state.retryAt])
  const seconds = Math.max(0, Math.ceil(((state.retryAt ?? now) - now) / 1000))
  const label = `${seconds > 0 ? `Reconnecting in ${seconds}s` : 'Reconnecting…'} · Attempt ${state.attempt}`
  return <div role="status" data-slot="chat-recovery-notice" title={state.failure?.message} className="flex min-w-0 items-center gap-2 py-2 text-xs text-muted-foreground">
    <Wifi aria-hidden="true" className="size-3.5 shrink-0 animate-pulse motion-reduce:animate-none" />
    <span className="truncate">{label}</span>
  </div>
}

function RetryFailedTurn({ latest = true }: { latest?: boolean }) {
  const chat = useAISDKChat()
  const busy = useAuiState((s) => s.thread.isRunning || s.composer.submission !== undefined)
  const retrying = useRef(false)
  const [error, setError] = useState<string>()
  const retry = async () => {
    if (!chat || busy || !latest || retrying.current) return
    retrying.current = true
    setError(undefined)
    try {
      const last = chat.messages.at(-1)
      chat.clearError()
      // Submit without a new message: retain the failed assistant and its tool
      // results. Regenerate/reload would discard it and create another branch.
      await chat.sendMessage(undefined, { body: { retryMessageId: last?.role === 'assistant' ? last.id : undefined } })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not retry this response.')
    } finally { retrying.current = false }
  }
  return <>
    <button type="button" disabled={busy || !chat || !latest} className="mt-3 rounded-md border px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-40" onClick={() => { void retry() }}>Retry</button>
    {error && <p role="alert" className="mt-2 text-xs">{error}</p>}
  </>
}

export function RecoveryNotice({ placement }: { placement: 'message' | 'pending' }) {
  const userId = useAuiState((s) => s.thread.messages.findLast((message) => message.role === 'user')?.id)
  const correctPlace = useAuiState((s) => placement === 'pending' ? s.thread.messages.at(-1)?.role !== 'assistant' : s.message.id === s.thread.messages.at(-1)?.id)
  const state = useRecovery((s) => userId ? s.records[userId] : undefined)
  const messageHasError = useAuiState((s) => placement === 'message' && s.message.status?.type === 'incomplete' && Boolean(s.message.status.error))
  const hasCompactionPart = useAuiState((s) => placement === 'message' && s.message.content.some((part) => part.type === 'data' && part.name === 'context-compaction' && (part.data as { state?: string })?.state === 'running'))
  if (!correctPlace || !state) return null
  if (state.phase === 'failed' && !messageHasError) {
    const failure = state.failure ?? classifyChatError(undefined)
    return <div role="alert" data-slot="chat-run-failure" className="my-3 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
      <p className="flex items-center gap-2 font-medium"><TriangleAlert className="size-4 shrink-0" />{failure.title}</p>
      <p className="mt-2 text-xs">{failure.action}</p>
      {state.partial && <p className="mt-1 text-xs">Completed file edits are retained. Tool actions were not replayed.</p>}
      <RetryFailedTurn />
      <details className="mt-2 text-xs"><summary>Error details</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words">{failure.message}</pre><p className="mt-2">Request: {state.requestId} · Attempts: {state.attempt + 1}</p></details>
    </div>
  }
  if (state.phase === 'cancelled') return <p role="status" className="py-2 text-xs text-muted-foreground">Run cancelled. Completed actions are retained.</p>
  if (state.phase === 'compacting' && !hasCompactionPart) return <CompactionNotice pending />
  if (state.phase !== 'retrying' || !state.failure || !state.attempt) return null
  return <ReconnectionStatus state={state} />
}

export function AssistantWorkingIndicator() {
  const userId = useAuiState((s) => s.thread.messages.findLast((message) => message.role === 'user')?.id)
  const state = useRecovery((s) => userId ? s.records[userId] : undefined)
  const hasReasoning = useAuiState((s) => s.message.content.some((part) => part.type === 'reasoning'))
  const compacting = useAuiState((s) => s.message.content.some((part) => part.type === 'data' && part.name === 'context-compaction' && (part.data as { state?: string })?.state === 'running'))
  if (state && (['complete', 'failed', 'cancelled'].includes(state.phase) || state.phase === 'retrying' && Boolean(state.failure))) return null
  if (hasReasoning || compacting) return null
  if (state?.phase === 'compacting') return null
  return <span data-slot="provider-waiting" role="status" className="py-1.5 font-sans text-[13px] font-normal leading-6 tracking-normal text-muted-foreground">{state?.phase === 'connecting' ? 'Connecting…' : 'Waiting for response…'}</span>
}

export function ConversationError() {
  const latest = useAuiState((s) => s.message.id === s.thread.messages.at(-1)?.id)
  const userId = useAuiState((s) => {
    const index = s.thread.messages.findIndex((message) => message.id === s.message.id)
    return s.thread.messages.slice(0, index).findLast((message) => message.role === 'user')?.id
  })
  const recovery = useRecovery((s) => userId ? s.records[userId] : undefined)
  const error = useAuiState((s) => s.message.status?.type === 'incomplete' ? s.message.status.error : undefined)
  const failure = recovery?.failure ?? classifyChatError(error)
  return <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><TriangleAlert className="size-4 shrink-0" /><p className="font-medium">{failure.title}{failure.status ? ` · HTTP ${failure.status}` : ''}</p></div>
    {recovery && recovery.maxRetries > 0 && recovery.attempt === recovery.maxRetries && recovery.phase === 'failed' && <p className="mt-2 text-xs">All {recovery.maxRetries} retries failed.</p>}
    <p className="mt-2 text-xs">{failure.action}</p>{recovery?.partial && <p className="mt-1 text-xs">Completed progress is retained. Retry continues this response from where it stopped.</p>}
    <details className="mt-2 text-xs"><summary className="cursor-pointer">Error details</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono">{failure.message}</pre>{recovery?.requestId && <p className="mt-2">Request: {recovery.requestId} · Attempts: {recovery.attempt + 1}</p>}</details>
    <RetryFailedTurn latest={latest} />
  </div>
}
