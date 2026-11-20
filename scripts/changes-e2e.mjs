import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { once } from 'node:events'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const temporary = await mkdtemp(path.join(os.tmpdir(), 'ebb-changes-e2e-'))
const projectPath = path.join(temporary, 'project-without-git')
await mkdir(projectPath)
const ui = randomBytes(24).toString('hex')
const internal = randomBytes(24).toString('hex')
const children = []
const logs = []
const freePort = () => new Promise((resolve) => { const server = net.createServer().listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)) }) })
const [backendPort, workerPort, agentPort, modelPort] = await Promise.all(Array.from({ length: 4 }, freePort))
const urls = { backend: `http://127.0.0.1:${backendPort}`, worker: `http://127.0.0.1:${workerPort}`, agent: `http://127.0.0.1:${agentPort}` }
const shared = { ...process.env, EBB_UI_TOKEN: ui, EBB_INTERNAL_TOKEN: internal, EBB_DATA_DIR: temporary, EBB_BACKEND_URL: urls.backend, EBB_WORKER_URL: urls.worker, EBB_AGENT_URL: urls.agent }
function launch(name, command, args, extra = {}, cwd = root) {
  const child = spawn(command, args, { cwd, env: { ...shared, ...extra }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (data) => logs.push(`[${name}] ${data}`))
  child.stderr.on('data', (data) => logs.push(`[${name}] ${data}`))
  children.push(child)
  return child
}
async function waitFor(check, label) {
  for (let attempt = 0; attempt < 120; attempt++) {
    try { if (await check()) return } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Timed out: ${label}`)
}
async function call(base, route, method = 'GET', body) {
  const response = await fetch(base + route, { method, signal: AbortSignal.timeout(30000), headers: { Authorization: `Bearer ${ui}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`)
  return response.headers.get('content-type')?.includes('application/json') ? response.json() : response.text()
}
const agentEntry = process.env.EBB_TEST_AGENT_ENTRY || path.join(root, 'agent/.output/server/index.mjs')
const launchAgent = () => launch('agent', process.execPath, [agentEntry], { PORT: String(agentPort), HOST: '127.0.0.1', WORKFLOW_LOCAL_DATA_DIR: path.join(temporary, 'workflow'), WORKFLOW_LOCAL_BASE_URL: urls.agent }, temporary)
let vite
let browser
let page
try {
  const exe = process.platform === 'win32' ? '.exe' : ''
  launch('model', process.execPath, [path.join(root, 'scripts/mock-llm.mjs')], { MOCK_LLM_PORT: String(modelPort), MOCK_LLM_READABLE_RESULTS: '1' })
  launch('backend', path.join(root, 'backend/target/debug/ebb-backend' + exe), [], { EBB_PORT: String(backendPort), EBB_DB: path.join(temporary, 'test.sqlite') })
  launch('worker', path.join(root, 'worker/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'), ['main.py'], { EBB_WORKER_PORT: String(workerPort) }, path.join(root, 'worker'))
  let agent = launchAgent()
  for (const url of [...Object.values(urls).map((url) => url + '/health'), `http://127.0.0.1:${modelPort}/models`]) await waitFor(async () => (await fetch(url)).ok, url)
  const provider = await call(urls.backend, '/providers', 'POST', { name: 'Integration test model', kind: 'openai-compatible', base_url: `http://127.0.0.1:${modelPort}/v1`, models: ['mock-agent'] })
  const project = await call(urls.backend, '/projects', 'POST', { name: 'No Git project', path: projectPath })
  const config = { provider, project, services: { uiToken: ui, backendUrl: urls.backend, agentUrl: urls.agent, workerUrl: urls.worker, services: Object.entries(urls).map(([name, url]) => ({ name, label: name, state: 'running', url })) } }
  vite = await createServer({
    configFile: false, root,
    resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } },
    plugins: [react(), tailwindcss(), { name: 'integration-fixture', configureServer(server) {
      server.middlewares.use('/integration-config', (_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(config)) })
      server.middlewares.use('/integration', async (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/integration', '<!doctype html><html><head><title>Chat integration</title></head><body><div id="root"></div><script type="module" src="/scripts/fixtures/chat-platform.tsx"></script></body></html>')) })
    } }], server: { host: '127.0.0.1', port: 0 },
  })
  await vite.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/integration`)
  await page.getByRole('button', { name: 'Choose model', exact: true }).waitFor()
  assert.match(await page.getByRole('button', { name: 'Choose model', exact: true }).innerText(), /mock-agent/)
  await page.getByText('No changes since tracking started', { exact: true }).waitFor()
  const send = async (name, args) => {
    const input = page.getByPlaceholder('Ask anything, or tell the agent what to do')
    await input.fill(`[[tool:${name} ${JSON.stringify(args)}]]`)
    await input.press('Enter')
    await waitFor(async () => (await page.getByRole('button', { name: 'Send message', exact: true }).count()) > 0, `finished ${name}`)
    console.log(`Chat completed: ${name}`)
  }
  // Actual UI -> transport -> scripted model -> real file tools -> filesystem.
  await send('write_file', { path: 'stream_images.py', content: 'print("first version")\n' })
  await page.getByRole('region', { name: 'stream_images.py diff' }).waitFor()
  assert.equal(await readFile(path.join(projectPath, 'stream_images.py'), 'utf8'), 'print("first version")\n')
  await send('edit_file', { path: 'stream_images.py', oldText: 'first version', newText: 'updated version' })
  await waitFor(async () => (await page.getByRole('region', { name: 'stream_images.py diff' }).innerText()).includes('updated version'), 'edited diff')
  // Legacy workaround is also captured, using the real Python worker.
  await send('run_python', { code: "from pathlib import Path\nPath('worker_created.rs').write_text('fn main() {}\\n', encoding='utf-8')\nprint('wrote Rust source')" })
  await waitFor(async () => (await call(urls.agent, `/api/projects/${project.id}/changes`)).entries.some((e) => e.path === 'worker_created.rs'), 'Python write recorded')
  await page.getByRole('button', { name: /worker_created.rs.*\+1/ }).first().click()
  await page.getByRole('region', { name: 'worker_created.rs diff' }).waitFor()
  await page.getByRole('button', { name: /Edited 1 file, ran 1 Python script/ }).click()
  const pickerBounds = await page.getByRole('button', { name: 'Choose model', exact: true }).boundingBox()
  assert.ok(pickerBounds && pickerBounds.y + pickerBounds.height <= 1000, 'Production model selector is visible in the composer')
  const screenshotDir = path.join(root, 'out/tool-ui-verification')
  await mkdir(screenshotDir, { recursive: true })
  await page.screenshot({ path: path.join(screenshotDir, 'production-chat-integration.png'), animations: 'disabled' })
  // External filesystem changes are picked up by polling, with no chat render.
  await writeFile(path.join(projectPath, 'external.txt'), 'from external editor\n')
  await page.getByRole('button', { name: /external.txt.*\+1/ }).waitFor()
  await send('run_command', { command: process.platform === 'win32' ? "Set-Content -LiteralPath 'shell.txt' -Value 'shell edit'" : "printf 'shell edit\\n' > shell.txt" })
  await waitFor(async () => (await call(urls.agent, `/api/projects/${project.id}/changes`)).entries.some((e) => e.path === 'shell.txt'), 'shell write recorded')
  // Both Agent and Chat use the same tracked tool implementation.
  const durable = await call(urls.agent, '/api/chat', 'POST', { mode: 'agent', autoApprove: true, projectId: project.id, providerId: provider.id, modelId: 'mock-agent', messages: [{ id: 'durable-user', role: 'user', parts: [{ type: 'text', text: '[[tool:write_file {"path":"agent-mode.txt","content":"durable edit"}]]' }] }] })
  assert.ok(!durable.includes('"type":"tool-output-error"'), durable.slice(-1000))
  assert.equal(await readFile(path.join(projectPath, 'agent-mode.txt'), 'utf8'), 'durable edit')
  const saved = await call(urls.agent, `/api/projects/${project.id}/changes`)
  assert.ok(saved.entries.some((e) => e.path === 'stream_images.py' && e.operation === 'edited'))
  assert.equal(await stat(path.join(projectPath, '.git')).catch(() => null), null)
  const gated = await call(urls.agent, '/api/chat', 'POST', { mode: 'chat', autoApprove: false, projectId: project.id, providerId: provider.id, modelId: 'mock-agent', messages: [{ id: 'gated-user', role: 'user', parts: [{ type: 'text', text: '[[tool:write_file {"path":"requires-approval.txt","content":"must not write yet"}]]' }] }] })
  assert.match(gated, /tool-approval-request/)
  assert.equal(await stat(path.join(projectPath, 'requires-approval.txt')).catch(() => null), null)
  const unauthorized = await fetch(urls.agent + `/api/projects/${project.id}/changes`)
  assert.equal(unauthorized.status, 401, (await unauthorized.text()).slice(0, 500))
  // A restarted service and a reloaded production UI recover the saved journal.
  agent.kill()
  await once(agent, 'exit')
  agent = launchAgent()
  await waitFor(async () => (await fetch(urls.agent + '/health')).ok, 'agent restart')
  const restored = await call(urls.agent, `/api/projects/${project.id}/changes`)
  assert.deepEqual(restored.entries.map((e) => e.id), saved.entries.map((e) => e.id))
  await page.reload()
  await page.getByRole('button', { name: /stream_images.py.*\+1/ }).first().waitFor()
  assert.deepEqual(errors.filter((error) => !error.includes('Failed to fetch')), [])
  console.log('PASS: production chat composer/model picker, Chat+Agent file tools, Python/shell/external edits, automatic changes pane, no Git, history after service/UI restart, and file-write approval/auth gates.')
  console.log(`Screenshot: ${path.join(screenshotDir, 'production-chat-integration.png')}`)
} catch (error) {
  await mkdir(path.join(root, 'out/tool-ui-verification'), { recursive: true })
  await page?.screenshot({ path: path.join(root, 'out/tool-ui-verification/integration-failure.png') }).catch(() => {})
  console.error(logs.join('\n').slice(-8000))
  throw error
} finally {
  await browser?.close()
  await vite?.close()
  await Promise.all(children.filter((child) => child.exitCode === null && child.signalCode === null).map(async (child) => { const exited = once(child, 'exit'); child.kill(); await exited }))
  await rm(temporary, { recursive: true, force: true })
}
