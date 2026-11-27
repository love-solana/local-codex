import { providerContextPolicy } from './context-policy'
import { compactingModel } from './context-compaction'
import { reasoningOptions, withReasoning } from './reasoning'
import type { ReasoningConfig } from '../../../src/shared/reasoning'
import { scheduleReceipt } from '../../../src/shared/schedule-output'
import { isStepCount, tool, ToolLoopAgent, type ToolSet } from 'ai'
import { mcpToolSet, selectedMcpServers, listMcpToolDefs, callMcpTool } from './mcp'
import { onDemandMcpTools, type McpSelection } from './mcp-selection'
import { createLanguageModel, type ModelSelection } from './providers'
import { TOOL_DEFS, toolNamesFor, type ToolContext, type ToolDef } from './tool-defs'
import { runTool, type ImageResult } from './tool-impl'
import { recoveringModel } from './model-recovery'

function isImage(value: unknown): value is ImageResult {
  return typeof value === 'object' && value !== null && (value as ImageResult).kind === 'image'
}

export function desktopTools(mode: 'chat' | 'agent', ctx: ToolContext): ToolSet {
  const tools: ToolSet = {}
  for (const name of toolNamesFor(mode, Boolean(ctx.projectPath))) {
    const def: ToolDef = TOOL_DEFS[name]
    tools[name] = tool({
      description: def.description,
      inputSchema: def.inputSchema,
      execute: (input: unknown) => runTool(name, input, ctx),
      toModelOutput: ({ output }: { output: unknown }) =>
        name === 'schedule_task' ? { type: 'json', value: scheduleReceipt(output) } : isImage(output)
          ? {
              type: 'content',
              value: [
                { type: 'text', text: output.description },
                { type: 'file', mediaType: output.mediaType, data: { type: 'data', data: output.data } }
              ]
            }
          : typeof output === 'string'
            ? { type: 'text', value: output }
            : { type: 'json', value: (output ?? null) as never }
    }) as ToolSet[string]
  }
  return tools
}

export function approvalPolicy(tools: ToolSet, autoApprove: boolean): Record<string, 'user-approval'> | undefined {
  if (autoApprove) return undefined
  const policy: Record<string, 'user-approval'> = {}
  for (const name of Object.keys(tools)) {
    if ((TOOL_DEFS as Record<string, ToolDef>)[name]?.risky) policy[name] = 'user-approval'
  }
  return policy
}

export async function createChatAgent(options: {
  mcpSelection?: McpSelection
  contextWindow?: number
  reasoningEffort?: string
  reasoningConfig?: ReasoningConfig
  selection: ModelSelection
  ctx: ToolContext
  instructions: string
  autoApprove: boolean
}) {
  const { selection, ctx, autoApprove } = options
  const tools = desktopTools('chat', ctx)
  const selectionPrefs = options.mcpSelection
  if (selectionPrefs?.loading === 'on-demand') {
    const servers = await selectedMcpServers(selectionPrefs.serverIds)
    Object.assign(tools, onDemandMcpTools(servers.map(({ id, name }) => ({ id, name })),
      (id) => listMcpToolDefs([id]), callMcpTool))
  } else {
    const mcp = await mcpToolSet(selectionPrefs?.serverIds)
    Object.assign(tools, mcp.tools)
  }

  const base = createLanguageModel(selection.provider, selection.modelId)
  const model = compactingModel(withReasoning(base, reasoningOptions(selection.provider.kind, selection.modelId, options.reasoningConfig, options.reasoningEffort)), {
    ...providerContextPolicy(selection.provider.options, selection.modelId), threadId: ctx.threadId, providerId: selection.provider.id, modelId: selection.modelId, requestId: ctx.requestId, contextWindow: options.contextWindow,
    summaryModel: withReasoning(base, reasoningOptions(selection.provider.kind, selection.modelId, options.reasoningConfig, 'low'))
  })
  return new ToolLoopAgent({
    model: recoveringModel(model, ctx.requestId, { maxRetries: ctx.retryLimit }),
    maxRetries: 0,
    instructions: options.instructions,
    tools,
    toolApproval: approvalPolicy(tools, autoApprove),
    stopWhen: isStepCount(30)
  })
}
