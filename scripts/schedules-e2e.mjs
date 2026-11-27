import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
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
const temporary = await mkdtemp(path.join(os.tmpdir(), 'ebb-schedules-e2e-'))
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
  let backendProcess = launch('backend', path.join(root, 'backend/target/debug/ebb-backend' + exe), [], { EBB_PORT: String(backendPort), EBB_DB: path.join(temporary, 'test.sqlite') })
  launch('worker', path.join(root, 'worker/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'), ['main.py'], { EBB_WORKER_PORT: String(workerPort) }, path.join(root, 'worker'))
  let agent = launchAgent()
  for (const url of [...Object.values(urls).map((url) => url + '/health'), `http://127.0.0.1:${modelPort}/models`]) await waitFor(async () => (await fetch(url)).ok, url)
  const provider = await call(urls.backend, '/providers', 'POST', { name: 'Integration test model', kind: 'openai-compatible', base_url: `http://127.0.0.1:${modelPort}/v1`, models: ['mock-agent'] })
  const project = await call(urls.backend, '/projects', 'POST', { name: 'No Git project', path: projectPath })
  const config = { provider, project, services: { uiToken: ui, backendUrl: urls.backend, agentUrl: urls.agent, workerUrl: urls.worker, services: Object.entries(urls).map(([name, url]) => ({ name, label: name, state: 'running', url })) } }
  vite = await createServer({
    configFile: false, root, cacheDir: path.join(root, "out/schedules-verification/vite-cache"),
    resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } },
    plugins: [react(), tailwindcss(), { name: 'integration-fixture', configureServer(server) {
      server.middlewares.use('/integration-config', (_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(config)) })
      server.middlewares.use('/integration', async (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/integration', '<!doctype html><html><head><title>Chat integration</title></head><body><div id="root"></div><script type="module" src="/scripts/fixtures/chat-platform.tsx"></script></body></html>')) })
    } }], server: { host: '127.0.0.1', port: 0, watch: { ignored: ['**/out/**', '**/.output/**'] } },
  })
  await vite.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  page.setDefaultTimeout(25000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/integration`)
  await page.getByRole('button', { name: 'Select reasoning effort', exact: true }).click()
  await page.getByRole('button', { name: 'Choose model', exact: true }).waitFor()
  assert.match(await page.getByRole('button', { name: 'Choose model', exact: true }).innerText(), /mock-agent/)
  await page.keyboard.press('Escape')
  await page.getByText('No changes in the last turn', { exact: true }).waitFor()
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  const screenshotDir = path.join(root, 'out/schedules-verification')
  await mkdir(screenshotDir, { recursive: true })
  await page.getByRole('button', { name: 'Scheduled', exact: true }).click()
  await page.getByText('A little planning. A lot off your plate.').waitFor()
  await page.screenshot({ path: path.join(screenshotDir, 'empty.png') })
  await page.getByRole('button', { name: /Morning briefing/ }).click()
  await page.getByLabel('Name', { exact: true }).fill('Morning briefing test')
  await page.getByRole('textbox', { name: 'Timezone', exact: true }).fill('invalid/timezone')
  await page.getByText('Invalid IANA timezone', { exact: true }).waitFor()
  await page.getByRole('textbox', { name: 'Timezone', exact: true }).fill('Asia/Tehran')
  await page.screenshot({ path: path.join(screenshotDir, 'form.png') })
  await page.getByRole('button', { name: 'Save task', exact: true }).click()
  await page.getByText('Morning briefing test', { exact: true }).waitFor()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  let jobs = await call(urls.backend, '/jobs')
  const workflow = jobs.find((j) => j.name === 'Morning briefing test')
  assert.equal(workflow.kind, 'workflow')
  assert.equal(workflow.timezone, 'Asia/Tehran')
  assert.match(workflow.next_run_at, /T05:30:00/)
  await page.getByRole('switch', { name: 'Enabled', exact: true }).click()
  await waitFor(async () => !(await call(urls.backend, `/jobs/${workflow.id}`)).enabled, 'pause')
  await page.getByRole('switch', { name: 'Enabled', exact: true }).click()
  await waitFor(async () => (await call(urls.backend, `/jobs/${workflow.id}`)).enabled, 'resume')
  await page.getByRole('button', { name: 'Run now', exact: true }).click()
  await waitFor(async () => (await call(urls.backend, `/jobs/${workflow.id}`)).last_status === 'succeeded', 'workflow execution')
  const runs = await call(urls.backend, `/jobs/${workflow.id}/runs`)
  assert.ok(runs[0].thread_id)
  const messages = await call(urls.backend, `/threads/${runs[0].thread_id}/messages`)
  assert.equal(messages.length, 2)
  await page.screenshot({ path: path.join(screenshotDir, 'tasks.png') })
  const callJob = await call(urls.backend, '/jobs', 'POST', { name: 'Agent call test', kind: 'agent', schedule: '0 9 * * *', timezone: 'UTC', payload: { prompt: 'Scheduled direct call', execution: 'call', provider_id: provider.id, model_id: 'mock-agent' } })
  await call(urls.backend, `/jobs/${callJob.id}/run`, 'POST')
  await waitFor(async () => (await call(urls.backend, `/jobs/${callJob.id}`)).last_status === 'succeeded', 'agent call execution')
  const once = await call(urls.backend, '/jobs', 'POST', { name: 'Once test', kind: 'http', schedule: '@' + new Date(Date.now() + 1500).toISOString(), timezone: 'UTC', payload: { url: `http://127.0.0.1:${modelPort}/models` } })
  await waitFor(async () => (await call(urls.backend, `/jobs/${once.id}`)).last_status === 'succeeded', 'one-time automatic execution')
  assert.equal((await call(urls.backend, `/jobs/${once.id}`)).enabled, false)
  assert.equal((await call(urls.backend, `/jobs/${once.id}/runs`)).length, 1)
  assert.equal((await call(urls.backend, '/cron/preview', 'POST', { schedule: 'not cron' })).valid, false)
  assert.equal((await call(urls.backend, '/cron/preview', 'POST', { schedule: '0 9 * * *', timezone: 'bad/zone' })).valid, false)
  await page.getByRole('button', { name: 'Back to chat', exact: true }).click()
  const taskArgs = { name: 'Chat scheduled task', schedule: '0 10 * * 1-5', timezone: 'Asia/Tehran', execution: 'workflow', prompt: 'Read technology news' }
  await composer.fill('Please schedule this [[tool:schedule_task ' + JSON.stringify(taskArgs) + ']]')
  await composer.press('Enter')
  await page.getByRole('region', { name: 'Scheduled task', exact: true }).waitFor()
  const card = page.getByRole('region', { name: 'Scheduled task', exact: true })
  await card.getByRole('button', { name: 'Pause', exact: true }).click()
  await card.getByRole('button', { name: 'Resume', exact: true }).waitFor()
  await card.getByRole('button', { name: 'View runs', exact: true }).click()
  await card.getByText('No runs yet.').waitFor()
  await page.screenshot({ path: path.join(screenshotDir, 'chat-card.png') })
  const chatThread = (await call(urls.backend, '/threads')).find((t) => t.title === 'Mock Conversation Title')
  assert.ok(chatThread)
  await page.reload()
  await page.getByRole('button', { name: 'Select reasoning effort', exact: true }).waitFor()
  await page.evaluate(async (id) => (await import('/src/renderer/src/features/chat/chat-store.ts')).useChatData.getState().openThread(id), chatThread.id)
  await page.getByRole('region', { name: 'Scheduled task', exact: true }).getByText('Chat scheduled task', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'New chat', exact: true }).click()
  await page.evaluate(async () => (await import('/src/renderer/src/features/chat/chat-store.ts')).useChatPrefs.getState().setMode('agent'))
  await composer.fill('Please schedule this [[tool:schedule_task ' + JSON.stringify({ ...taskArgs, name: 'Workflow-created schedule' }) + ']]')
  await composer.press('Enter')
  await page.getByRole('region', { name: 'Scheduled task', exact: true }).getByText('Workflow-created schedule', { exact: true }).waitFor()
  const idempotentBody = { name: 'Idempotency test', schedule: '0 9 * * *', payload: { prompt: 'Test' }, idempotency_key: 'same-workflow-step' }
  const first = await call(urls.backend, '/jobs', 'POST', idempotentBody)
  const second = await call(urls.backend, '/jobs', 'POST', idempotentBody)
  assert.equal(first.id, second.id)
  const providerRequests = await (await fetch(`http://127.0.0.1:${modelPort}/test/requests`)).json()
  const toolResults = providerRequests.flatMap((r) => r.messages.filter((m) => m.role === 'tool'))
  assert.ok(toolResults.length > 0)
  for (const result of toolResults) {
    const receipt = JSON.parse(result.content)
    assert.deepEqual(Object.keys(receipt).sort(), ['created', 'jobId'])
  }
  // Restart the backend against the same SQLite file: tasks and runs must survive.
  backendProcess.kill(); await onceExit(backendProcess)
  backendProcess = launch('backend-restarted', path.join(root, 'backend/target/debug/ebb-backend' + exe), [], { EBB_PORT: String(backendPort), EBB_DB: path.join(temporary, 'test.sqlite') })
  await waitFor(async () => (await fetch(urls.backend + '/health')).ok, 'backend restart')
  assert.equal((await call(urls.backend, `/jobs/${workflow.id}`)).timezone, 'Asia/Tehran')
  assert.equal((await call(urls.backend, `/jobs/${workflow.id}/runs`))[0].status, 'succeeded')
  await call(urls.backend, `/jobs/${callJob.id}`, 'DELETE')
  assert.ok(!(await call(urls.backend, '/jobs')).some((j) => j.id === callJob.id))
  assert.deepEqual(errors, [])
  console.log('Verified schedule form, timezone, pause/resume, agent calls, workflows, one-time cron execution, run chats, live chat cards, provider receipt isolation, persistence and deletion.')
  console.log(`Screenshots: ${screenshotDir}`)
} catch (error) {
  console.error(logs.join('').slice(-15000))
  throw error
} finally {
  await browser?.close()
  await vite?.close()
  for (const child of children) child.kill()
}
async function onceExit(child) { if (child.exitCode === null) await once(child, 'exit') }
