import { create } from 'zustand'
import { TriangleAlert, Wifi } from 'lucide-react'
import { useAui, useAuiState } from '@assistant-ui/react'
import { classifyChatError, type RecoveryState } from '@shared/chat-errors'

export const useRecovery = create<{ records: Record<string, RecoveryState>; put(id: string, state: RecoveryState): void }>((set) => ({
  records: {},
  put: (id, state) => set((prev) => ({ records: Object.fromEntries([...Object.entries(prev.records).filter(([key]) => key !== id), [id, state]].slice(-100)) })),
}))

const wait = (ms: number, signal?: AbortSignal | null) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
  const abort = () => { clearTimeout(timer); reject(signal?.reason) }
  signal?.addEventListener('abort', abort, { once: true })
})

export function recoveryFetch(agentUrl: string, token: string): typeof fetch {
  return async (input, init) => {
    if (init?.method?.toUpperCase() !== 'POST' || !String(input).endsWith('/api/chat') || typeof init.body !== 'string') return fetch(input, init)
    const body = JSON.parse(init.body)
    const messageId = body.messages?.findLast((message: { role: string }) => message.role === 'user')?.id ?? body.id
    const requestId = body.requestId
    if (!messageId || !requestId) return fetch(input, init)
    const put = (state: RecoveryState) => useRecovery.getState().put(messageId, state)
    const maxRetries = body.metadata?.custom?.manualRetry === true ? 0 : 5
    const headers = { Authorization: `Bearer ${token}` }
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const response = await fetch(`${agentUrl}/api/chat/recovery/${encodeURIComponent(requestId)}`, { headers, signal: AbortSignal.timeout(4000) })
        if (response.ok) { const state: RecoveryState | null = await response.json(); if (state && !stopped) put(state) }
      } catch {}
      if (!stopped) timer = setTimeout(poll, 500)
    }
    const finish = () => { stopped = true; clearTimeout(timer); init.signal?.removeEventListener('abort', aborted) }
    const aborted = () => { put({ phase: 'cancelled', attempt: useRecovery.getState().records[messageId]?.attempt ?? 0, maxRetries }); finish() }
    init.signal?.addEventListener('abort', aborted, { once: true })
    try {
      // Reconnect the local service with harmless health checks before sending
      // the POST. An ambiguous failed POST is never automatically replayed.
      for (let count = 0; ; count++) {
        put({ phase: count ? 'retrying' : 'connecting', attempt: count, maxRetries })
        try {
          const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000)
          const healthy = await fetch(`${agentUrl}/health`, { signal })
          if (!healthy.ok) throw Object.assign(new Error(`Agent service returned HTTP ${healthy.status}`), { status: healthy.status })
          break
        } catch (error) {
          if (init.signal?.aborted) throw error
          if (count === maxRetries) { put({ phase: 'failed', attempt: count, maxRetries, failure: classifyChatError(error) }); throw error }
          put({ phase: 'retrying', attempt: count + 1, maxRetries, failure: classifyChatError(error) })
          await wait(Math.min(1000 * 2 ** count, 10000), init.signal)
        }
      }
      void poll()
      const response = await fetch(input, init)
      if (!response.ok) {
        const text = await response.text()
        let message = text
        try { const data = JSON.parse(text); message = data.error?.message ?? data.error ?? data.message ?? text } catch {}
        const failure = classifyChatError({ status: response.status, message })
        put({ phase: 'failed', attempt: 0, maxRetries, failure })
        throw new Error(JSON.stringify(failure))
      }
      if (!response.body) { finish(); return response }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let pending = ''
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await reader.read()
            if (next.done) {
              clearTimeout(timer)
              await poll()
              if (stopped) return
              const state = useRecovery.getState().records[messageId]
              if (state?.phase !== 'failed' && state?.phase !== 'cancelled') put({ phase: 'complete', attempt: state?.attempt ?? 0, maxRetries })
              finish(); controller.close()
            } else {
              if (stopped) return
              pending += decoder.decode(next.value, { stream: true })
              const lines = pending.split('\n')
              pending = lines.pop()!.slice(-16000)
              for (const line of lines) {
                if (!line.startsWith('data: ')) continue
                try {
                  const chunk = JSON.parse(line.slice(6))
                  if (chunk.type === 'error') {
                    const previous = useRecovery.getState().records[messageId]
                    put({ phase: 'failed', attempt: previous?.attempt ?? 0, maxRetries, failure: classifyChatError(chunk.errorText), partial: previous?.phase === 'streaming' })
                  }
                } catch {}
              }
              controller.enqueue(next.value)
            }
          } catch (error) {
            if (stopped) return
            clearTimeout(timer)
            await poll()
            if (stopped) return
            const saved = useRecovery.getState().records[messageId]
            const failure = saved?.failure ?? classifyChatError(error)
            if (!init.signal?.aborted && saved?.phase !== 'failed') put({ phase: 'failed', attempt: saved?.attempt ?? 0, maxRetries, failure, partial: true })
            finish(); controller.error(init.signal?.aborted ? error : new Error(JSON.stringify(failure)))
          }
        },
        async cancel(reason) { if (init.signal?.aborted) aborted(); else finish(); await reader.cancel(reason).catch(() => {}) },
      }), { status: response.status, statusText: response.statusText, headers: response.headers })
    } catch (error) {
      if (init.signal?.aborted) aborted()
      else if (useRecovery.getState().records[messageId]?.phase !== 'failed') put({ phase: 'failed', attempt: 0, maxRetries, failure: classifyChatError(error) })
      finish(); throw error
    }
  }
}

export function RecoveryNotice({ placement }: { placement: 'message' | 'pending' }) {
  const userId = useAuiState((s) => s.thread.messages.findLast((message) => message.role === 'user')?.id)
  const correctPlace = useAuiState((s) => placement === 'pending' ? s.thread.messages.at(-1)?.role !== 'assistant' : s.message.id === s.thread.messages.at(-1)?.id)
  const state = useRecovery((s) => userId ? s.records[userId] : undefined)
  if (!correctPlace || !state || !['retrying', 'connecting'].includes(state.phase) || !state.attempt) return null
  return <div role="status" data-slot="chat-recovery-notice" className="flex items-center gap-2 py-3 text-xs text-muted-foreground"><Wifi className="size-3.5 shrink-0 animate-pulse" /><span>Reconnecting {state.attempt}/{state.maxRetries}</span></div>
}

export function AssistantWorkingIndicator() {
  const userId = useAuiState((s) => s.thread.messages.findLast((message) => message.role === 'user')?.id)
  const state = useRecovery((s) => userId ? s.records[userId] : undefined)
  if (state && state.attempt > 0 && ['connecting', 'retrying'].includes(state.phase)) return null
  return <span data-slot="aui_assistant-message-indicator" className="animate-pulse font-sans" aria-label="Assistant is working">●</span>
}

export function ConversationError() {
  const aui = useAui()
  const busy = useAuiState((s) => s.thread.isRunning || s.composer.submission !== undefined)
  const userId = useAuiState((s) => {
    const index = s.thread.messages.findIndex((message) => message.id === s.message.id)
    return s.thread.messages.slice(0, index).findLast((message) => message.role === 'user')?.id
  })
  const recovery = useRecovery((s) => userId ? s.records[userId] : undefined)
  const error = useAuiState((s) => s.message.status?.type === 'incomplete' ? s.message.status.error : undefined)
  const failure = recovery?.failure ?? classifyChatError(error)
  return <div className="min-w-0 flex-1"><div className="flex items-center gap-2"><TriangleAlert className="size-4 shrink-0" /><p className="font-medium">{failure.title}{failure.status ? ` · HTTP ${failure.status}` : ''}</p></div>
    {recovery && recovery.maxRetries > 0 && recovery.attempt === recovery.maxRetries && recovery.phase === 'failed' && <p className="mt-2 text-xs">All {recovery.maxRetries} retries failed.</p>}
    <p className="mt-2 text-xs">{failure.action}</p>{recovery?.partial && <p className="mt-1 text-xs">The response was interrupted after progress. Completed actions will not be replayed automatically.</p>}
    <details className="mt-2 text-xs"><summary className="cursor-pointer">Error details</summary><pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono">{failure.message}</pre></details>
    <button type="button" disabled={busy} className="mt-3 rounded-md border px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-40" onClick={() => aui.message().reload({ runConfig: { custom: { manualRetry: true } } })}>Retry</button>
  </div>
}
