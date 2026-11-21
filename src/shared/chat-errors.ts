export interface ChatFailure {
  category: 'authentication' | 'permission' | 'quota' | 'rate-limit' | 'timeout' | 'network' | 'provider' | 'request' | 'context' | 'unknown'
  title: string
  message: string
  action: string
  retryable: boolean
  status?: number
}
export interface RecoveryState {
  phase: 'connecting' | 'retrying' | 'streaming' | 'complete' | 'failed' | 'cancelled'
  attempt: number
  maxRetries: number
  retryAt?: number
  failure?: ChatFailure
  partial?: boolean
}

function clean(text: string) {
  return text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]').replace(/\bsk-[\w-]+/g, '[redacted]').replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, '$1[redacted]').slice(0, 12000)
}
export function classifyChatError(error: unknown): ChatFailure {
  const item = error && typeof error === 'object' ? error as Record<string, unknown> : {}
  if (typeof item.message === 'string' && item.message.startsWith('{')) {
    try { const nested = JSON.parse(item.message); if (nested.category && nested.message) return { ...nested, message: clean(nested.message) } as ChatFailure } catch {}
  }
  if (typeof error === 'string') {
    try { const parsed = JSON.parse(error); if (parsed.category && parsed.message) return { ...parsed, message: clean(parsed.message) } as ChatFailure; if (parsed.error) return classifyChatError(parsed.error) } catch {}
  }
  if (item.lastError) return classifyChatError(item.lastError)
  const status = typeof item.statusCode === 'number' ? item.statusCode : typeof item.status === 'number' ? item.status : undefined
  let message = typeof error === 'string' ? error : typeof item.message === 'string' ? item.message : 'The model request failed without additional details.'
  if (typeof item.responseBody === 'string') {
    try { const body = JSON.parse(item.responseBody); const detail = body.error?.message ?? body.error ?? body.message; if (typeof detail === 'string' && !message.includes(detail)) message += `\n${detail}` } catch {}
  }
  message = clean(message)
  const lower = message.toLowerCase()
  const result = (category: ChatFailure['category'], title: string, retryable: boolean, action: string): ChatFailure => ({ category, title, message, retryable, action, ...(status ? { status } : {}) })
  if (/missing or invalid token/.test(lower)) return result('authentication', 'Agent session authorization expired', false, 'Restart the app to reconnect to the local agent, then continue the conversation.')
  if (status === 401 || /invalid.{0,8}(api.?key|credential)|unauthorized/.test(lower)) return result('authentication', 'Provider authentication failed', false, 'Check the provider API key in Settings, then retry.')
  if (status === 403) return result('permission', 'Provider access denied', false, 'Check the account’s access to this model or choose another model.')
  if (status === 402 || /insufficient_quota|billing|quota.{0,20}(exceeded|exhausted)/.test(lower)) return result('quota', 'Provider quota exhausted', false, 'Check billing or quota, or choose another provider.')
  if (/context.{0,20}(length|window|limit)|too many tokens|prompt.{0,20}too (long|large)/.test(lower)) return result('context', 'Conversation exceeds the model limit', false, 'Choose a model with a larger context window or start a new chat with a summary.')
  if (status === 429) return result('rate-limit', 'Provider rate limit reached', true, 'Wait for the provider limit to reset or choose another model.')
  if (status === 408 || status === 504 || item.name === 'TimeoutError' || /timed? ?out|timeout/.test(lower)) return result('timeout', 'The model stopped responding', true, 'Retry when the provider is responsive. Completed file edits are retained.')
  if (status && status >= 500) return result('provider', 'Provider service unavailable', true, 'Retry later or choose another provider.')
  if (status === 409 || status === 425) return result('provider', 'Provider temporarily busy', true, 'Wait briefly and retry.')
  if (status && status >= 400) return result('request', status === 404 ? 'Model or endpoint not found' : 'Provider rejected the request', false, 'Check the model, endpoint and request settings before retrying.')
  if (/fetch|network|econn|enotfound|socket|connection|offline|terminated/.test(lower)) return result('network', 'Connection interrupted', true, 'Check the connection and that the local agent is running.')
  return result('unknown', 'The request could not finish', false, 'Review the details, then retry or continue from the completed work.')
}
export const chatErrorText = (error: unknown) => JSON.stringify(classifyChatError(error))
