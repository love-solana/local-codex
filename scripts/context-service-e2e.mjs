import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createServer as createViteServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const dataDir = path.join(root, 'out/context-e2e', crypto.randomUUID())
await mkdir(dataDir, { recursive: true })
let backendUrl
let releaseSummary
let summaryStarted
let gate = false
let summaryCalls = 0
let probeCalls = 0
let rejected = 0
let mainCalls = 0
const backend = createServer(async (req, res) => {
  const json = (value, status = 200) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
  if (req.url === '/v1/models') return json({ data: [{ id: 'qwen3.8-flash-next-iq3_xxs', context_length: 16384 }] })
  if (req.url === '/internal/providers/test') return json({ id: 'test', name: 'Test', kind: 'ollama', base_url: `${backendUrl}/v1`, enabled: true, models: ['qwen3.8-flash-next-iq3_xxs'], options: {} })
  if (req.url === '/settings') return json({})
  if (req.url === '/mcp-servers') return json([])
  if (req.url === '/probe') { probeCalls++; return json({ written: 'main.go', build: 'passed' }) }
  if (req.url !== '/v1/chat/completions') return json({ error: req.url }, 404)
  let body = ''; for await (const part of req) body += part
  const input = JSON.parse(body)
  const serialized = JSON.stringify(input.messages)
  const summarizing = serialized.includes('Summarize conversation history for another assistant')
  const compacted = serialized.includes('Earlier conversation summary (historical context')
  const toolRound = serialized.includes('TOOL_ROUND')
  const hasTool = input.messages.some((message) => message.role === 'tool')
  if (!summarizing) mainCalls++
  if (!summarizing && !compacted && (serialized.includes('REACTIVE') || toolRound && hasTool)) { rejected++; return json({ error: { message: 'maximum context length exceeded', code: 'context_length_exceeded' } }, 400) }
  res.setHeader('Content-Type', 'text/event-stream')
  const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: crypto.randomUUID(), object: 'chat.completion.chunk', model: input.model, created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  emit({ role: 'assistant', content: '' })
  if (summarizing) {
    summaryCalls++
    const finish = () => { emit({ content: 'User is building GPU project. main.go already written; backend build passed. Probe checked once, with completed tool results. Do not repeat completed actions. Continue frontend work.' }); emit({}, 'stop'); res.end('data: [DONE]\n\n') }
    if (gate) { gate = false; releaseSummary = finish; summaryStarted?.() }
    else finish()
    return
  }
  if (toolRound && !compacted && !hasTool) {
    emit({ tool_calls: [{ index: 0, id: 'one-probe', type: 'function', function: { name: 'web_fetch', arguments: JSON.stringify({ url: `${backendUrl}/probe` }) } }] })
    emit({}, 'tool_calls'); res.end('data: [DONE]\n\n'); return
  }
  emit({ content: 'Continued after compaction.' }); emit({}, 'stop'); res.end('data: [DONE]\n\n')
})
await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
backendUrl = `http://127.0.0.1:${backend.address().port}`
const portServer = createServer()
await new Promise((resolve) => portServer.listen(0, '127.0.0.1', resolve))
const port = portServer.address().port
await new Promise((resolve) => portServer.close(resolve))
const agentUrl = `http://127.0.0.1:${port}`
const child = spawn(process.execPath, [process.env.EBB_TEST_AGENT_ENTRY || path.join(root, 'agent/.output/server/index.mjs')], { cwd: dataDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), EBB_BACKEND_URL: backendUrl, EBB_DATA_DIR: dataDir, EBB_UI_TOKEN: 'test-ui', EBB_INTERNAL_TOKEN: 'test-internal', WORKFLOW_LOCAL_DATA_DIR: path.join(dataDir, 'workflow'), WORKFLOW_LOCAL_BASE_URL: agentUrl } })
let logs = ''; child.stdout.on('data', (part) => { logs += part }); child.stderr.on('data', (part) => { logs += part })
let vite; let browser; let page; let lastSse = ''
const bounded = (promise) => Promise.race([promise, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Context test timed out')), 20000); timer.unref() })])
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${agentUrl}/health`)).ok) break } catch {} await new Promise((resolve) => setTimeout(resolve, 100)) }
  vite = await createViteServer({ configFile: false, root, cacheDir: path.join(root, 'out/context-e2e/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), { name: 'context-preview', configureServer(server) {
    server.middlewares.use('/context-preview', async (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/context-preview', '<html><body><div id="root"></div><script type="module" src="/scripts/fixtures/reasoning-stream.tsx"></script></body></html>')) })
  } }], server: { host: '127.0.0.1', port: 0 } })
  await vite.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
  page.on('response', (response) => { if (response.url().endsWith('/api/chat')) void response.text().then((text) => { lastSse = text }).catch(() => {}) })
  const errors = []; page.on('pageerror', (error) => errors.push(error.message))
  for (const mode of ['chat', 'agent']) {
    for (const scenario of ['PROACTIVE', 'REACTIVE', 'TOOL_ROUND']) {
      gate = true
      const started = new Promise((resolve) => { summaryStarted = resolve })
      const beforeSummary = summaryCalls; const beforeProbe = probeCalls; const beforeRejected = rejected
      const query = new URLSearchParams({ agentUrl, token: 'test-ui', providerId: 'test', mode, context: scenario === 'PROACTIVE' ? 'large' : 'small', threadId: `${mode}-${scenario}` })
      await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/context-preview?${query}`)
      await page.waitForLoadState('networkidle')
      const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
      await composer.fill(`${scenario}: continue the project without repeating completed work.`); await composer.press('Enter')
      await bounded(started)
      await page.getByText('Compacting context · This can take a few minutes', { exact: true }).first().waitFor({ state: 'visible', timeout: 10000 })
      assert.equal(await page.getByRole('alert').count(), 0)
      if (mode === 'agent' && scenario === 'REACTIVE') await page.screenshot({ path: path.join(dataDir, 'compacting.png') })
      releaseSummary()
      await page.getByText('Continued after compaction.', { exact: true }).waitFor({ timeout: 20000 })
      await page.getByText('Context automatically compacted', { exact: true }).first().waitFor()
      await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
      await page.getByText(/^Worked for /).waitFor()
      assert.equal(await page.getByRole('alert').count(), 0)
      assert.ok(summaryCalls > beforeSummary)
      assert.equal(rejected - beforeRejected, scenario === 'PROACTIVE' ? 0 : 1)
      assert.equal(probeCalls - beforeProbe, scenario === 'TOOL_ROUND' ? 1 : 0, 'Completed tool must not be executed twice')
      console.log(`PASS ${mode} ${scenario}: compacted, continued, grey notice persisted, no context error shown; completed tools not replayed.`)
    }
  }
  assert.deepEqual(errors, [])
  console.log(`Context checkpoints: ${dataDir}; summaries=${summaryCalls}; main calls=${mainCalls}`)
} catch (error) {
  await page?.screenshot({ path: path.join(dataDir, 'failure.png') }).catch(() => {})
  console.error(logs.slice(-6000)); console.error(lastSse.slice(0, 9000)); throw error
} finally {
  releaseSummary?.()
  await browser?.close(); await vite?.close()
  if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited }
  backend.closeAllConnections(); await new Promise((resolve) => backend.close(resolve))
}
