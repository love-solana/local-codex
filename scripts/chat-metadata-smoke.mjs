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
const readBody = async (req) => { let text = ''; for await (const part of req) text += part; return text ? JSON.parse(text) : {} }
const server = await createServer({ configFile: false, root, cacheDir: path.join(root, 'out/chat-metadata/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
  name: 'metadata-test', configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, 'http://test').pathname
      const json = (value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
      if (url === '/health') return json({ ok: true })
      if (url.startsWith('/api/chat/recovery/')) return json(null)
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
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/metadata-preview`)
  await page.waitForLoadState('networkidle')
  const sidebarRows = page.locator('aside [data-thread-id]')
  assert.deepEqual(await sidebarRows.evaluateAll((elements) => elements.map((e) => e.dataset.threadId)), ['recent', 'older'])
  const main = page.locator('main')
  const direction = main.getByRole('button', { name: 'Right-to-left messages', exact: true })
  assert.equal(await direction.getAttribute('aria-pressed'), 'false')
  const beforeToggle = requests.length
  await direction.click()
  assert.equal(await direction.getAttribute('aria-pressed'), 'true')
  assert.equal(requests.length, beforeToggle, 'Changing direction must not request model output')
  await main.getByRole('button', { name: 'No project', exact: true }).click()
  await page.getByRole('menuitem', { name: 'GPU project', exact: true }).click()
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  await composer.fill('Inspect the project')
  await composer.press('Enter')
  await page.getByText('Inspecting the project.', { exact: true }).waitFor()
  assert.equal(requests.at(-1).projectId, 'gpu')
  assert.equal(rows.at(-1).project_id, 'gpu')
  const projectChat = rows.at(-1).id
  assert.equal(await main.locator('.aui-thread-root').getAttribute('data-message-direction'), 'rtl', 'Draft choice survives remote chat initialization')
  assert.equal(await main.locator('.aui-user-message-content').first().evaluate((element) => getComputedStyle(element).direction), 'rtl')
  await page.waitForFunction((id) => document.querySelector('aside [data-thread-id]')?.getAttribute('data-thread-id') === id, projectChat)
  assert.equal(await page.locator('[data-slot="reasoning-trigger-icon"]').count(), 0)
  await main.getByRole('button', { name: 'GPU project', exact: true }).waitFor()
  const cancel = page.getByRole('button', { name: /Cancel|Stop/ }).last()
  await cancel.click()
  await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
  await main.getByRole('button', { name: 'GPU project', exact: true }).waitFor()
  await page.locator('aside [data-thread-id="older"] [data-thread-link]').click()
  await main.getByRole('button', { name: 'No project', exact: true }).waitFor()
  assert.equal(await direction.getAttribute('aria-pressed'), 'false', 'Other chats keep their own direction')
  await page.locator(`aside [data-thread-id="${projectChat}"] [data-thread-link]`).click()
  await main.getByRole('button', { name: 'GPU project', exact: true }).waitFor()
  assert.equal(await direction.getAttribute('aria-pressed'), 'true')
  await page.reload()
  await page.locator(`aside [data-thread-id="${projectChat}"] [data-thread-link]`).click()
  await main.getByRole('button', { name: 'GPU project', exact: true }).waitFor()
  assert.equal(await direction.getAttribute('aria-pressed'), 'true', 'Direction survives reload')
  assert.equal(await main.locator('[data-slot="aui_user-message-root"] time').first().getAttribute('datetime'), '2026-11-30T09:15:00.000Z', 'Original send time survives reload')
  assert.equal(await sidebarRows.first().getAttribute('data-thread-id'), projectChat)
  await composer.fill('Continue in this project')
  await composer.press('Enter')
  await page.getByText('Inspecting the project.', { exact: true }).last().waitFor()
  assert.equal(requests.at(-1).projectId, 'gpu')
  await cancel.click()
  await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
  // Sending in an older chat should move it above the newer chat too.
  await page.locator('aside [data-thread-id="older"] [data-thread-link]').click()
  await composer.fill('New activity in the old chat')
  await composer.press('Enter')
  await page.getByText('Inspecting the project.', { exact: true }).waitFor()
  await page.waitForFunction(() => document.querySelector('aside [data-thread-id]')?.getAttribute('data-thread-id') === 'older')
  assert.equal(requests.at(-1).projectId, null)
  await cancel.click()
  await mkdir(path.join(root, 'out/chat-metadata'), { recursive: true })
  await page.screenshot({ path: path.join(root, 'out/chat-metadata/verified.png') })
  assert.deepEqual(errors, [])
  console.log('PASS: new and resumed chats sort first; project survives cancellation, switching and reload; request project is retained; no brain icon.')
} finally {
  for (const stream of streams) stream.end()
  await browser?.close()
  await server.close()
}
