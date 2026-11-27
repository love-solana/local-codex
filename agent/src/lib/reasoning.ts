import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { selectedEffort, type ReasoningConfig } from '../../../src/shared/reasoning'

export function reasoningOptions(kind: string, modelId: string, config?: ReasoningConfig, value?: string): NonNullable<LanguageModelV4CallOptions['providerOptions']> {
  const effort = selectedEffort(config, value)
  if (kind === 'google') {
    if (!config) return {}
    const thinkingConfig = config?.mode === 'budget'
      ? (effort ? { thinkingBudget: ({ low: 1024, medium: 8192, high: modelId.includes('pro') ? 32768 : 24576 } as Record<string, number>)[effort] } : {})
      : (effort ? { thinkingLevel: effort } : {})
    return { google: { thinkingConfig: { ...thinkingConfig, includeThoughts: true } } }
  }
  if (!effort) return {}
  if (kind === 'openrouter') return { openrouter: { reasoning: { effort } } }
  return { [kind]: { reasoningEffort: effort } }
}

/** Apply on every step, including tool continuations and workflow rehydration. */
export function withReasoning(model: LanguageModelV4, providerOptions: LanguageModelV4CallOptions['providerOptions']): LanguageModelV4 {
  const options = (call: LanguageModelV4CallOptions): LanguageModelV4CallOptions => ({ ...call, providerOptions: { ...call.providerOptions, ...providerOptions } })
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    doGenerate: (call) => model.doGenerate(options(call)),
    doStream: (call) => model.doStream(options(call))
  }
}
