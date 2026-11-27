import { createMCPClient, type MCPClient } from '@ai-sdk/mcp'
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import type { ToolSet } from 'ai'
import { listMcpServers, type McpServerRecord } from './backend'

interface Connection {
  key: string
  server: McpServerRecord
  client: MCPClient
}

export interface McpToolDef {
  name: string
  serverId: string
  serverName: string
  tool: string
  description: string
  inputSchema: Record<string, unknown>
}

const connections = new Map<string, Promise<Connection>>()

function configKey(s: McpServerRecord): string {
  return JSON.stringify([s.transport, s.command, s.args, s.env, s.url, s.headers])
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 20) || 'mcp'
}

/** Provider tool names must match ^[a-zA-Z0-9_-]{1,64}$. */
export function mcpToolName(serverName: string, tool: string): string {
  return `${slug(serverName)}__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`.slice(0, 64)
}

async function open(server: McpServerRecord): Promise<Connection> {
  let client: MCPClient
  if (server.transport === 'stdio') {
    if (!server.command) throw new Error('Missing command')
    // npx/uvx etc. are .cmd shims on Windows and cannot be spawned without a shell.
    const wrap = process.platform === 'win32' && !/\.(exe|com)$/i.test(server.command)
    const environment: Record<string, string> = {}
    for (const [k, v] of Object.entries({ ...process.env, ...server.env })) if (typeof v === 'string') environment[k] = v
    client = await createMCPClient({
      transport: new StdioMCPTransport({
        command: wrap ? 'cmd.exe' : server.command,
        args: wrap ? ['/d', '/s', '/c', server.command, ...server.args] : server.args,
        env: environment,
        stderr: 'ignore'
      })
    })
  } else {
    if (!server.url) throw new Error('Missing URL')
    client = await createMCPClient({
      transport: { type: server.transport, url: server.url, headers: server.headers }
    })
  }
  return { key: configKey(server), server, client }
}

async function connection(server: McpServerRecord): Promise<Connection> {
  const existing = connections.get(server.id)
  if (existing) {
    const conn = await existing.catch(() => null)
    if (conn && conn.key === configKey(server)) return conn
    connections.delete(server.id)
    conn?.client.close().catch(() => {})
  }
  const pending = open(server)
  connections.set(server.id, pending)
  pending.catch(() => connections.delete(server.id))
  return pending
}

export async function selectedMcpServers(serverIds?: string[]): Promise<McpServerRecord[]> {
  const servers = await listMcpServers()
  return servers.filter((s) => s.enabled && (serverIds === undefined || serverIds.includes(s.id)))
}

async function activeConnections(serverIds?: string[]): Promise<{ connections: Connection[]; errors: string[] }> {
  const servers = await listMcpServers().catch(() => [] as McpServerRecord[])
  const enabledIds = new Set(servers.filter((s) => s.enabled).map((s) => s.id))
  for (const [id, pending] of connections) {
    if (!enabledIds.has(id)) {
      connections.delete(id)
      pending.then((c) => c.client.close()).catch(() => {})
    }
  }
  const selected = servers.filter((s) => s.enabled && (serverIds === undefined || serverIds.includes(s.id)))
  const results = await Promise.allSettled(selected.map(connection))
  const errors: string[] = []
  const ok: Connection[] = []
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') ok.push(r.value)
    else errors.push(`${selected[i].name}: ${r.reason?.message ?? r.reason}`)
  })
  return { connections: ok, errors }
}

/** Ready-to-use AI SDK tools for the in-memory chat agent. */
export async function mcpToolSet(serverIds?: string[]): Promise<{ tools: ToolSet; errors: string[] }> {
  const { connections: conns, errors } = await activeConnections(serverIds)
  const tools: ToolSet = {}
  for (const conn of conns) {
    try {
      const set = await conn.client.tools()
      for (const [name, t] of Object.entries(set)) tools[mcpToolName(conn.server.name, name)] = t as ToolSet[string]
    } catch (err) {
      errors.push(`${conn.server.name}: ${(err as Error).message}`)
    }
  }
  return { tools, errors }
}

/** Plain, serializable tool definitions for the durable workflow agent. */
export async function listMcpToolDefs(serverIds?: string[]): Promise<McpToolDef[]> {
  const { connections: conns } = await activeConnections(serverIds)
  const defs: McpToolDef[] = []
  for (const conn of conns) {
    const listed = await conn.client.listTools().catch(() => null)
    for (const t of listed?.tools ?? []) {
      defs.push({
        name: mcpToolName(conn.server.name, t.name),
        serverId: conn.server.id,
        serverName: conn.server.name,
        tool: t.name,
        description: t.description ?? `${t.name} (MCP: ${conn.server.name})`,
        inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} }
      })
    }
  }
  return defs
}

export async function callMcpTool(serverId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const servers = await listMcpServers()
  const server = servers.find((s) => s.id === serverId)
  if (!server?.enabled) throw new Error('MCP server is unavailable or disabled')
  const conn = await connection(server)
  const result = await conn.client.callTool({ name: tool, arguments: args })
  const content = (result as { content?: { type: string; text?: string }[] }).content
  if (Array.isArray(content)) {
    const text = content
      .map((c) => (c.type === 'text' ? c.text : `[${c.type} content]`))
      .filter(Boolean)
      .join('\n')
    return (result as { isError?: boolean }).isError ? { error: text } : text
  }
  return result
}

export async function mcpStatus(): Promise<{ id: string; name: string; ok: boolean; tools: string[]; error?: string }[]> {
  const servers = await listMcpServers()
  return Promise.all(
    servers.map(async (s) => {
      if (!s.enabled) return { id: s.id, name: s.name, ok: false, tools: [], error: 'Disabled' }
      try {
        const conn = await connection(s)
        const listed = await conn.client.listTools()
        return { id: s.id, name: s.name, ok: true, tools: listed.tools.map((t) => t.name) }
      } catch (err) {
        return { id: s.id, name: s.name, ok: false, tools: [], error: (err as Error).message }
      }
    })
  )
}
