import { callMcpTool, listMcpToolDefs, type McpToolDef } from '../src/lib/mcp'
import type { ToolContext, ToolName } from '../src/lib/tool-defs'
import { runTool } from '../src/lib/tool-impl'

export async function runToolStep(name: ToolName, input: unknown, ctx: ToolContext): Promise<unknown> {
  'use step'
  return runTool(name, input, ctx)
}

export async function listMcpToolsStep(): Promise<McpToolDef[]> {
  'use step'
  return listMcpToolDefs().catch(() => [])
}

export async function callMcpToolStep(serverId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  'use step'
  return callMcpTool(serverId, tool, args)
}
