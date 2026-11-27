import { jsonSchema, tool, type ToolSet } from 'ai'
import type { McpToolDef } from './mcp'

export interface McpSelection {
  serverIds: string[]
  loading: 'on-demand' | 'preload'
}

/** Expose only a small server catalog until the assistant requests tool schemas. */
export function onDemandMcpTools(
  servers: { id: string; name: string }[],
  discover: (serverId: string) => Promise<McpToolDef[]>,
  call: (serverId: string, name: string, args: Record<string, unknown>) => Promise<unknown>
): ToolSet {
  if (!servers.length) return {}
  const ids = servers.map((s) => s.id)
  const serverId = { type: 'string' as const, enum: ids }
  const check = (id: string) => {
    if (!ids.includes(id)) throw new Error('MCP server is not selected for this chat')
  }
  return {
    discover_mcp_tools: tool({
      description: `Load tools when needed. Discover the tools and input schemas for a selected MCP server before calling it. Available servers: ${JSON.stringify(servers)}.`,
      inputSchema: jsonSchema<{ serverId: string }>({ type: 'object', properties: { serverId }, required: ['serverId'], additionalProperties: false }),
      execute: async ({ serverId }) => { check(serverId); return discover(serverId) }
    }),
    call_mcp_tool: tool({
      description: 'Call a tool discovered with discover_mcp_tools. Use its original tool name and provide arguments matching its inputSchema.',
      inputSchema: jsonSchema<{ serverId: string; name: string; arguments: Record<string, unknown> }>({ type: 'object', properties: { serverId, name: { type: 'string' }, arguments: { type: 'object', additionalProperties: true } }, required: ['serverId', 'name', 'arguments'], additionalProperties: false }),
      execute: async ({ serverId, name, arguments: args }) => { check(serverId); return call(serverId, name, args) }
    })
  }
}

