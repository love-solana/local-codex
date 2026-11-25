import { scheduleReceipt } from '../../../src/shared/schedule-output'
import { isStepCount, tool, ToolLoopAgent, type ToolSet } from 'ai'
import { mcpToolSet } from './mcp'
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
  selection: ModelSelection
  ctx: ToolContext
  instructions: string
  autoApprove: boolean
}) {
  const { selection, ctx, autoApprove } = options
  const tools = desktopTools('chat', ctx)
  const mcp = await mcpToolSet()
  Object.assign(tools, mcp.tools)

  return new ToolLoopAgent({
    model: recoveringModel(createLanguageModel(selection.provider, selection.modelId), ctx.requestId, { maxRetries: ctx.retryLimit }),
    maxRetries: 0,
    instructions: options.instructions,
    tools,
    toolApproval: approvalPolicy(tools, autoApprove),
    stopWhen: isStepCount(30)
  })
}
