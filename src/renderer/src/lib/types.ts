export type ProviderKind =
  | 'ollama'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'cerebras'
  | 'groq'
  | 'openrouter'
  | 'openai-compatible'

export interface Provider {
  id: string
  name: string
  kind: ProviderKind
  base_url: string
  has_api_key: boolean
  enabled: boolean
  models: string[] | null
  options: Record<string, unknown>
}

export interface ModelInfo {
  id: string
  name: string
  tools?: boolean
  reasoning?: boolean
  reasoningConfig?: import('@shared/reasoning').ReasoningConfig
  vision?: boolean
  contextWindow?: number
}

export interface ModelGroup {
  providerId: string
  providerName: string
  kind: ProviderKind
  models: ModelInfo[]
  error?: string
}

export interface Project {
  id: string
  name: string
  path: string
  instructions: string
  created_at: string
  updated_at: string
}

export interface ThreadRecord {
  id: string
  project_id: string | null
  title: string | null
  status: 'regular' | 'archived'
  mode: 'chat' | 'agent'
  created_at: string
  updated_at: string
}

export interface McpServer {
  id: string
  name: string
  transport: 'stdio' | 'http' | 'sse'
  command: string
  args: string[]
  env: Record<string, string>
  url: string
  headers: Record<string, string>
  enabled: boolean
}

export interface McpStatus {
  id: string
  name: string
  ok: boolean
  tools: string[]
  error?: string
}

export type JobKind = 'agent' | 'workflow' | 'actions' | 'python' | 'http' | 'shell'

export interface Job {
  origin_thread_id: string | null
  id: string
  name: string
  schedule: string
  timezone: string
  kind: JobKind
  payload: Record<string, unknown>
  enabled: boolean
  project_id: string | null
  last_run_at: string | null
  last_status: string | null
  next_run_at: string | null
}

export interface JobRun {
  details?: { mode?: string; steps?: { id: string; tool: string; status: string; output?: unknown; error?: string }[]; parts?: unknown[]; display?: { format: string; title?: string; value: unknown; totalRows?: number } }
  id: string
  job_id: string
  status: 'running' | 'succeeded' | 'failed'
  trigger: 'schedule' | 'manual'
  started_at: string
  finished_at: string | null
  output: string | null
  error: string | null
  thread_id: string | null
}

export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  ollama: 'Ollama',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google Gemini',
  cerebras: 'Cerebras',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  'openai-compatible': 'OpenAI-Compatible'
}

export const PROVIDER_DEFAULT_URLS: Record<ProviderKind, string> = {
  ollama: 'http://127.0.0.1:11434/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  cerebras: 'https://api.cerebras.ai/v1',
  groq: 'https://api.groq.com/openai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  'openai-compatible': ''
}
