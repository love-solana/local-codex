import { createMCPClient, type MCPClient } from '@ai-sdk/mcp'
import { LocalMcpTransport } from './mcp-stdio'
import type { ToolSet } from 'ai'
import { listMcpServers, type McpServerRecord } from './backend'

interface Connection {
  key: string
  server: McpServerRecord
  client: MCPClient
  local?: LocalMcpTransport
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
export async function closeMcpConnections():Promise<void>{
  const pending=[...connections.values()];connections.clear()
  await Promise.allSettled(pending.map(async p=>(await p).client.close()))
}
function pruneConnections(servers:McpServerRecord[]):void{
  const enabled=new Set(servers.filter(s=>s.enabled).map(s=>s.id))
  for(const [id,pending] of connections)if(!enabled.has(id)){
    connections.delete(id);void pending.then(c=>c.client.close()).catch(()=>{})
  }
}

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

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error) }
function invalidate(server: McpServerRecord, conn?: Connection): void {
  const pending=connections.get(server.id)
  if(!pending)return
  void pending.then(c=>{
    if(conn && c!==conn)return
    if(connections.get(server.id)===pending)connections.delete(server.id)
    void c.client.close().catch(()=>{})
  }).catch(()=>{if(connections.get(server.id)===pending)connections.delete(server.id)})
}
function diagnostic(error: unknown, local?: LocalMcpTransport): Error {
  const cause=errorText(error)
  const message=/ENOENT|not recognized|not found/i.test(cause+' '+local?.exit) ? 'Executable not found. Use its full path, or add it to PATH and restart the app.' : /timed? ?out|timeout/i.test(cause) ? 'MCP startup timed out after 60 seconds. The first launch may still be installing dependencies.' : cause
  const detail=[local?.exit,local?.stderr.trim()].filter(Boolean).join('\n')
  return new Error(`${message}${detail ? `\n${detail}` : ''}`)
}
async function open(server: McpServerRecord): Promise<Connection> {
  const local=server.transport==='stdio' ? new LocalMcpTransport(server) : undefined
  try {
    if(!local && !server.url)throw new Error('Missing URL')
    const client=await createMCPClient({
      transport:local ?? {type:server.transport as 'http'|'sse',url:server.url,headers:server.headers},
      protocolVersionDiscovery:false,
      initializationOptions:{timeout:60_000,signal:AbortSignal.timeout(60_000)},
      maxRetries:0
    })
    if(local?.closed){void client.close().catch(()=>{});throw new Error('MCP process closed during initialization')}
    return {key:configKey(server),server,client,local}
  } catch(error) {
    await local?.close().catch(()=>{})
    throw diagnostic(error,local)
  }
}
async function connection(server: McpServerRecord): Promise<Connection> {
  // Keep check-and-insert synchronous; concurrent callers share the same launch.
  const existing=connections.get(server.id)
  if(existing){
    const conn=await existing.catch(()=>null)
    if(conn && conn.key===configKey(server) && !conn.local?.closed)return conn
    if(connections.get(server.id)===existing){connections.delete(server.id);void conn?.client.close().catch(()=>{})}
    else return connection(server)
  }
  const pending=open(server)
  connections.set(server.id,pending)
  void pending.catch(()=>{if(connections.get(server.id)===pending)connections.delete(server.id)})
  return pending
}
/** Discovery is safe to retry once after replacing a dead session. Tool calls are not replayed. */
async function readConnection<T>(server:McpServerRecord,read:(conn:Connection)=>Promise<T>):Promise<T>{
  for(let attempt=0;;attempt++){
    const conn=await connection(server)
    try{return await read(conn)}catch(error){
      invalidate(server,conn)
      if(attempt===0 && /closed|not connected|ECONNRESET|EPIPE|session.*expired/i.test(errorText(error))){await Promise.resolve();continue}
      throw diagnostic(error,conn.local)
    }
  }
}
async function callRaw(server:McpServerRecord,tool:string,args:Record<string,unknown>,signal?:AbortSignal){
  signal?.throwIfAborted()
  const conn=await connection(server)
  try{return await conn.client.callTool({name:tool,arguments:args,options:{signal}})}catch(error){
    invalidate(server,conn)
    throw new Error(`${diagnostic(error,conn.local).message}\nThe tool call was not replayed automatically; its result may be unknown.`)
  }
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
      const set = await readConnection(conn.server,c=>c.client.tools())
      for (const [name, t] of Object.entries(set)) tools[mcpToolName(conn.server.name, name)] = { ...t, execute: (args,options) => callRaw(conn.server,name,args as Record<string,unknown>,options?.abortSignal) } as ToolSet[string]
    } catch (err) {
      errors.push(`${conn.server.name}: ${(err as Error).message}`)
    }
  }
  return { tools, errors }
}

/** Plain, serializable tool definitions for the durable workflow agent. */
export async function listMcpToolDefs(serverIds?: string[]): Promise<McpToolDef[]> {
  const { connections: conns, errors } = await activeConnections(serverIds)
  if(errors.length)throw new Error(errors.join('\n'))
  const defs: McpToolDef[] = []
  for (const conn of conns) {
    const listed = await readConnection(conn.server,c=>c.client.listTools({options:{timeout:15_000}}))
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

export async function callMcpTool(serverId: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const servers = await listMcpServers()
  const server = servers.find((s) => s.id === serverId)
  if (!server?.enabled) throw new Error('MCP server is unavailable or disabled')
  const result = await callRaw(server,tool,args,signal)
  if (!(result as { isError?: boolean }).isError && (result as { structuredContent?: unknown }).structuredContent !== undefined) return (result as { structuredContent: unknown }).structuredContent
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
  pruneConnections(servers)
  return Promise.all(
    servers.map(async (s) => {
      if (!s.enabled) return { id: s.id, name: s.name, ok: false, tools: [], error: 'Disabled' }
      try {
        const listed = await readConnection(s,c=>c.client.listTools({options:{timeout:15_000}}))
        return { id: s.id, name: s.name, ok: true, tools: listed.tools.map((t) => t.name) }
      } catch (err) {
        return { id: s.id, name: s.name, ok: false, tools: [], error: (err as Error).message }
      }
    })
  )
}
