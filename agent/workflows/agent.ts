import type { ReasoningConfig } from '../../src/shared/reasoning'
import { scheduleReceipt } from '../../src/shared/schedule-output'
import { WorkflowAgent, type ModelCallStreamPart } from '@ai-sdk/workflow'
import { isStepCount, jsonSchema, tool, type ModelMessage, type ToolSet } from 'ai'
import { getWritable } from 'workflow'
import { TOOL_DEFS, toolNamesFor, type ToolContext, type ToolDef } from '../src/lib/tool-defs'
import { ProviderModel } from './model'
import { callMcpToolStep, listMcpToolsStep, runToolStep, selectedMcpServersStep } from './steps'
import { finishFailure } from '../../src/shared/chat-errors'

import { onDemandMcpTools, type McpSelection } from '../src/lib/mcp-selection'

export interface AgentRunInput {
  mcpSelection?: McpSelection
  messages: ModelMessage[]
  providerId: string
  providerKind: string
  contextWindow?: number
  reasoningEffort?: string
  reasoningConfig?: ReasoningConfig
  modelId: string
  instructions: string
  ctx: ToolContext
  autoApprove: boolean
  maxSteps?: number
}

export interface AgentRunOutput {
  text: string
  messages: ModelMessage[]
}

function toModelOutput({ output }: { output: unknown }) {
  const image = output as { kind?: string; mediaType?: string; data?: string; description?: string } | null
  if (image && image.kind === 'image' && image.data && image.mediaType) {
    return {
      type: 'content' as const,
      value: [
        { type: 'text' as const, text: image.description ?? 'Screenshot' },
        { type: 'file' as const, mediaType: image.mediaType, data: { type: 'data' as const, data: image.data } }
      ]
    }
  }
  return typeof output === 'string' ? { type: 'text' as const, value: output } : { type: 'json' as const, value: (output ?? null) as never }
}

/** Durable agent loop: every model call and tool call is a retried, persisted workflow step. */
export async function agentWorkflow(input: AgentRunInput): Promise<AgentRunOutput> {
  'use workflow'

  const tools: ToolSet = {}
  for (const name of toolNamesFor('agent', Boolean(input.ctx.projectPath))) {
    const def: ToolDef = TOOL_DEFS[name]
    tools[name] = tool({
      description: def.description,
      inputSchema: def.inputSchema,
      needsApproval: !input.autoApprove && Boolean(def.risky),
      execute: (args: unknown) => runToolStep(name, args, input.ctx),
      toModelOutput: name === 'schedule_task' ? ({ output }: { output: unknown }) => ({ type: 'json' as const, value: scheduleReceipt(output) }) : toModelOutput
    }) as ToolSet[string]
  }

  if (input.mcpSelection?.loading === 'on-demand') {
    Object.assign(tools, onDemandMcpTools(await selectedMcpServersStep(input.mcpSelection.serverIds),
      (id) => listMcpToolsStep([id]), callMcpToolStep))
  } else for (const def of await listMcpToolsStep(input.mcpSelection?.serverIds)) {
    tools[def.name] = tool({
      description: def.description,
      inputSchema: jsonSchema(def.inputSchema as never),
      execute: (args: unknown) => callMcpToolStep(def.serverId, def.tool, args as Record<string, unknown>),
      toModelOutput
    }) as ToolSet[string]
  }

  const agent = new WorkflowAgent({
    model: new ProviderModel(input.providerId, input.modelId, input.providerKind, input.ctx.requestId, input.ctx.retryLimit, input.reasoningConfig, input.reasoningEffort, { threadId: input.ctx.threadId, contextWindow: input.contextWindow }),
    maxRetries: 0,
    instructions: input.instructions,
    tools,
    stopWhen: isStepCount(input.maxSteps ?? 60)
  })

  const result = await agent.stream({
    messages: input.messages,
    writable: getWritable<ModelCallStreamPart>()
  })

  if ('error' in result) throw result.error ?? new Error('Provider ended the response with finish reason: error.')
  const failure = finishFailure(result.finishReason)
  if (failure) throw failure
  if (result.steps.length >= (input.maxSteps ?? 60) && result.finishReason === 'tool-calls') throw new Error('Agent step limit reached before a final response.')

  const lastText = [...result.steps].reverse().find((s) => s.text)?.text ?? ''
  return { text: lastText, messages: result.messages }
}
