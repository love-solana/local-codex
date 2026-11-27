const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
function load(file, mocks) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', js)((id) => { if (!(id in mocks)) throw Error(`Unexpected import: ${id}`); return mocks[id] }, module, module.exports)
  return module.exports
}
const ai = { tool: (t) => t, jsonSchema: (schema) => schema }
test('on-demand catalog defers all discovery and blocks unselected server access', async () => {
  let discovered = 0
  let called = 0
  const { onDemandMcpTools } = load('agent/src/lib/mcp-selection.ts', { ai })
  const tools = onDemandMcpTools([{ id: 'docs', name: 'Docs' }], async (id) => { discovered++; return [{ serverId: id, tool: 'search', inputSchema: { type: 'object' } }] }, async () => { called++; return 'ok' })
  assert.equal(discovered, 0)
  assert.equal(called, 0)
  assert.equal(Object.keys(tools).length, 2)
  assert.equal(tools.discover_mcp_tools.description.includes('inputSchema'), false)
  assert.equal((await tools.discover_mcp_tools.execute({ serverId: 'docs' }))[0].tool, 'search')
  assert.equal(discovered, 1)
  assert.equal(await tools.call_mcp_tool.execute({ serverId: 'docs', name: 'search', arguments: {} }), 'ok')
  await assert.rejects(tools.discover_mcp_tools.execute({ serverId: 'other' }), /not selected/)
  await assert.rejects(tools.call_mcp_tool.execute({ serverId: 'other', name: 'search', arguments: {} }), /not selected/)
  assert.equal(called, 1)
  assert.deepEqual(onDemandMcpTools([], () => assert.fail(), () => assert.fail()), {})
})
test('preload connects only selected enabled servers and honors empty selection', async () => {
  const opened = []
  const servers = [{ id: 'a', name: 'Alpha', enabled: true, transport: 'http', url: 'https://alpha.test' }, { id: 'b', name: 'Beta', enabled: true, transport: 'http', url: 'https://beta.test' }, { id: 'c', name: 'Off', enabled: false }]
  const mcp = load('agent/src/lib/mcp.ts', {
    '@ai-sdk/mcp': { createMCPClient: async ({ transport }) => { opened.push(transport.url); return { tools: async () => ({ search: {} }), listTools: async () => ({ tools: [{ name: 'search', inputSchema: { type: 'object' } }] }) } } },
    '@ai-sdk/mcp/mcp-stdio': {}, './backend': { listMcpServers: async () => servers }
  })
  assert.deepEqual((await mcp.mcpToolSet([])).tools, {})
  assert.deepEqual(opened, [])
  assert.deepEqual((await mcp.selectedMcpServers(['a', 'c', 'missing'])).map((s) => s.id), ['a'])
  assert.deepEqual(opened, [])
  assert.deepEqual(Object.keys((await mcp.mcpToolSet(['b', 'c'])).tools), ['beta__search'])
  assert.deepEqual(opened, ['https://beta.test'])
  assert.equal((await mcp.listMcpToolDefs(['a']))[0].serverId, 'a')
  await assert.rejects(mcp.callMcpTool('c', 'search', {}), /disabled/)
})
