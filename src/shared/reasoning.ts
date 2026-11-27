/** The wire values are provider-defined; do not reduce them to a fixed enum. */
export interface ReasoningConfig {
  efforts: string[]
  mode: 'effort' | 'budget'
}

export function effortValues(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const values = [...new Set(value.filter((v): v is string => typeof v === 'string' && /^[a-z0-9_-]{1,32}$/i.test(v)))]
  return values.length ? values : undefined
}

export function reasoningConfig(kind: string, id: string, advertised?: unknown, enabled?: boolean): ReasoningConfig | undefined {
  const efforts = effortValues(advertised)
  const model = id.toLowerCase()
  if (kind === 'google') {
    if (/gemini-2\.5/.test(model)) return { mode: 'budget', efforts: ['low', 'medium', 'high'] }
    if (efforts || /gemini-[3-9]/.test(model)) return { mode: 'effort', efforts: efforts ?? (model.includes('3-pro') ? ['low', 'high'] : ['minimal', 'low', 'medium', 'high']) }
    return undefined
  }
  if (kind === 'anthropic') return undefined
  if (efforts) return { mode: 'effort', efforts }
  if (enabled === false) return undefined
  if (/gpt-[6-9]/.test(model)) return { mode: 'effort', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
  if (/gpt-5/.test(model)) return { mode: 'effort', efforts: /gpt-5[.-][2-9]/.test(model) ? ['none', 'low', 'medium', 'high', 'xhigh'] : /gpt-5\.1/.test(model) ? ['none', 'low', 'medium', 'high'] : ['minimal', 'low', 'medium', 'high'] }
  if (enabled || /(^|\/)(o[134](-|$)|.*(qwq|qwen3|deepseek-r|grok-.*fast))/.test(model)) return { mode: 'effort', efforts: ['low', 'medium', 'high'] }
  if (['ollama', 'openai-compatible', 'openrouter', 'groq', 'cerebras'].includes(kind)) return { mode: 'effort', efforts: ['low', 'medium', 'high'] }
  return undefined
}

export function selectedEffort(config: ReasoningConfig | undefined, value: unknown): string | undefined {
  return typeof value === 'string' && config?.efforts.includes(value) ? value : undefined
}

export function effortLabel(value: string): string {
  return value === 'xhigh' ? 'Extra high' : value.charAt(0).toUpperCase() + value.slice(1)
}
