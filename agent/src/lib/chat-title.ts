import { generateText } from 'ai'
import { createLanguageModel, modelCapabilities, type ModelSelection } from './providers'
import { reasoningOptions } from './reasoning'

/** Thinking models need room for reasoning as well as the final title. */
export async function generateChatTitle(selection: ModelSelection, question: string, reply: string, signal?: AbortSignal): Promise<string | undefined> {
  const config = modelCapabilities(selection.provider, { id: selection.modelId, name: selection.modelId }).reasoningConfig
  const effort = config?.efforts.includes('minimal') ? 'minimal' : config?.efforts.includes('low') ? 'low' : config?.efforts[0]
  const { text } = await generateText({
    model: createLanguageModel(selection.provider, selection.modelId),
    system: 'Write a short conversation title in 3–6 words. Return only the title.',
    prompt: JSON.stringify({ question: question.slice(0, 2000), reply: reply.slice(0, 1500) }),
    providerOptions: reasoningOptions(selection.provider.kind, selection.modelId, config, effort),
    maxOutputTokens: 512,
    maxRetries: 0,
    abortSignal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
  })
  const title = text.trim().split('\n')[0].replace(/^["'“]+|["'”]+$/g, '').trim()
  return title ? title.slice(0, 80) : undefined
}
