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
const dataDir = path.join(root, 'out/reasoning-service', crypto.randomUUID())
await mkdir(dataDir, { recursive: true })
let providerResponse
let modelRequest
let provider
let providerOpened
let providerClosed
let providerCalls = 0
let stallTokens = false
const emit = (delta, finish_reason = null) => providerResponse.write(`data: ${JSON.stringify({ id: 'reasoning-live', object: 'chat.completion.chunk', created: 1, model: 'qwen3.8-flash-next-iq3_xxs', choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
const backend = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'qwen3.8-flash-next-iq3_xxs' }] }))
  if (req.url === '/internal/providers/test') return res.end(JSON.stringify(provider))
  if (req.url === '/internal/providers') return res.end(JSON.stringify([provider]))
  if (req.url === '/settings') return res.end('{}')
  if (req.url === '/mcp-servers') return res.end('[]')
  if (req.url === '/v1/chat/completions') {
    let body = ''
    for await (const part of req) body += part
    modelRequest = JSON.parse(body)
    providerCalls++
    if (modelRequest.stream !== true) {
      res.end(JSON.stringify({ id: 'title', object: 'chat.completion', created: 1, model: modelRequest.model, choices: [{ index: 0, message: { role: 'assistant', content: 'A Generated Chat Title' }, finish_reason: 'stop' }] }))
      return
    }
    providerResponse = res
    res.on('close', () => { if (!res.writableEnded) providerClosed?.() })
    res.setHeader('Content-Type', 'text/event-stream')
    emit({ role: 'assistant', content: '' })
    if (!stallTokens) emit({ reasoning_content: 'First provider token.' })
    providerOpened?.()
    return
  }
  res.statusCode = 404
  res.end(JSON.stringify({ error: req.url }))
})
await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
const backendUrl = `http://127.0.0.1:${backend.address().port}`
provider = { id: 'test', name: 'Test Strata', kind: 'ollama', base_url: `${backendUrl}/v1`, enabled: true, models: ['qwen3.8-flash-next-iq3_xxs'], options: {} }
const portServer = createServer()
await new Promise((resolve) => portServer.listen(0, '127.0.0.1', resolve))
const port = portServer.address().port
await new Promise((resolve) => portServer.close(resolve))
const agentUrl = `http://127.0.0.1:${port}`
const entry = process.env.EBB_TEST_AGENT_ENTRY || path.join(root, 'agent/.output/server/index.mjs')
const child = spawn(process.execPath, [entry], { cwd: dataDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
  ...process.env, PORT: String(port), HOST: '127.0.0.1', EBB_UI_TOKEN: 'test-ui', EBB_INTERNAL_TOKEN: 'test-internal', EBB_DATA_DIR: dataDir, EBB_BACKEND_URL: backendUrl,
  WORKFLOW_LOCAL_DATA_DIR: path.join(dataDir, 'workflow'), WORKFLOW_LOCAL_BASE_URL: agentUrl
} })
let logs = ''
child.stdout.on('data', (part) => { logs += part })
child.stderr.on('data', (part) => { logs += part })
const timeout = (promise, ms = 15000) => Promise.race([promise, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Timed out waiting for live stream')), ms); timer.unref() })])
let vite
let browser
try {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`${agentUrl}/health`)).ok) break } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  for (const mode of ['chat', 'agent']) {
    providerResponse = undefined
    const response = await timeout(fetch(`${agentUrl}/api/chat`, { method: 'POST', headers: { Authorization: 'Bearer test-ui', 'Content-Type': 'application/json' }, body: JSON.stringify({
      messages: [{ id: `${mode}-user`, role: 'user', parts: [{ type: 'text', text: 'What is 17 times 23?' }] }], mode, providerId: 'test', modelId: 'qwen3.8-flash-next-iq3_xxs', reasoningEffort: 'high', autoApprove: true, requestId: crypto.randomUUID()
    }) }))
    assert.equal(response.status, 200, await (response.ok ? Promise.resolve('') : response.text()))
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let received = ''
    const until = async (text) => {
      while (!received.includes(text)) {
        const next = await timeout(reader.read())
        assert.equal(next.done, false, `Stream closed before ${text}`)
        received += decoder.decode(next.value, { stream: true })
      }
    }
    await until('First provider token.')
    assert.match(received, /reasoning-delta/)
    assert.equal(providerResponse.writableEnded, false, 'First reasoning delta must arrive before provider completes')
    assert.equal(modelRequest.stream, true)
    assert.equal(modelRequest.reasoning_effort, 'high')
    emit({ reasoning_content: ' Second provider token.' })
    await until('Second provider token.')
    emit({ content: 'The answer is ' })
    await until('The answer is ')
    emit({ content: '391.' })
    emit({}, 'stop')
    providerResponse.end('data: [DONE]\n\n')
    await until('"type":"finish"')
    for (;;) { if ((await timeout(reader.read())).done) break }
    console.log(`PASS ${mode}: separate reasoning and answer deltas arrive before provider completion; effort=high.`)
  }
  for (const mode of ['chat', 'agent']) {
    for (const waiting of [false, true]) {
      stallTokens = waiting
      const opened = new Promise((resolve) => { providerOpened = resolve })
      const closed = new Promise((resolve) => { providerClosed = resolve })
      const controller = new AbortController()
      const before = providerCalls
      const response = await timeout(fetch(`${agentUrl}/api/chat`, { method: 'POST', signal: controller.signal, headers: { Authorization: 'Bearer test-ui', 'Content-Type': 'application/json' }, body: JSON.stringify({
        messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Keep thinking until I stop.' }] }], mode, providerId: 'test', modelId: 'qwen3.8-flash-next-iq3_xxs', autoApprove: true, requestId: crypto.randomUUID()
      }) }))
      await timeout(opened)
      const reader = response.body.getReader()
      if (!waiting) {
        let output = ''
        while (!output.includes('First provider token.')) {
          const part = await timeout(reader.read())
          assert.equal(part.done, false)
          output += new TextDecoder().decode(part.value)
        }
      }
      const stopped = Date.now()
      controller.abort()
      await timeout(closed, 2000)
      const elapsed = Date.now() - stopped
      assert.equal(providerResponse.writableEnded, false, 'Upstream was disconnected, not completed')
      await new Promise((resolve) => setTimeout(resolve, 1200))
      const title = await fetch(`${agentUrl}/api/threads/test-title/title`, {
        method: 'POST', headers: { Authorization: 'Bearer test-ui', 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: 'test', modelId: provider.models[0], messages: [{ role: 'user', parts: [{ type: 'text', text: 'Keep thinking until I stop.' }] }] })
      })
      assert.equal((await title.json()).title, 'Keep thinking until I stop.')
      assert.equal(providerCalls, before + 1, 'Stop and subsequent title creation must not restart inference')
      console.log(`PASS ${mode}: HTTP abort closes upstream ${waiting ? 'before first token' : 'during reasoning'} in ${elapsed} ms; no retry.`)
    }
  }
  const titleCalls = providerCalls
  const generatedTitle = await fetch(`${agentUrl}/api/threads/test-title/title`, {
    method: 'POST', headers: { Authorization: 'Bearer test-ui', 'Content-Type': 'application/json' },
    body: JSON.stringify({ completed: true, providerId: 'test', modelId: provider.models[0], messages: [
      { role: 'user', parts: [{ type: 'text', text: 'Explain arithmetic' }] },
      { role: 'assistant', parts: [{ type: 'text', text: 'Arithmetic uses numbers.' }] }
    ] })
  })
  assert.equal((await generatedTitle.json()).title, 'A Generated Chat Title')
  assert.equal(providerCalls, titleCalls + 1)
  console.log('PASS title: finished response generates a title through the provider.')
  if (process.argv.includes('--browser')) {
    vite = await createViteServer({ configFile: false, root, cacheDir: path.join(root, 'out/stop-e2e/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
      name: 'stop-preview', configureServer(server) {
        server.middlewares.use('/stop-preview', async (_req, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(await server.transformIndexHtml('/stop-preview', '<html><body><div id="root"></div><script type="module" src="/scripts/fixtures/reasoning-stream.tsx"></script></body></html>'))
        })
      }
    }], server: { host: '127.0.0.1', port: 0 } })
    await vite.listen()
    browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
    const page = await browser.newPage({ viewport: { width: 1050, height: 850 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    for (const mode of ['chat', 'agent']) {
      for (const waiting of [false, true]) {
        stallTokens = waiting
        const closed = new Promise((resolve) => { providerClosed = resolve })
        const opened = new Promise((resolve) => { providerOpened = resolve })
        const before = providerCalls
        const query = new URLSearchParams({ agentUrl, providerId: 'test', token: 'test-ui', mode })
        await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/stop-preview?${query}`)
        await page.waitForLoadState('networkidle')
        const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
        await composer.fill('Keep thinking until I press Stop.')
        await composer.press('Enter')
        await timeout(opened)
        if (!waiting) await page.getByText('First provider token.', { exact: true }).waitFor()
        await page.getByRole('button', { name: /Cancel|Stop/ }).last().click()
        await timeout(closed, 2000)
        await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
        assert.equal(providerCalls, before + 1)
        console.log(`PASS ${mode}: actual composer Stop disconnects upstream ${waiting ? 'before first token' : 'during reasoning'}.`)
      }
    }
    assert.deepEqual(errors.filter((error) => !error.includes('abort') && !error.includes('BodyStreamBuffer')), [])
  }
} catch (error) {
  console.error(logs.slice(-5000))
  throw error
} finally {
  await browser?.close()
  await vite?.close()
  providerResponse?.end()
  if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill(); await exited }
  backend.closeAllConnections()
  await new Promise((resolve) => backend.close(resolve))
}
