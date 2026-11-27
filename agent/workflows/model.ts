import { reasoningOptions, withReasoning } from '../src/lib/reasoning'
import type { ReasoningConfig } from '../../src/shared/reasoning'
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamResult
} from '@ai-sdk/provider'
import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from '@workflow/serde'
import { recoveringModel } from '../src/lib/model-recovery'

export const MODEL_RESOLVER = Symbol.for('ebb.resolveModel')

type Resolver = (providerId: string, modelId: string, context?: { threadId?: string | null; contextWindow?: number; requestId?: string | null; reasoningConfig?: ReasoningConfig }) => Promise<LanguageModelV4>

/**
 * A model reference that crosses workflow step boundaries as just
 * `{ providerId, modelId }`. Credentials and the provider client are resolved
 * inside the step from the backend, so API keys never enter the workflow log
 * and function-valued provider config (base URL builders, fetch) is not lost.
 */
export class ProviderModel implements LanguageModelV4 {
  readonly specificationVersion = 'v4' as const
  readonly supportedUrls: Record<string, RegExp[]> = {}

  constructor(
    readonly providerId: string,
    readonly modelId: string,
    readonly provider: string,
    readonly requestId?: string | null,
    readonly retryLimit?: number,
    readonly reasoningConfig?: ReasoningConfig,
    readonly reasoningEffort?: string,
    readonly context?: { threadId?: string | null; contextWindow?: number }
  ) {}

  static [WORKFLOW_SERIALIZE](model: ProviderModel) {
    return { providerId: model.providerId, modelId: model.modelId, provider: model.provider, requestId: model.requestId, retryLimit: model.retryLimit, reasoningConfig: model.reasoningConfig, reasoningEffort: model.reasoningEffort, context: model.context }
  }

  static [WORKFLOW_DESERIALIZE](data: { providerId: string; modelId: string; provider: string; requestId?: string | null; retryLimit?: number; reasoningConfig?: ReasoningConfig; reasoningEffort?: string; context?: { threadId?: string | null; contextWindow?: number } }) {
    return new ProviderModel(data.providerId, data.modelId, data.provider, data.requestId, data.retryLimit, data.reasoningConfig, data.reasoningEffort, data.context)
  }

  private resolve(): Promise<LanguageModelV4> {
    const resolver = (globalThis as Record<symbol, Resolver | undefined>)[MODEL_RESOLVER]
    if (!resolver) throw new Error('Model resolver is not registered in this process')
    return resolver(this.providerId, this.modelId, { ...this.context, requestId: this.requestId, reasoningConfig: this.reasoningConfig }).then((model) => recoveringModel(withReasoning(model, reasoningOptions(this.provider, this.modelId, this.reasoningConfig, this.reasoningEffort)), this.requestId, { maxRetries: this.retryLimit }))
  }

  async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
    return (await this.resolve()).doGenerate(options)
  }

  async doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
    return (await this.resolve()).doStream(options)
  }
}
