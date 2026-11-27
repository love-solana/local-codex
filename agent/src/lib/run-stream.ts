import type { UIMessageChunk } from 'ai'
import { chatErrorText, classifyChatError, type RecoveryState } from '../../../src/shared/chat-errors'

/** Cancelling our response must abort the upstream fetch, not just its reader. */
export function cancelOnDisconnect(source: ReadableStream<Uint8Array>, signal: AbortSignal, onCancel: () => void, onDispose: () => void = () => {}): ReadableStream<Uint8Array> {
  const reader = source.getReader()
  let closed = false
  let abort: () => void
  const dispose = () => { signal.removeEventListener('abort', abort); onDispose() }
  return new ReadableStream({
    start(controller) {
      abort = () => {
        if (closed) return
        closed = true; dispose(); onCancel()
        void reader.cancel(signal.reason).catch(() => {})
        controller.error(signal.reason)
      }
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
    },
    async pull(controller) {
      try {
        const next = await reader.read()
        if (closed) return
        if (next.done) { closed = true; dispose(); controller.close() }
        else controller.enqueue(next.value)
      } catch (error) { if (!closed) { closed = true; dispose(); controller.error(error) } }
    },
    cancel(reason) {
      if (closed) return
      closed = true; dispose(); onCancel()
      void reader.cancel(reason).catch(() => {})
    }
  })
}

/** The workflow stream's EOF is not proof that the workflow succeeded. */
export function guardWorkflowStream(source: ReadableStream<UIMessageChunk>, completion: Promise<unknown>, onState: (state: RecoveryState) => void, tailTimeoutMs = 10_000): ReadableStream<UIMessageChunk> {
  const reader = source.getReader()
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let finish: UIMessageChunk | undefined
  let partial = false
  const outcome = completion.then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }))
  return new ReadableStream({
    start(controller) {
      const fail = (error: unknown) => {
        if (closed) return
        closed = true; clearTimeout(timer)
        onState({ phase: 'failed', attempt: 0, maxRetries: 0, failure: classifyChatError(error), partial })
        controller.enqueue({ type: 'error', errorText: chatErrorText(error) })
        controller.close()
        void reader.cancel().catch(() => {})
      }
      void outcome.then((result) => {
        if (closed) return
        if (!result.ok) fail(result.error)
        else timer = setTimeout(() => fail(new Error('Workflow completed but its output stream ended without a finish event.')), tailTimeoutMs)
      })
      void (async () => {
        try {
          for (;;) {
            const next = await reader.read()
            if (closed) return
            if (next.done) {
              const result = await outcome
              if (closed) return
              if (!result.ok) { fail(result.error); return }
              if (!finish) { fail(new Error('Workflow stream ended without a finish event.')); return }
              closed = true; clearTimeout(timer)
              onState({ phase: 'complete', attempt: 0, maxRetries: 0 })
              controller.enqueue(finish); controller.close(); return
            }
            if (next.value.type === 'finish') finish = next.value
            else {
              if (next.value.type === 'text-delta' || next.value.type === 'reasoning-delta' || next.value.type.startsWith('tool-')) partial = true
              controller.enqueue(next.value)
            }
          }
        } catch (error) { fail(error) }
      })()
    },
    cancel(reason) { closed = true; clearTimeout(timer); void reader.cancel(reason).catch(() => {}) },
  })
}

/** SSE comments keep long tools distinguishable from a broken local connection. */
export function heartbeatStream(source: ReadableStream<Uint8Array>, intervalMs = 5000): ReadableStream<Uint8Array> {
  const reader = source.getReader()
  let closed = false
  let timer: ReturnType<typeof setInterval>
  return new ReadableStream({
    start(controller) {
      timer = setInterval(() => { if (!closed) controller.enqueue(new TextEncoder().encode(': agent-alive\n\n')) }, intervalMs)
      void (async () => {
        try {
          while (!closed) {
            const next = await reader.read()
            if (closed) return
            if (next.done) { closed = true; clearInterval(timer); controller.close(); return }
            controller.enqueue(next.value)
          }
        } catch (error) { if (!closed) { closed = true; clearInterval(timer); controller.error(error) } }
      })()
    },
    cancel(reason) { closed = true; clearInterval(timer); void reader.cancel(reason).catch(() => {}) },
  })
}
