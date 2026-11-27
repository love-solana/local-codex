import { callMcpTool, listMcpToolDefs, selectedMcpServers, type McpToolDef } from '../src/lib/mcp'
import type { ToolContext, ToolName } from '../src/lib/tool-defs'
import { runTool } from '../src/lib/tool-impl'

export async function runToolStep(name: ToolName, input: unknown, ctx: ToolContext): Promise<unknown> {
  'use step'
  return runTool(name, input, ctx)
}

export async function listMcpToolsStep(serverIds?: string[]): Promise<McpToolDef[]> {
  'use step'
  return listMcpToolDefs(serverIds)
}

export async function callMcpToolStep(serverId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  'use step'
  return callMcpTool(serverId, tool, args)
}

export async function selectedMcpServersStep(serverIds: string[]): Promise<{ id: string; name: string }[]> {
  'use step'
  return (await selectedMcpServers(serverIds)).map(({ id, name }) => ({ id, name }))
}
