import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const now = Date.now()
const rows = [
  { id: 'recent', title: 'Recent chat', status: 'regular', project_id: null, mode: 'chat', created_at: new Date(now - 3600000).toISOString(), updated_at: new Date(now - 3600000).toISOString() },
  { id: 'older', title: 'Older chat', status: 'regular', project_id: null, mode: 'chat', created_at: new Date(now - 7200000).toISOString(), updated_at: new Date(now - 7200000).toISOString() }
]
const messages = new Map()
const requests = []
const streams = new Set()
let stopped = 0
const recovery = { phase: 'retrying', attempt: 8, maxRetries: -1, retryAt: Date.now() + 120000, requestId: 'preview', failure: { category: 'network', title: 'Connection interrupted', message: 'Cannot connect to API: other side closed', action: 'Reconnecting automatically', retryable: true } }
const readBody = async (req) => { let text = ''; for await (const part of req) text += part; return text ? JSON.parse(text) : {} }
const server = await createServer({ configFile: false, root, cacheDir: path.join(root, 'out/recovery-ui/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
  name: 'metadata-test', configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, 'http://test').pathname
      const json = (value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
      if (url === '/health') return json({ ok: true })
      if (url.startsWith('/api/chat/recovery/')) return json(requests.length ? { ...recovery, requestId: requests.at(-1).requestId } : null)
      if (url.startsWith('/api/chat/requests/') && req.method === 'DELETE') { stopped++; for (const stream of streams) stream.end(); return json({ stopped: true }) }
      if (url === '/threads') {
        if (req.method === 'POST') {
          const body = await readBody(req)
          const row = { id: `new-${rows.length}`, title: null, status: 'regular', project_id: body.project_id, mode: body.mode, created_at: new Date().toISOString(), updated_at: new Date().toISOString() }
          rows.push(row)
          return json(row)
        }
        return json([...rows].sort((a, b) => b.updated_at.localeCompare(a.updated_at)))
      }
      const thread = url.match(/^\/threads\/([^/]+)(?:\/messages(?:\/([^/]+))?)?$/)
      if (thread) {
        const row = rows.find((r) => r.id === thread[1])
        if (!row) { res.statusCode = 404; return json({ error: 'Missing chat' }) }
        if (url.includes('/messages')) {
          if (req.method === 'GET') return json(messages.get(row.id) ?? [])
          const body = await readBody(req)
          const list = messages.get(row.id) ?? []
          const id = thread[2] ?? body.id
          const index = list.findIndex((m) => m.id === id)
          const message = { ...body, id, created_at: list[index]?.created_at ?? '2026-11-30T09:15:00.000Z' }
          if (index < 0) list.push(message); else list[index] = { ...list[index], ...message }
          messages.set(row.id, list)
          row.updated_at = new Date().toISOString()
          return json(message)
        }
        if (req.method === 'PATCH') Object.assign(row, await readBody(req))
        return json(row)
      }
      if (/^\/api\/threads\/[^/]+\/title$/.test(url)) {
        const row = rows.find((r) => r.id === url.split('/')[3])
        row.title = row.project_id ? 'Project conversation' : 'Personal conversation'
        return json({ title: row.title })
      }
      if (url === '/api/chat') {
        const body = await readBody(req)
        requests.push(body)
        res.setHeader('Content-Type', 'text/event-stream')
        res.setHeader('x-vercel-ai-ui-message-stream', 'v1')
        streams.add(res)
        res.on('close', () => streams.delete(res))
        for (const chunk of [{ type: 'start', messageId: crypto.randomUUID() }, { type: 'start-step' }, { type: 'reasoning-start', id: 'r' }, { type: 'reasoning-delta', id: 'r', delta: 'Inspecting the project.' }]) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
        return
      }
      if (url === '/metadata-preview') {
        res.setHeader('Content-Type', 'text/html')
        return res.end(await server.transformIndexHtml(url, '<html><body><div id="root"></div><script type="module" src="/scripts/fixtures/chat-metadata.tsx"></script></body></html>'))
      }
      next()
    })
  }
}], server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/metadata-preview`)
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  await composer.fill('Continue working after a network interruption'); await composer.press('Enter')
  const card = page.locator('[data-slot="chat-recovery-notice"]')
  await card.waitFor()
  assert.match(await card.innerText(), /Attempt 8/)
  assert.match(await card.innerText(), /Reconnecting in \d+s/)
  await mkdir(path.join(root, 'out/recovery-ui'), { recursive: true })
  await page.screenshot({ path: path.join(root, 'out/recovery-ui/desktop.png') })
  await page.setViewportSize({ width: 500, height: 820 })
  await page.screenshot({ path: path.join(root, 'out/recovery-ui/narrow.png') })
  assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height <= 36))
  assert.equal(await card.getByRole('button').count(), 0)
  await page.getByRole('button', { name: 'Stop generating', exact: true }).click()
  await card.waitFor({ state: 'detached' })
  await page.getByText('Run cancelled. Completed actions are retained.', { exact: true }).waitFor()
  await page.waitForFunction(() => true)
  assert.equal(stopped, 1)
  assert.deepEqual(errors, [])
  console.log('PASS: single-line recovery, narrow layout and composer Stop cancellation.')
} finally {
  for (const stream of streams) stream.end()
  await browser?.close()
  await server.close()
}
