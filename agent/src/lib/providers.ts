import { reasoningConfig, type ReasoningConfig } from '../../../src/shared/reasoning'
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import { getProvider, getSettings, listProviders, type ProviderKind, type ProviderRecord } from './backend'

export const DEFAULT_BASE_URLS: Record<ProviderKind, string> = {
  ollama: 'http://127.0.0.1:11434/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  cerebras: 'https://api.cerebras.ai/v1',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  'openai-compatible': ''
}

export interface ProviderConfig {
  kind: ProviderKind
  base_url: string
  api_key?: string
  options?: Record<string, unknown>
  name?: string
}

export interface ModelInfo {
  id: string
  name: string
  tools?: boolean
  reasoning?: boolean
  vision?: boolean
  reasoningConfig?: ReasoningConfig
  contextWindow?: number
}

function baseUrl(p: ProviderConfig): string {
  const url = (p.base_url || DEFAULT_BASE_URLS[p.kind]).trim().replace(/\/$/, '')
  if (!url) throw new Error(`${p.name ?? p.kind} needs a base URL`)
  return url
}

export function createLanguageModel(p: ProviderConfig, modelId: string): LanguageModelV4 {
  const apiKey = p.api_key || undefined
  const baseURL = baseUrl(p)
  switch (p.kind) {
    case 'openai':
      return createOpenAI({ apiKey, baseURL })(modelId)
    case 'anthropic':
      return createAnthropic({ apiKey, baseURL })(modelId)
    case 'google':
      return createGoogleGenerativeAI({ apiKey, baseURL })(modelId)
    default:
      return createOpenAICompatible({ name: p.kind, baseURL, apiKey, includeUsage: true })(modelId)
  }
}

async function getJson(url: string, headers: Record<string, string>): Promise<any> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) })
  const text = await res.text()
  if (!res.ok) {
    let message = text.slice(0, 300)
    try {
      const data = JSON.parse(text)
      message = data?.error?.message ?? data?.error ?? data?.message ?? message
    } catch {}
    throw new Error(`HTTP ${res.status}: ${typeof message === 'string' ? message : JSON.stringify(message)}`)
  }
  return JSON.parse(text)
}

export async function listModels(p: ProviderConfig): Promise<ModelInfo[]> {
  const url = baseUrl(p)
  const key = p.api_key ?? ''
  let models: ModelInfo[]
  switch (p.kind) {
    case 'google': {
      const data = await getJson(`${url}/models?pageSize=1000`, key ? { 'x-goog-api-key': key } : {})
      models = (data.models ?? [])
        .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
        .map((m: any) => ({
          id: String(m.name).replace(/^models\//, ''),
          name: m.displayName ?? m.name,
          tools: true,
          reasoning: Boolean(m.thinking),
          reasoningConfig: reasoningConfig(p.kind, String(m.name), m.thinkingLevels ?? m.supportedThinkingLevels ?? m.thinkingConfig?.thinkingLevels),
          vision: true,
          contextWindow: m.inputTokenLimit
        }))
      break
    }
    case 'anthropic': {
      const data = await getJson(`${url}/models?limit=1000`, {
        'x-api-key': key,
        'anthropic-version': '2023-06-01'
      })
      models = (data.data ?? []).map((m: any) => ({
        id: m.id,
        name: m.display_name ?? m.id,
        tools: true,
        vision: true
      }))
      break
    }
    default: {
      const data = await getJson(`${url}/models`, key ? { Authorization: `Bearer ${key}` } : {})
      const rows: any[] = Array.isArray(data) ? data : (data.data ?? data.models ?? [])
      models = rows.map((m) => {
        const caps: string[] = Array.isArray(m.capabilities) ? m.capabilities : []
        const id = m.id ?? m.name ?? m.model
        const config = reasoningConfig(p.kind, String(id), m.reasoning_efforts ?? m.supported_reasoning_efforts ?? m.reasoning?.efforts, caps.includes('thinking') || m.supported_parameters?.includes('reasoning') || undefined)
        return {
          id,
          reasoningConfig: config,
          name: m.name ?? m.id,
          tools: caps.length ? caps.includes('tools') : undefined,
          reasoning: config ? true : caps.length ? caps.includes('thinking') : undefined,
          vision: caps.length ? caps.includes('vision') : undefined,
          contextWindow: m.context_length ?? m.context_window ?? m.max_model_len ?? m.max_context_length ?? m.limit?.context
        }
      })
    }
  }
  return models.filter((m) => m.id).map((m) => modelCapabilities(p, m)).sort((a, b) => a.id.localeCompare(b.id))
}

export interface ModelSelection {
  provider: ProviderRecord
  modelId: string
}

/** Explicit choice, then the saved default, then the first enabled provider's first model. */
export async function resolveModel(providerId?: string | null, modelId?: string | null): Promise<ModelSelection> {
  if (providerId && modelId) return { provider: await getProvider(providerId), modelId }

  const settings = await getSettings().catch(() => ({}) as Record<string, unknown>)
  const preferred = settings.default_model as { provider_id?: string; model_id?: string } | undefined
  if (preferred?.provider_id && preferred.model_id) {
    const provider = await getProvider(preferred.provider_id).catch(() => null)
    if (provider?.enabled) return { provider, modelId: preferred.model_id }
  }

  const providers = (await listProviders()).filter((p) => p.enabled)
  for (const provider of providers) {
    const first = provider.models?.[0] ?? (await listModels(provider).catch(() => []))[0]?.id
    if (first) return { provider, modelId: first }
  }
  throw new Error('No AI provider is configured. Add one in Settings → AI providers.')
}

/** Infer missing metadata without requiring users to configure model capabilities. */
export function modelCapabilities(p: ProviderConfig, model: ModelInfo): ModelInfo {
  const config = reasoningConfig(p.kind, model.id, model.reasoningConfig?.efforts, model.reasoning)
  return { ...model, reasoningConfig: config, reasoning: config ? true : model.reasoning }
}
