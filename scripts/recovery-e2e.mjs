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
    configFile: false, root, cacheDir: path.join(root, "out/recovery-verification/vite-cache"),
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
  const chatPosts = []
  page.on('request', (request) => { if (request.method() === 'POST' && request.url().endsWith('/api/chat')) chatPosts.push(request.postDataJSON()) })
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/integration`)
  await page.getByRole('button', { name: 'Select reasoning effort', exact: true }).click()
  await page.getByRole('button', { name: 'Choose model', exact: true }).waitFor()
  assert.match(await page.getByRole('button', { name: 'Choose model', exact: true }).innerText(), /mock-agent/)
  await page.keyboard.press('Escape')
  await page.getByText('No changes in the last turn', { exact: true }).waitFor()
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  const screenshotDir = path.join(root, 'out/recovery-verification')
  await mkdir(screenshotDir, { recursive: true })
  for (const [mode, prompt, category] of [
    ['chat', '[[empty]] no final answer', 'protocol'],
    ['chat', '[[output-limit]] token limit', 'limit'],
    ['agent', '[[fail:401:999]] durable authentication failure', 'authentication'],
    ['agent', '[[output-limit]] durable output limit', 'limit'],
  ]) {
    await page.evaluate(async (selected) => (await import('/src/renderer/src/features/chat/chat-store.ts')).useChatPrefs.getState().setMode(selected), mode)
    const prior = await page.evaluate(async () => Object.keys((await import('/src/renderer/src/features/chat/recovery.tsx')).useRecovery.getState().records).length)
    await composer.fill(prompt); await composer.press('Enter')
    let state
    await waitFor(async () => {
      const records = await page.evaluate(async () => Object.values((await import('/src/renderer/src/features/chat/recovery.tsx')).useRecovery.getState().records))
      state = records.at(-1)
      return records.length > prior && state?.phase === 'failed'
    }, 'terminal run error')
    console.log(`Verified ${mode} failure: ${state.failure.category}`)
    assert.equal(state.failure.category, category)
    await page.getByRole('alert').last().waitFor()
    assert.equal(await page.locator('[data-slot="chat-recovery-notice"]').count(), 0)
    await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
  }
  for (const mode of ['chat', 'agent']) {
    await page.evaluate(async (selected) => (await import('/src/renderer/src/features/chat/chat-store.ts')).useChatPrefs.getState().setMode(selected), mode)
    const executionFile = `retry-${mode}.txt`
    const command = process.platform === 'win32' ? `echo once>>${executionFile}` : `echo once >> ${executionFile}`
    const prompt = `[[tool:run_command ${JSON.stringify({ command, shell: process.platform === 'win32' ? 'cmd' : 'bash' })}]] [[fail-after-tool:401:2]] Retry ${mode} in place`
    await composer.fill(prompt); await composer.press('Enter')
    const failed = async () => {
      const states = await page.evaluate(async () => Object.values((await import('/src/renderer/src/features/chat/recovery.tsx')).useRecovery.getState().records))
      return states.at(-1)?.phase === 'failed'
    }
    await waitFor(failed, `${mode} failure after tool progress`)
    await page.getByRole('button', { name: 'Retry', exact: true }).last().waitFor()
    await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
    const originalRequest = chatPosts.at(-1)
    const assistantCount = await page.locator('[data-slot="aui_assistant-message-root"]').count()
    let assistantId
    for (let retry = 0; retry < 2; retry++) {
      const postCount = chatPosts.length
      await page.getByRole('button', { name: 'Retry', exact: true }).last().click()
      await waitFor(async () => chatPosts.length > postCount, `${mode} retry POST`)
      const request = chatPosts.at(-1)
      assert.equal(request.trigger, 'submit-message')
      assert.equal(request.messages.filter((m) => m.role === 'user').length, originalRequest.messages.filter((m) => m.role === 'user').length)
      const assistant = request.messages.at(-1)
      assert.equal(assistant.role, 'assistant')
      assert.equal(request.retryMessageId, assistant.id)
      assistantId ??= assistant.id
      assert.equal(assistant.id, assistantId)
      assert.ok(assistant.parts.some((part) => part.type === 'tool-run_command' && part.state === 'output-available'))
      if (retry === 0) await waitFor(failed, `${mode} retry fails in place`)
      else await page.getByText('The tool finished. You can review saved file edits in the Changes pane.', { exact: true }).last().waitFor()
      await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
      assert.equal(await page.locator('[data-slot="aui_assistant-message-root"]').count(), assistantCount)
      assert.equal(await page.locator('.aui-branch-picker-root').filter({ hasText: '2 / 2' }).count(), 0)
    }
    assert.equal((await readFile(path.join(projectPath, executionFile), 'utf8')).trim(), 'once', 'Retry must not execute the completed command twice')
    const thread = (await call(urls.backend, '/threads')).find((row) => row.project_id === project.id)
    await waitFor(async () => {
      const saved = await call(urls.backend, `/threads/${thread.id}/messages`)
      return saved.filter((row) => row.id === assistantId).length === 1 && JSON.stringify(saved.find((row) => row.id === assistantId)).includes('The tool finished.')
    }, `${mode} continued response saved under its original message ID`)
    console.log(`Verified ${mode}: repeated Retry keeps one response and executes its command once`)
  }
  // An interrupted provider stream now stays active until stopped.
  await page.evaluate(async () => (await import('/src/renderer/src/features/chat/chat-store.ts')).useChatPrefs.getState().setMode('chat'))
  await composer.fill('[[truncate]] connection ends early'); await composer.press('Enter')
  const recoveryCard = page.locator('[data-slot="chat-recovery-notice"]')
  await recoveryCard.waitFor()
  assert.match(await recoveryCard.innerText(), /Reconnecting/)
  await page.getByRole('button', { name: 'Stop generating', exact: true }).click()
  await page.getByText('Run cancelled. Completed actions are retained.', { exact: true }).waitFor()
  console.log('Verified truncated provider output retries until Stop')
  await page.screenshot({ path: path.join(screenshotDir, 'failure.png') })
  await composer.fill('Healthy after interrupted responses'); await composer.press('Enter')
  await page.getByText('Echo: Healthy after interrupted responses', { exact: true }).waitFor()
  assert.deepEqual(errors.filter((error) => !error.includes('Failed to fetch')), [])
  console.log('PASS: explicit UI failures and a healthy continuation after interruptions.')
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
