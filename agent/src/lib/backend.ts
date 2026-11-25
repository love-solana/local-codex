import { env } from '../env'

export type ProviderKind =
  | 'ollama'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'cerebras'
  | 'groq'
  | 'openrouter'
  | 'openai-compatible'

export interface ProviderRecord {
  id: string
  name: string
  kind: ProviderKind
  base_url: string
  api_key?: string
  has_api_key: boolean
  enabled: boolean
  models: string[] | null
  options: Record<string, unknown>
}

export interface ProjectRecord {
  id: string
  name: string
  path: string
  instructions: string
}

export interface McpServerRecord {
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

export class BackendError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export async function backend<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (!env.backendUrl) throw new BackendError(503, 'Backend URL is not configured')
  const res = await fetch(`${env.backendUrl}${path}`, {
    signal: AbortSignal.timeout(15_000),
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${env.internalToken}`,
      ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body)
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) throw new BackendError(res.status, data?.error ?? `Backend ${res.status}`)
  return data as T
}

export const getProvider = (id: string) => backend<ProviderRecord>(`/internal/providers/${id}`)
export const listProviders = () => backend<ProviderRecord[]>('/internal/providers')
export const getProject = (id: string) => backend<ProjectRecord>(`/projects/${id}`)
export const listMcpServers = () => backend<McpServerRecord[]>('/mcp-servers')
export const getSettings = () => backend<Record<string, unknown>>('/settings')
