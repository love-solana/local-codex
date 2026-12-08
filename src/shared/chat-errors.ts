export interface ChatFailure {
  category: 'authentication' | 'permission' | 'quota' | 'rate-limit' | 'timeout' | 'network' | 'provider' | 'request' | 'context' | 'history' | 'protocol' | 'limit' | 'unknown'
  title: string
  message: string
  action: string
  retryable: boolean
  status?: number
}
export interface RecoveryState {
  phase: 'connecting' | 'waiting' | 'compacting' | 'retrying' | 'streaming' | 'working' | 'waiting-approval' | 'complete' | 'failed' | 'cancelled'
  attempt: number
  /** -1 means keep retrying until stopped. */
  maxRetries: number
  retryAt?: number
  failure?: ChatFailure
  partial?: boolean
  requestId?: string
}

export const RECOVERY_TRANSITIONS: Record<RecoveryState['phase'], readonly RecoveryState['phase'][]> = {
  waiting: ['waiting', 'connecting', 'compacting', 'retrying', 'streaming', 'working', 'complete', 'failed', 'cancelled'],
  compacting: ['compacting', 'waiting', 'connecting', 'retrying', 'streaming', 'working', 'complete', 'failed', 'cancelled'],
  connecting: ['waiting', 'compacting', 'connecting', 'retrying', 'streaming', 'working', 'waiting-approval', 'complete', 'failed', 'cancelled'],
  retrying: ['waiting', 'compacting', 'connecting', 'retrying', 'streaming', 'working', 'waiting-approval', 'failed', 'cancelled'],
  streaming: ['waiting', 'compacting', 'streaming', 'working', 'connecting', 'retrying', 'waiting-approval', 'complete', 'failed', 'cancelled'],
  working: ['waiting', 'compacting', 'working', 'connecting', 'retrying', 'streaming', 'waiting-approval', 'complete', 'failed', 'cancelled'],
  'waiting-approval': ['compacting', 'waiting', 'waiting-approval', 'working', 'connecting', 'complete', 'failed', 'cancelled'],
  complete: [], failed: [], cancelled: [],
}

export function transitionRecovery(previous: RecoveryState | undefined, next: RecoveryState): RecoveryState {
  if (!previous || previous.requestId !== next.requestId) return next
  return RECOVERY_TRANSITIONS[previous.phase].includes(next.phase) ? next : previous
}

/** Enforce a deadline even when a provider/stream ignores its AbortSignal. */
export function abortable<T>(operation: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(operation).then((value) => { signal.removeEventListener('abort', abort); resolve(value) }, (error) => { signal.removeEventListener('abort', abort); reject(error) })
  })
}

export function finishFailure(reason: unknown): Error | undefined {
  const value = typeof reason === 'object' && reason !== null ? (reason as { unified?: string }).unified : reason
  if (value === 'length') return new Error('Model output token limit reached before the response could finish.')
  if (value === 'content-filter') return new Error('The provider content filter stopped this response.')
  if (value === 'unknown' || value === 'interrupted') return new Error('Provider connection ended before a finish event.')
  if (['error', 'other'].includes(String(value))) return new Error(`Provider ended the response with finish reason: ${value}.`)
  return undefined
}

function clean(text: string) {
  return text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]').replace(/\bsk-[\w-]+/g, '[redacted]').replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1[redacted]').slice(0, 12000)
}
export function classifyChatError(error: unknown): ChatFailure {
  const item = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  if (typeof item.category === 'string' && typeof item.message === 'string' && typeof item.title === 'string' && typeof item.action === 'string') return { ...item, title: clean(item.title), message: clean(item.message), action: clean(item.action) } as unknown as ChatFailure
  if (typeof item.message === 'string' && item.message.startsWith('{')) {
    try { const nested = JSON.parse(item.message); if (nested.category && nested.message) return classifyChatError(nested) } catch {}
  }
  if (typeof error === 'string') {
    try { const parsed = JSON.parse(error); if (parsed.category && parsed.message) return classifyChatError(parsed); if (parsed.error) return classifyChatError(parsed.error) } catch {}
  }
  if (item.lastError) return classifyChatError(item.lastError)
  if (item.cause && /workflow|run failed/i.test(String(item.name) + ' ' + String(item.message))) return classifyChatError(item.cause)
  const status = typeof item.statusCode === 'number' ? item.statusCode : typeof item.status === 'number' ? item.status : undefined
  let message = typeof error === 'string' ? error : typeof item.message === 'string' ? item.message : 'The model request failed without additional details.'
  if (typeof item.responseBody === 'string') {
    try { const body = JSON.parse(item.responseBody); const detail = body.error?.message ?? body.error ?? body.message; if (typeof detail === 'string' && !message.includes(detail)) message += `\n${detail}` } catch {}
  }
  message = clean(message)
  const lower = message.toLowerCase()
  const result = (category: ChatFailure['category'], title: string, retryable: boolean, action: string): ChatFailure => ({ category, title, message, retryable, action, ...(status ? { status } : {}) })
  if (/tool.{0,30}(result|response).{0,30}(missing|not found)|missing.{0,30}tool|invalid.{0,20}(conversation|message|history)|tool call.{0,40}(without|not have|must)|function (call|response).{0,100}(match|number|missing|equal)/.test(lower) || /MissingToolResults|InvalidPrompt/.test(String(item.name))) return result('history', 'This conversation cannot be continued', false, 'The interrupted turn has incomplete tool history. Start a new chat with a summary of the completed work; project files are retained.')
  if (/output token limit|step limit/.test(lower)) return result('limit', 'The agent reached a run limit', false, 'Completed changes are retained. Ask the agent to continue from the current files, or adjust the model output limit.')
  if (/content filter/.test(lower)) return result('permission', 'The provider stopped this response', false, 'Review the request or choose another model. The response did not complete.')
  if (/provider connection ended before a finish/.test(lower)) return result('network', 'Connection interrupted', true, 'The interrupted model step will retry automatically. Completed actions are retained.')
  if (/without a finish|before a finish|empty response|invalid stream|finish reason:/.test(lower)) return result('protocol', 'The response did not complete', false, 'The provider or agent ended without a valid final response. Review completed actions before retrying; they will not be replayed automatically.')
  if (/missing or invalid token/.test(lower)) return result('authentication', 'Agent session authorization expired', false, 'Restart the app to reconnect to the local agent, then continue the conversation.')
  if (status === 401 || /invalid.{0,8}(api.?key|credential)|unauthorized/.test(lower)) return result('authentication', 'Provider authentication failed', false, 'Check the provider API key in Settings, then retry.')
  if (status === 403) return result('permission', 'Provider access denied', false, 'Check the account’s access to this model or choose another model.')
  if (status === 402 || /insufficient_quota|billing|quota.{0,20}(exceeded|exhausted)/.test(lower)) return result('quota', 'Provider quota exhausted', false, 'Check billing or quota, or choose another provider.')
  if (/context.{0,20}(length|window|limit)|too many tokens|prompt.{0,20}too (long|large)|input token count.{0,60}exceeds/.test(lower)) return result('context', 'Conversation exceeds the model limit', false, 'Choose a model with a larger context window or start a new chat with a summary.')
  if (status === 429) return result('rate-limit', 'Provider rate limit reached', true, 'Wait for the provider limit to reset or choose another model.')
  if (status === 408 || status === 504 || item.name === 'TimeoutError' || /timed? ?out|timeout/.test(lower)) return result('timeout', 'The model stopped responding', true, 'Retry when the provider is responsive. Completed file edits are retained.')
  if (status && status >= 500) return result('provider', 'Provider service unavailable', true, 'Retry later or choose another provider.')
  if (status === 409 || status === 425) return result('provider', 'Provider temporarily busy', true, 'Wait briefly and retry.')
  if (status && status >= 400) return result('request', status === 404 ? 'Model or endpoint not found' : 'Provider rejected the request', false, 'Check the model, endpoint and request settings before retrying.')
  if (/fetch|network|econn|enotfound|socket|connection|offline|terminated|other side closed|failed to fetch|load failed/.test(lower)) return result('network', 'Connection interrupted', true, 'Check the connection and that the local agent is running.')
  return result('unknown', 'The request could not finish', false, 'Review the details, then retry or continue from the completed work.')
}
export const chatErrorText = (error: unknown) => JSON.stringify(classifyChatError(error))

/** Fast initial retries, then progressively longer waits, capped at five minutes. */
export function recoveryDelay(attempt: number, retryAfter?: string): number {
  const schedule = [1000, 2000, 4000, 8000, 16000, 30000, 60000, 120000, 240000]
  const backoff = schedule[Math.min(Math.max(0, attempt), schedule.length - 1)]!
  const seconds = Number(retryAfter)
  const serverWait = retryAfter == null ? 0 : Number.isFinite(seconds)
    ? Math.max(0, seconds * 1000) : Math.max(0, Date.parse(retryAfter) - Date.now())
  return Math.max(attempt >= schedule.length ? 300000 : backoff, Number.isFinite(serverWait) ? serverWait : 0)
}

export function recoveryWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal?.reason) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
