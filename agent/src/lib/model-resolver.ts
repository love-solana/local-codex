import { providerContextPolicy } from './context-policy'
import { compactingModel } from './context-compaction'
import { reasoningOptions, withReasoning } from './reasoning'
import type { ReasoningConfig } from '../../../src/shared/reasoning'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import { MODEL_RESOLVER } from '../../workflows/model'
import { getProvider } from './backend'
import { createLanguageModel } from './providers'

export function registerModelResolver(): void {
  ;(globalThis as Record<symbol, unknown>)[MODEL_RESOLVER] = async (providerId: string, modelId: string, context?: { threadId?: string | null; contextWindow?: number; requestId?: string | null; reasoningConfig?: ReasoningConfig }) => {
    const provider = await getProvider(providerId)
    const model = createLanguageModel(provider, modelId) as LanguageModelV4
    return compactingModel(model, { ...context, ...providerContextPolicy(provider.options, modelId), providerId, modelId, summaryModel: withReasoning(model, reasoningOptions(provider.kind, modelId, context?.reasoningConfig, 'low')) })
  }
}
