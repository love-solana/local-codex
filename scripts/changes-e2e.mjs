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
    configFile: false, root, cacheDir: path.join(root, "out/changes-verification/vite-cache"),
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
  // Both approval choices update the saved policy used by the production transport.
  await page.getByRole('button', { name: 'Action approval settings', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Ask for approval', exact: true }).click()
  assert.equal(await page.evaluate(async () => (await import('/src/renderer/src/features/chat/chat-store.ts')).useChatPrefs.getState().autoApprove), false)
  await page.getByRole('button', { name: 'Action approval settings', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Approve for me', exact: true }).click()
  assert.equal(await page.evaluate(async () => (await import('/src/renderer/src/features/chat/chat-store.ts')).useChatPrefs.getState().autoApprove), true)
  await page.getByRole('button', { name: 'Toggle chat sidebar', exact: true }).click()
  await page.locator('[data-slot="chat-sidebar-host"] aside').waitFor()
  const splitWidth = (await page.locator('[data-slot="chat-pane"]').boundingBox()).width
  await page.getByPlaceholder('Ask anything, or tell the agent what to do').fill('Draft survives full view')
  await page.getByRole('button', { name: 'Enter full view', exact: true }).click()
  assert.equal(await page.locator('[data-slot="chat-pane"]').isVisible(), false)
  assert.equal(await page.locator('[data-slot="chat-sidebar-host"] aside').isVisible(), true)
  const fullHeader = await page.locator('[data-slot="workspace-tabs-header"]').boundingBox()
  assert.ok(fullHeader.width > 1200, 'Full view takes the remaining width alongside the chat sidebar')
  await page.getByRole('button', { name: 'Hide changed files', exact: true }).click()
  await page.getByRole('button', { name: 'Show changed files', exact: true }).click()
  await page.getByRole('button', { name: 'Exit full view', exact: true }).click()
  assert.ok(Math.abs((await page.locator('[data-slot="chat-pane"]').boundingBox()).width - splitWidth) < 2)
  assert.equal(await page.getByPlaceholder('Ask anything, or tell the agent what to do').inputValue(), 'Draft survives full view')
  await page.getByPlaceholder('Ask anything, or tell the agent what to do').fill('')
  await page.getByRole('button', { name: 'Toggle chat sidebar', exact: true }).click()
  await page.getByRole('button', { name: 'Hide workspace', exact: true }).click()
  assert.equal(await page.getByRole('combobox', { name: 'Review scope' }).isVisible(), false)
  await page.getByRole('button', { name: 'Show workspace', exact: true }).click()
  await page.getByRole('combobox', { name: 'Review scope' }).waitFor()
  const send = async (name, args) => {
    const input = page.getByPlaceholder('Ask anything, or tell the agent what to do')
    await input.fill(`[[tool:${name} ${JSON.stringify(args)}]]`)
    await input.press('Enter')
    await waitFor(async () => (await page.getByRole('button', { name: 'Send message', exact: true }).count()) > 0, `finished ${name}`)
    console.log(`Chat completed: ${name}`)
  }
  await page.getByRole('button', { name: 'Action approval settings', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Ask for approval', exact: true }).waitFor()
  await page.screenshot({ path: path.join(root, 'out/tool-ui-verification/approval-menu.png'), animations: 'disabled' })
  await page.getByRole('menuitem', { name: 'Ask for approval', exact: true }).click()
  const approvalInput = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  await approvalInput.fill('[[tool:write_file {"path":"ui-approved.txt","content":"approved through the real composer"}]]')
  await approvalInput.press('Enter')
  await page.getByRole('button', { name: 'Allow', exact: true }).waitFor()
  assert.equal(await stat(path.join(projectPath, 'ui-approved.txt')).catch(() => null), null)
  await page.getByRole('button', { name: 'Allow', exact: true }).click()
  await waitFor(async () => (await page.getByRole('button', { name: 'Send message', exact: true }).count()) > 0, 'approved write completed')
  assert.equal(await readFile(path.join(projectPath, 'ui-approved.txt'), 'utf8'), 'approved through the real composer')
  await page.getByRole('button', { name: 'Action approval settings', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Approve for me', exact: true }).click()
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
  const pickerBounds = await page.getByRole('button', { name: 'Select reasoning effort', exact: true }).boundingBox()
  assert.ok(pickerBounds && pickerBounds.y + pickerBounds.height <= 1000, 'Production model selector is visible in the composer')
  const screenshotDir = path.join(root, 'out/tool-ui-verification')
  await mkdir(screenshotDir, { recursive: true })
  await page.screenshot({ path: path.join(screenshotDir, 'production-chat-integration.png'), animations: 'disabled' })
  const messageCount = await page.locator('[data-role="user"]').count()
  await page.getByRole('button', { name: 'Toggle chat sidebar', exact: true }).click()
  await page.getByRole('button', { name: 'Enter full view', exact: true }).click()
  await page.screenshot({ path: path.join(screenshotDir, 'workspace-full-view.png'), animations: 'disabled' })
  await page.locator('[data-slot="chat-sidebar-host"] button[data-thread-link]').filter({ hasText: 'Mock Conversation Title' }).first().click()
  await page.getByRole('button', { name: 'Enter full view', exact: true }).waitFor()
  assert.equal(await page.locator('[data-slot="chat-pane"]').isVisible(), true, 'Choosing a chat exits full view')
  await page.getByRole('button', { name: 'Enter full view', exact: true }).click()
  await page.getByRole('button', { name: 'Toggle chat sidebar', exact: true }).click()
  assert.equal(await page.locator('[data-slot="chat-sidebar-host"] aside').count(), 0)
  await page.getByRole('button', { name: 'Hide workspace', exact: true }).click()
  assert.equal(await page.locator('[data-slot="chat-pane"]').isVisible(), true)
  await page.getByRole('button', { name: 'Show workspace', exact: true }).click()
  await page.getByRole('button', { name: 'Enter full view', exact: true }).waitFor()
  assert.equal(await page.locator('[data-role="user"]').count(), messageCount, 'Full view must keep the active conversation mounted')
  // External filesystem changes are picked up by polling, with no chat render.
  await page.getByRole('combobox', { name: 'Review scope' }).selectOption('history')
  await writeFile(path.join(projectPath, 'external.txt'), 'from external editor\n')
  await page.getByRole('button', { name: /external.txt.*\+1/ }).waitFor()
  await send('run_command', { command: process.platform === 'win32' ? "Set-Content -LiteralPath 'shell.txt' -Value 'shell edit'" : "printf 'shell edit\\n' > shell.txt" })
  await waitFor(async () => (await call(urls.agent, `/api/projects/${project.id}/changes`)).entries.some((e) => e.path === 'shell.txt'), 'shell write recorded')
  // Both Agent and Chat use the same tracked tool implementation.
  const durable = await call(urls.agent, '/api/chat', 'POST', { mode: 'agent', autoApprove: true, projectId: project.id, providerId: provider.id, modelId: 'mock-agent', messages: [{ id: 'durable-user', role: 'user', parts: [{ type: 'text', text: '[[tool:write_file {"path":"agent-mode.txt","content":"durable edit"}]]' }] }] })
  assert.ok(!durable.includes('"type":"tool-output-error"'), durable.slice(-1000))
  assert.equal(await readFile(path.join(projectPath, 'agent-mode.txt'), 'utf8'), 'durable edit')
  const safeRetry = await call(urls.agent, '/api/chat', 'POST', { mode: 'agent', autoApprove: true, projectId: project.id, providerId: provider.id, modelId: 'mock-agent', requestId: 'safe-tool-retry', messages: [{ id: 'safe-tool-user', role: 'user', parts: [{ type: 'text', text: '[[tool:write_file {"path":"once.txt","content":"execute once"}]] [[fail-after-tool:503:2]]' }] }] })
  const safeEvents = safeRetry.split('\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6)))
  assert.equal(safeEvents.filter((event) => event.type === 'tool-input-available' && event.toolName === 'write_file').length, 1, 'Provider retries must not replay a completed file tool')
  assert.equal(await readFile(path.join(projectPath, 'once.txt'), 'utf8'), 'execute once')
  // Durable agent failures must produce error chunks rather than a false finish.
  for (const [requestId, prompt, expected] of [
    ['durable-auth-failure', '[[fail:401:999]] durable auth', /authentication/],
    ['durable-output-limit', '[[output-limit]] durable limit', /limit/],
  ]) {
    const failedRun = await call(urls.agent, '/api/chat', 'POST', { mode: 'agent', autoApprove: true, projectId: project.id, providerId: provider.id, modelId: 'mock-agent', requestId, messages: [{ id: requestId + '-user', role: 'user', parts: [{ type: 'text', text: prompt }] }] })
    const chunks = failedRun.split('\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6)))
    assert.ok(chunks.some((chunk) => chunk.type === 'error' && expected.test(chunk.errorText)), failedRun)
    assert.equal(chunks.some((chunk) => chunk.type === 'finish'), false)
    assert.equal((await call(urls.agent, '/api/chat/recovery/' + requestId)).phase, 'failed')
  }
  // Provider recovery is observable in the production UI, without replaying tools.
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  await composer.fill('[[fail:503:2]] recover temporarily')
  await composer.press('Enter')
  await page.getByText('Reconnecting 1/5', { exact: true }).waitFor()
  assert.equal(await page.locator('header [data-slot="chat-recovery-notice"]').count(), 0)
  assert.equal(await page.locator('[data-slot="aui_thread-viewport"] [data-slot="chat-recovery-notice"]').count(), 1)
  await page.getByText('Echo: [[fail:503:2]] recover temporarily', { exact: true }).waitFor()
  const attempts = await (await fetch(`http://127.0.0.1:${modelPort}/test/stats`)).json()
  assert.equal(attempts['[[fail:503:2]] recover temporarily'], 3)
  await composer.fill('[[fail:401:999]] authentication test')
  await composer.press('Enter')
  await page.getByText('Provider authentication failed · HTTP 401', { exact: true }).waitFor()
  await page.getByText('Error details', { exact: true }).click()
  await page.getByText('Scripted provider failure HTTP 401', { exact: false }).first().waitFor()
  await page.locator('.aui-message-error-root').last().getByRole('button', { name: 'Retry', exact: true }).waitFor()
  await page.screenshot({ path: path.join(screenshotDir, 'managed-provider-error.png'), animations: 'disabled' })
  await composer.fill('[[fail:503:6]] exhaust retries')
  await composer.press('Enter')
  await page.getByText('All 5 retries failed.', { exact: true }).waitFor({ timeout: 45000 })
  const exhausted = await (await fetch(`http://127.0.0.1:${modelPort}/test/stats`)).json()
  assert.equal(exhausted['[[fail:503:6]] exhaust retries'], 6)
  const userMessages = await page.locator('[data-role="user"]').count()
  await page.locator('.aui-message-error-root').last().getByRole('button', { name: 'Retry', exact: true }).click()
  await page.getByText('Echo: [[fail:503:6]] exhaust retries', { exact: true }).waitFor()
  assert.equal(await page.locator('[data-role="user"]').count(), userMessages, 'Manual retry must not append a user message')
  assert.equal(await page.getByText(/Continue from the completed work\. Inspect the existing files/).count(), 0)
  const afterManual = await (await fetch(`http://127.0.0.1:${modelPort}/test/stats`)).json()
  assert.equal(afterManual['[[fail:503:6]] exhaust retries'], 7)
  const manualResponse = await fetch(urls.agent + '/api/chat', { method: 'POST', signal: AbortSignal.timeout(30000), headers: { Authorization: `Bearer ${ui}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'chat', providerId: provider.id, modelId: 'mock-agent', requestId: 'manual-limit-check', metadata: { custom: { manualRetry: true } }, messages: [{ id: 'manual-limit-user', role: 'user', parts: [{ type: 'text', text: '[[fail:503:999]] manual single attempt' }] }] }) })
  await manualResponse.text()
  assert.equal((await call(urls.agent, '/api/chat/recovery/manual-limit-check')).maxRetries, 0)
  assert.equal((await (await fetch(`http://127.0.0.1:${modelPort}/test/stats`)).json())['[[fail:503:999]] manual single attempt'], 1)
  await composer.fill('Healthy after failure')
  await composer.press('Enter')
  await page.getByText('Echo: Healthy after failure', { exact: true }).waitFor()
  // Reproduce silent completion and interrupted output through the real UI.
  for (const [prompt, title] of [
    ['[[empty]] no final answer', 'The response did not complete'],
    ['[[truncate]] connection ends early', 'The response did not complete'],
    ['[[output-limit]] token limit', 'The agent reached a run limit'],
  ]) {
    const prior = await page.evaluate(async () => Object.keys((await import('/src/renderer/src/features/chat/recovery.tsx')).useRecovery.getState().records).length)
    await composer.fill(prompt); await composer.press('Enter')
    await waitFor(async () => {
      const records = await page.evaluate(async () => Object.values((await import('/src/renderer/src/features/chat/recovery.tsx')).useRecovery.getState().records))
      return records.length > prior && records.at(-1)?.phase === 'failed'
    }, 'interrupted response error')
    await page.getByText(title, { exact: true }).last().waitFor()
    await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Cancel', exact: true }).count(), 0)
    assert.equal(await page.locator('[data-slot="chat-recovery-notice"]').count(), 0)
  }
  await page.screenshot({ path: path.join(screenshotDir, 'explicit-interrupted-run-error.png'), animations: 'disabled' })
  await composer.fill('Healthy after interrupted responses'); await composer.press('Enter')
  await page.getByText('Echo: Healthy after interrupted responses', { exact: true }).waitFor()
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
  await composer.fill('Reconnect after the agent restarts')
  await composer.press('Enter')
  await page.getByText('Reconnecting 1/5', { exact: true }).waitFor()
  agent = launchAgent()
  await waitFor(async () => (await fetch(urls.agent + '/health')).ok, 'agent restart')
  await page.getByText('Echo: Reconnect after the agent restarts', { exact: true }).waitFor()
  const restored = await call(urls.agent, `/api/projects/${project.id}/changes`)
  assert.deepEqual(restored.entries.map((e) => e.id), saved.entries.map((e) => e.id))
  await page.reload()
  await page.getByRole('combobox', { name: 'Review scope' }).selectOption('history')
  await page.getByRole('button', { name: /stream_images.py.*\+1/ }).first().waitFor()
  // Git scopes use actual Git state in an isolated second project.
  const gitRoot = path.join(temporary, 'git-project')
  await mkdir(path.join(gitRoot, 'src'), { recursive: true })
  const git = (...args) => execFileSync('git', ['-C', gitRoot, ...args], { windowsHide: true, encoding: 'utf8' })
  git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid')
  await writeFile(path.join(gitRoot, 'src/review.ts'), 'export const value = "initial";\n' + '// unchanged context\n'.repeat(12))
  git('add', '.'); git('commit', '-qm', 'Initial commit')
  await writeFile(path.join(gitRoot, 'src/review.ts'), 'export const value = "staged";\n' + '// unchanged context\n'.repeat(12))
  git('add', '.')
  await writeFile(path.join(gitRoot, 'src/review.ts'), 'export const value = "worktree";\n' + '// unchanged context\n'.repeat(12))
  await writeFile(path.join(gitRoot, 'src/new.ts'), 'export const added = true;\n')
  const gitProject = await call(urls.backend, '/projects', 'POST', { name: 'Git review test', path: gitRoot })
  await page.evaluate(async (id) => { const { useChatPrefs, useChatData } = await import('/src/renderer/src/features/chat/chat-store.ts'); await useChatData.getState().loadProjects(); useChatPrefs.getState().setProjectId(id); (await import('/src/renderer/src/features/workspace/store.ts')).useWorkspace.getState().openTool('changes') }, gitProject.id)
  await waitFor(async () => !(await page.getByRole('combobox', { name: 'Review scope' }).locator('option[value="staged"]').getAttribute('disabled')), 'Git scopes enabled')
  await page.getByRole('combobox', { name: 'Review scope' }).selectOption('staged')
  await page.getByRole('region', { name: 'src/review.ts diff' }).waitFor()
  assert.match(await page.getByRole('region', { name: 'src/review.ts diff' }).innerText(), /staged/)
  await page.getByRole('combobox', { name: 'Review scope' }).selectOption('unstaged')
  await page.getByRole('region', { name: 'src/review.ts diff' }).waitFor()
  assert.match(await page.getByRole('region', { name: 'src/review.ts diff' }).innerText(), /worktree/)
  await page.getByRole('combobox', { name: 'Review scope' }).selectOption('uncommitted')
  await page.getByRole('region', { name: 'src/new.ts diff' }).waitFor()
  await page.getByRole('button', { name: 'Collapse all diffs', exact: true }).click()
  assert.equal(await page.getByRole('region', { name: / diff$/ }).count(), 0)
  await page.getByRole('button', { name: 'Expand all diffs', exact: true }).click()
  await page.getByRole('region', { name: 'src/review.ts diff' }).waitFor()
  await page.screenshot({ path: path.join(screenshotDir, 'git-review-tree.png'), animations: 'disabled' })
  await page.getByRole('combobox', { name: 'Review scope' }).selectOption('committed')
  await page.getByRole('combobox', { name: 'Commit', exact: true }).waitFor()
  await page.getByRole('region', { name: 'src/review.ts diff' }).waitFor()
  assert.deepEqual(errors.filter((error) => !error.includes('Failed to fetch')), [])
  console.log('PASS: real chat tools, saved history, review tree and Git scopes, provider recovery 1/5 through exhaustion, authentication details, continued conversation, and approval gates.')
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
