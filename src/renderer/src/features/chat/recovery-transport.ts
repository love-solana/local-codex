import { abortable, recoveryDelay, recoveryWait, classifyChatError, finishFailure, type ChatFailure, type RecoveryState } from '@shared/chat-errors'

interface RecoveryOptions {
  fetch?: typeof fetch
  put(messageId: string, state: RecoveryState): void
  begin?(messageId: string, state: RecoveryState): void
  headerTimeoutMs?: number
  idleTimeoutMs?: number
  runTimeoutMs?: number
  pollMs?: number
  finishTimeoutMs?: number
  retryDelays?: number[]
}

/** Reconnect to the same request and byte offset; never rerun completed tools. */
export function createRecoveryFetch(agentUrl: string, token: string, options: RecoveryOptions): typeof fetch {
  const request = options.fetch ?? fetch
  return async (input, init) => {
    if (init?.method?.toUpperCase() !== 'POST' || !String(input).endsWith('/api/chat') || typeof init.body !== 'string') return request(input, init)
    const body = JSON.parse(init.body)
    const messageId = body.messages?.findLast((message: { role: string }) => message.role === 'user')?.id ?? body.id
    const requestId = body.requestId
    if (!messageId || !requestId) throw new Error('Chat request is missing its message or request identifier.')
    const maxRetries = -1
    const lifetime = new AbortController()
    const signal = init.signal ? AbortSignal.any([init.signal, lifetime.signal]) : lifetime.signal
    let state: RecoveryState = { phase: 'connecting', attempt: 0, maxRetries, requestId }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let finishTimer: ReturnType<typeof setTimeout> | undefined
    let terminalFailure: ChatFailure | undefined
    let partial = false
    let submitted = false
    let reconnecting = false
    let stopSent = false
    const stopRequest = () => {
      if (stopSent) return
      stopSent = true
      // If the local connection is down, deliver Stop as soon as it returns.
      void (async () => {
        for (let count = 0; ; count++) {
          try {
            const response = await request(`${agentUrl}/api/chat/requests/${encodeURIComponent(requestId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })
            if (response.ok || !classifyChatError({ status: response.status }).retryable) return
          } catch { /* Preserve the cancellation intent while disconnected. */ }
          await recoveryWait(options.retryDelays?.[count] ?? recoveryDelay(count))
        }
      })()
    }
    const put = (next: RecoveryState) => {
      if (stopped || ['complete', 'failed', 'cancelled'].includes(state.phase)) return
      state = { ...next, requestId }
      options.put(messageId, state)
    }
    const finish = () => { stopped = true; clearTimeout(timer); clearTimeout(finishTimer); clearTimeout(deadline); signal.removeEventListener('abort', aborted) }
    const fail = (error: unknown) => {
      terminalFailure ??= classifyChatError(error)
      put({ phase: 'failed', attempt: state.attempt, maxRetries, failure: terminalFailure, partial })
      if (submitted) stopRequest()
      lifetime.abort(new Error(JSON.stringify(terminalFailure)))
    }
    const aborted = () => {
      if (init.signal?.aborted) { put({ phase: 'cancelled', attempt: state.attempt, maxRetries, partial }); if (submitted) stopRequest() }
    }
    const deadline = options.runTimeoutMs === undefined ? undefined : setTimeout(() => fail(new DOMException('The agent run exceeded its configured duration.', 'TimeoutError')), options.runTimeoutMs)
    signal.addEventListener('abort', aborted, { once: true })
    const finalFailure = async (error: unknown) => {
      // A broken HTTP stream can hide the original provider/workflow exception.
      // Fetch its saved cause once, bounded, without replaying the request.
      if (submitted && !terminalFailure && !signal.aborted) {
        try {
          const statusSignal = AbortSignal.any([signal, AbortSignal.timeout(4000)])
          const response = await abortable(request(`${agentUrl}/api/chat/recovery/${encodeURIComponent(requestId)}`, { headers: { Authorization: `Bearer ${token}` }, signal: statusSignal }), statusSignal)
          const saved: RecoveryState | null = response.ok ? await abortable(response.json(), statusSignal) : null
          if (saved?.phase === 'failed' && saved.failure) {
            state = { ...state, attempt: saved.attempt }
            partial ||= Boolean(saved.partial)
            error = saved.failure
          }
        } catch { /* Retain the stream/timeout error when status is unavailable. */ }
      }
      fail(error)
    }
    const poll = async () => {
      try {
        const response = await abortable(request(`${agentUrl}/api/chat/recovery/${encodeURIComponent(requestId)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) }), AbortSignal.any([signal, AbortSignal.timeout(4000)]))
        if (response.ok) {
          const saved: RecoveryState | null = await response.json()
          if (!stopped && !signal.aborted && saved) {
            if (saved.phase === 'failed') {
              state = { ...state, attempt: saved.attempt }
              partial ||= Boolean(saved.partial)
              fail(saved.failure ?? new Error('The agent run failed without error details.'))
            }
            else if (saved.phase === 'cancelled') fail(new Error('The agent run was cancelled before a final response.'))
            // Only the actual response stream may confirm completion.
            else if (saved.phase !== 'complete' && !reconnecting) put(saved)
          }
        }
      } catch { /* A healthy output stream can outlive an unavailable status endpoint. */ }
      if (!stopped && !signal.aborted) timer = setTimeout(poll, options.pollMs ?? 1000)
    }
    try {
      options.begin?.(messageId, state)
      options.put(messageId, state)
      for (let count = 0; ; count++) {
        put({ phase: count ? 'retrying' : 'connecting', attempt: count, maxRetries })
        try {
          const healthSignal = AbortSignal.any([signal, AbortSignal.timeout(options.headerTimeoutMs ?? 5000)])
          const healthy = await abortable(request(`${agentUrl}/health`, { signal: healthSignal }), healthSignal)
          if (!healthy.ok) throw Object.assign(new Error(`Agent service returned HTTP ${healthy.status}`), { status: healthy.status })
          break
        } catch (error) {
          if (signal.aborted) throw signal.reason
          const failure = classifyChatError(error)
          if (!failure.retryable) throw error
          const wait = options.retryDelays?.[count] ?? recoveryDelay(count)
          put({ phase: 'retrying', attempt: count + 1, maxRetries, failure, retryAt: Date.now() + wait })
          await recoveryWait(wait, signal)
        }
      }
      void poll()
      let connectionAttempt = 0
      const waitToReconnect = async (error: unknown) => {
        if (signal.aborted) throw signal.reason
        const failure = classifyChatError(error)
        if (!failure.retryable) throw error
        reconnecting = true
        const wait = options.retryDelays?.[connectionAttempt] ?? recoveryDelay(connectionAttempt)
        put({ phase: 'retrying', attempt: ++connectionAttempt, maxRetries, failure, retryAt: Date.now() + wait })
        await recoveryWait(wait, signal)
      }
      const openResponse = async (resume: boolean, offset = 0): Promise<Response> => {
        for (;;) {
          const headersDeadline = new AbortController()
          const headerTimer = setTimeout(() => headersDeadline.abort(new DOMException('Agent did not send response headers within the timeout.', 'TimeoutError')), options.headerTimeoutMs ?? 30_000)
          try {
            const headerSignal = AbortSignal.any([signal, headersDeadline.signal])
            const response = await abortable(resume
              ? request(`${agentUrl}/api/chat/requests/${encodeURIComponent(requestId)}/stream?offset=${offset}`, { headers: { Authorization: `Bearer ${token}` }, signal: headerSignal })
              : request(input, { ...init, signal: headerSignal }), headerSignal)
            if (resume && response.status === 404) {
              // After receiving any bytes, a missing session means the service restarted.
              // Do not submit that turn again and repeat its completed side effects.
              if (offset > 0) throw new Error('The local agent restarted and its saved request is unavailable. Continue from the completed work.')
              resume = false; continue
            }
            if (resume && !response.ok) throw Object.assign(new Error(`Connection returned HTTP ${response.status}`), { status: response.status })
            reconnecting = false
            return response
          } catch (error) { await waitToReconnect(error); resume = true }
          finally { clearTimeout(headerTimer) }
        }
      }
      submitted = true
      const response = await openResponse(false)
      if (!response.ok) {
        const text = await abortable(response.text(), AbortSignal.any([signal, AbortSignal.timeout(options.headerTimeoutMs ?? 30_000)]))
        let message = text
        try { const data = JSON.parse(text); message = data.error?.message ?? data.error ?? data.message ?? text } catch {}
        throw Object.assign(new Error(typeof message === 'string' ? message : JSON.stringify(message)), { status: response.status })
      }
      if (!response.body) throw new Error('Agent returned an empty response without a finish event.')
      let reader = response.body.getReader()
      let received = 0
      const resumable = response.headers.get('x-chat-resumable') === 'true'
      const decoder = new TextDecoder()
      let pending = ''
      let finished = false
      let output = false
      let approval = false
      const inspect = (line: string) => {
        if (!line.startsWith('data:')) return
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') return
        let chunk: { type: string; errorText?: string; finishReason?: string; delta?: string }
        try { chunk = JSON.parse(data) } catch { throw new Error('Agent returned an invalid stream event.') }
        if (chunk.type === 'error') throw new Error(chunk.errorText || 'The agent stream reported an error without details.')
        if (chunk.type === 'abort') throw new Error('The agent run was cancelled before a final response.')
        if (chunk.type === 'finish') {
          const error = finishFailure(chunk.finishReason)
          if (error) throw error
          if (chunk.finishReason === 'tool-calls' && !approval) throw new Error('Agent step limit reached before a final response.')
          finished = true
          finishTimer ??= setTimeout(() => fail(new DOMException('Agent sent its finish event but did not close the response within the timeout.', 'TimeoutError')), options.finishTimeoutMs ?? 10_000)
        }
        if (chunk.type === 'tool-approval-request') { approval = true; output = true; put({ phase: 'waiting-approval', attempt: state.attempt, maxRetries }) }
        else if (['text-delta', 'reasoning-delta', 'tool-input-start', 'tool-input-available', 'tool-output-available', 'tool-output-error'].includes(chunk.type)) {
          partial = true
          if (chunk.type !== 'reasoning-delta' && (chunk.delta === undefined || chunk.delta.length > 0)) output = true
          put({ phase: 'streaming', attempt: state.attempt, maxRetries })
        }
      }
      return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            let next: ReadableStreamReadResult<Uint8Array>
            for (;;) {
              const idle = AbortSignal.any([signal, AbortSignal.timeout(options.idleTimeoutMs ?? 45_000)])
              try {
                next = await abortable(reader.read(), idle)
                if (resumable && next.done && !finished) throw new Error('Network connection closed before the response finished.')
                break
              } catch (error) {
                if (!resumable) throw error
                void reader.cancel().catch(() => {})
                await waitToReconnect(error)
                const resumed = await openResponse(true, received)
                if (!resumed.body) throw new Error('Agent returned an empty response without a finish event.')
                reader = resumed.body.getReader()
              }
            }
            if (next.done) {
              pending += decoder.decode()
              if (pending.trim()) inspect(pending)
              if (!finished) throw new Error('Agent connection ended without a finish event.')
              if (!output) throw new Error('The agent returned an empty response without a final answer or tool activity.')
              put({ phase: approval ? 'waiting-approval' : 'complete', attempt: state.attempt, maxRetries })
              finish(); controller.close(); return
            }
            pending += decoder.decode(next.value, { stream: true })
            if (pending.length > 4_000_000) throw new Error('Agent returned an invalid stream event larger than 4 MB.')
            const lines = pending.split('\n')
            pending = lines.pop()!
            for (const line of lines) inspect(line)
            received += next.value.length
            connectionAttempt = 0
            controller.enqueue(next.value)
          } catch (error) {
            if (init.signal?.aborted) aborted()
            else await finalFailure(error)
            finish(); void reader.cancel().catch(() => {})
            controller.error(init.signal?.aborted ? signal.reason : new Error(JSON.stringify(terminalFailure)))
          }
        },
        cancel(reason) { if (init.signal?.aborted) aborted(); else { put({ phase: 'cancelled', attempt: state.attempt, maxRetries }); stopRequest() } finish(); lifetime.abort(reason); void reader.cancel(reason).catch(() => {}) },
      }), { status: response.status, statusText: response.statusText, headers: response.headers })
    } catch (error) {
      if (init.signal?.aborted) aborted()
      else await finalFailure(error)
      finish()
      throw init.signal?.aborted ? signal.reason : new Error(JSON.stringify(terminalFailure))
    }
  }
}
