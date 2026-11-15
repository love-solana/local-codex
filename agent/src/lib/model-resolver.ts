import type { LanguageModelV4 } from '@ai-sdk/provider'
import { MODEL_RESOLVER } from '../../workflows/model'
import { getProvider } from './backend'
import { createLanguageModel } from './providers'

export function registerModelResolver(): void {
  ;(globalThis as Record<symbol, unknown>)[MODEL_RESOLVER] = async (providerId: string, modelId: string) =>
    createLanguageModel(await getProvider(providerId), modelId) as LanguageModelV4
}
