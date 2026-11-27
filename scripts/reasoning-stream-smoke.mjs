import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
let output
const emit = (chunk) => output.write(`data: ${JSON.stringify(chunk)}\n\n`)
const server = await createServer({ configFile: false, root, cacheDir: path.join(root, 'out/reasoning-stream/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
  name: 'stream-preview', configureServer(server) {
    server.middlewares.use('/health', (_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('{}') })
    server.middlewares.use('/api/chat/recovery', (_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end('null') })
    server.middlewares.use('/api/chat', (req, res) => {
      req.resume()
      output = res
      res.setHeader('Content-Type', 'text/event-stream')
      res.setHeader('x-vercel-ai-ui-message-stream', 'v1')
      emit({ type: 'start', messageId: 'live-reasoning' })
      emit({ type: 'start-step' })
    })
    server.middlewares.use('/stream-preview', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html')
      res.end(await server.transformIndexHtml('/stream-preview', '<html><body><div id="root"></div><script type="module" src="/scripts/fixtures/reasoning-stream.tsx"></script></body></html>'))
    })
  }
}], server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 1050, height: 850 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/stream-preview`)
  await page.waitForLoadState('networkidle')
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  await composer.fill('What is 17 times 23?')
  const opened = page.waitForResponse((response) => response.url().endsWith('/api/chat'))
  await composer.press('Enter')
  await opened
  assert.ok(output, 'Chat request was opened')
  await page.locator('[data-slot="provider-waiting"]').waitFor({ state: 'visible', timeout: 5000 })
  emit({ type: 'reasoning-start', id: 'r' })
  emit({ type: 'reasoning-delta', id: 'r', delta: 'First live reasoning token.' })
  await page.getByText('First live reasoning token.', { exact: true }).waitFor({ state: 'visible', timeout: 5000 })
  assert.equal(output.writableEnded, false, 'Reasoning must be visible before stream finishes')
  emit({ type: 'reasoning-delta', id: 'r', delta: ' Second live token.' })
  await page.getByText('First live reasoning token. Second live token.', { exact: true }).waitFor({ state: 'visible', timeout: 5000 })
  await mkdir(path.join(root, 'out/reasoning-stream'), { recursive: true })
  await page.screenshot({ path: path.join(root, 'out/reasoning-stream/live.png') })
  emit({ type: 'reasoning-end', id: 'r' })
  emit({ type: 'text-start', id: 't' })
  emit({ type: 'text-delta', id: 't', delta: 'The answer is ' })
  await page.getByText('The answer is', { exact: true }).waitFor({ state: 'visible', timeout: 5000 })
  emit({ type: 'text-delta', id: 't', delta: '391.' })
  emit({ type: 'text-end', id: 't' })
  emit({ type: 'finish-step' })
  emit({ type: 'finish', finishReason: 'stop' })
  output.end('data: [DONE]\n\n')
  await page.getByText('The answer is 391.', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS: reasoning tokens and answer tokens render while response remains open.')
} finally {
  output?.end()
  await browser?.close()
  await server.close()
}
