import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { abortable, finishFailure, classifyChatError, transitionRecovery, type RecoveryState } from '../../../src/shared/chat-errors'
import { modelRequestSignal } from './request-cancellation'

const KEY = Symbol.for('ebb.modelRecovery')
const globalStore = globalThis as typeof globalThis & { [KEY]?: Map<string, RecoveryState> }
const states = globalStore[KEY] ??= new Map()
export function recoveryState(id: string) { return states.get(id) }
export function updateRecovery(id: string | null | undefined, state: RecoveryState) {
  if (!id) return
  states.set(id, transitionRecovery(states.get(id), { ...state, requestId: id }))
  if (states.size > 200) states.delete(states.keys().next().value!)
}
const delay = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
  const abort = () => { clearTimeout(timer); reject(signal?.reason) }
  signal?.addEventListener('abort', abort, { once: true })
})

/** Retry only a model call, never the surrounding agent loop or its tools. */
export function recoveringModel(model: LanguageModelV4, requestId?: string | null, config: { timeoutMs?: number; delays?: number[]; maxRetries?: number } = {}): LanguageModelV4 {
  const requestSignal = requestId ? modelRequestSignal(requestId) : undefined
  const cancellable = (params: LanguageModelV4CallOptions): LanguageModelV4CallOptions => requestSignal
    ? { ...params, abortSignal: params.abortSignal ? AbortSignal.any([params.abortSignal, requestSignal]) : requestSignal }
    : params
  const maxRetries = Math.max(0, Math.min(config.maxRetries ?? 5, 5))
  const timeoutMs = config.timeoutMs ?? 60 * 60_000
  const set = (state: RecoveryState) => updateRecovery(requestId, state)
  const attempt = (params: LanguageModelV4CallOptions) => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const reset = () => { clearTimeout(timer); timer = setTimeout(() => controller.abort(new DOMException('No provider response received within the timeout.', 'TimeoutError')), timeoutMs) }
    reset()
    return { params: { ...params, abortSignal: params.abortSignal ? AbortSignal.any([params.abortSignal, controller.signal]) : controller.signal }, reset, dispose: () => clearTimeout(timer), cancel: () => controller.abort() }
  }
  const retry = async (error: unknown, count: number, signal?: AbortSignal, partial = false) => {
    if (signal?.aborted) { set({ phase: 'cancelled', attempt: count, maxRetries }); throw error }
    const failure = classifyChatError(error)
    if (!failure.retryable || count >= maxRetries || partial) {
      set({ phase: 'failed', attempt: count, maxRetries, failure, partial })
      throw new Error(JSON.stringify(failure))
    }
    const headers = (error as { responseHeaders?: Record<string, string> })?.responseHeaders
    const retryAfter = Number(headers?.['retry-after'])
    const wait = config.delays?.[count] ?? Math.max(Math.min(1000 * 2 ** count, 10_000), Number.isFinite(retryAfter) ? Math.min(retryAfter * 1000, 60_000) : 0)
    set({ phase: 'retrying', attempt: count + 1, maxRetries, failure, retryAt: Date.now() + wait })
    await delay(wait, signal)
  }
  return {
    specificationVersion: 'v4', provider: model.provider, modelId: model.modelId, supportedUrls: model.supportedUrls,
    async doGenerate(params) {
      params = cancellable(params)
      params.abortSignal?.throwIfAborted()
      for (let count = 0; ; count++) {
        const current = attempt(params)
        set({ phase: 'connecting', attempt: count, maxRetries })
        try { const result = await abortable(model.doGenerate(current.params), current.params.abortSignal); const failure = finishFailure(result.finishReason); if (failure) throw failure; set({ phase: 'working', attempt: count, maxRetries }); return result }
        catch (error) { const reason = current.params.abortSignal.aborted && !params.abortSignal?.aborted ? current.params.abortSignal.reason : error; await retry(reason, count, params.abortSignal) }
        finally { current.dispose() }
      }
    },
    async doStream(params) {
      params = cancellable(params)
      params.abortSignal?.throwIfAborted()
      let count = 0
      let current = attempt(params)
      const open = async () => {
        for (;;) {
          set({ phase: 'connecting', attempt: count, maxRetries })
          try { const result = await abortable(model.doStream(current.params), current.params.abortSignal); set({ phase: 'waiting', attempt: count, maxRetries }); return result }
          catch (error) { const reason = current.params.abortSignal.aborted && !params.abortSignal?.aborted ? current.params.abortSignal.reason : error; current.dispose(); await retry(reason, count++, params.abortSignal); current = attempt(params) }
        }
      }
      const first = await open()
      let reader = first.stream.getReader()
      let meaningful = false
      let finished = false
      let buffered: LanguageModelV4StreamPart[] = []
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async pull(controller) {
          for (;;) {
            try {
              const { done, value } = await abortable(reader.read(), current.params.abortSignal)
              if (done) {
                if (!finished) throw new Error('Provider connection ended before a finish event.')
                current.dispose(); set({ phase: 'working', attempt: count, maxRetries }); controller.close(); return
              }
              current.reset()
              if (value.type === 'error') throw value.error
              if (value.type === 'finish') { const failure = finishFailure(value.finishReason); if (failure) throw failure; finished = true }
              const meta = value.type === 'stream-start' || value.type === 'response-metadata'
              if (meta && !meaningful) { buffered.push(value); continue }
              meaningful = true
              set({ phase: 'streaming', attempt: count, maxRetries })
              for (const part of buffered) controller.enqueue(part)
              buffered = []
              controller.enqueue(value)
              return
            } catch (error) {
              const reason = current.params.abortSignal.aborted && !params.abortSignal?.aborted ? current.params.abortSignal.reason : error
              current.cancel(); current.dispose(); void reader.cancel().catch(() => {})
              await retry(reason, count++, params.abortSignal, meaningful)
              current = attempt(params); buffered = []; finished = false
              reader = (await open()).stream.getReader()
            }
          }
        },
        async cancel() { current.cancel(); current.dispose(); void reader.cancel().catch(() => {}); set({ phase: 'cancelled', attempt: count, maxRetries }) },
      })
      return { ...first, stream }
    },
  }
}
