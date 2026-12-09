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
const server = await createServer({ configFile: false, root, cacheDir: path.join(root, 'out/mcp-composer/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
  name: 'metadata-test', configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, 'http://test').pathname
      const json = (value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
      if (url === '/mcp-servers') return json([{ id: 'docs', name: 'Documentation', enabled: true }, { id: 'files', name: 'Filesystem', enabled: true }, { id: 'off', name: 'Disabled server', enabled: false }])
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
          const message = { ...body, id }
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
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  const openMcp = async () => {
    await page.getByRole('button', { name: 'Add files and apps' }).click()
    await page.getByRole('button', { name: 'Apps', exact: false }).last().click()
    await page.getByRole('switch', { name: 'Use Documentation in this chat' }).waitFor()
  }
  const imageFile = { name: 'regression.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') }
  const textFile = { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Attachment regression test') }
  const chooseFiles = async (files) => {
    await page.getByRole('button', { name: 'Add files and apps' }).click()
    const chooserEvent = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Upload or add files' }).click()
    const chooser = await chooserEvent
    // The native dialog returns after the menu has closed and unmounted.
    await page.getByRole('button', { name: 'Upload or add files' }).waitFor({ state: 'hidden' })
    await chooser.setFiles(files)
  }
  const attachments = page.locator('.aui-composer-attachments .aui-attachment-root')
  await chooseFiles([imageFile, textFile])
  await attachments.nth(1).waitFor({ timeout: 5000 })
  assert.equal(await attachments.count(), 2)
  await page.getByRole('button', { name: 'Preview regression.png', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Remove notes.txt', exact: true }).click()
  assert.equal(await attachments.count(), 1)
  await chooseFiles([textFile])
  await attachments.nth(1).waitFor({ timeout: 5000 })
  await page.screenshot({ path: path.join(root, 'out/mcp-attachments.png') })
  await openMcp()
  assert.equal(await page.getByRole('switch', { name: 'Use Documentation in this chat' }).getAttribute('aria-checked'), 'false')
  assert.equal(await page.getByRole('switch', { name: 'Use Disabled server in this chat' }).isDisabled(), true)
  await page.getByRole('textbox', { name: 'Search apps' }).fill('docu')
  assert.equal(await page.getByRole('switch').count(), 1)
  await page.getByRole('switch', { name: 'Use Documentation in this chat' }).click()
  await page.getByRole('textbox', { name: 'Search apps' }).fill('nothing-matches')
  await page.getByText('No apps match your search.').waitFor()
  await page.getByRole('textbox', { name: 'Search apps' }).fill('')
  await page.getByRole('button', { name: /App actions/ }).click()
  assert.equal(await page.getByRole('button', { name: /Find actions when needed/ }).getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', { name: /Make actions available upfront/ }).click()
  await page.screenshot({ path: path.join(root, 'out/mcp-access.png') })
  await page.keyboard.press('Escape')
  await composer.fill('Use my docs')
  await composer.press('Enter')
  await page.getByText('Inspecting the project.', { exact: true }).waitFor()
  assert.deepEqual(requests.at(-1).mcpSelection, { serverIds: ['docs'], loading: 'preload' })
  const sentFiles = requests.at(-1).messages.findLast((m) => m.role === 'user').parts.filter((p) => p.type === 'file')
  assert.deepEqual(sentFiles.map((p) => p.filename).sort(), ['notes.txt', 'regression.png'])
  assert.ok(sentFiles.every((p) => p.url.startsWith(`data:${p.mediaType};base64,`)))
  assert.equal(await attachments.count(), 0)
  const chat = rows.at(-1).id
  const cancel = page.getByRole('button', { name: /Cancel|Stop/ }).last()
  await cancel.click()
  await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
  await page.locator('aside [data-thread-id="older"] [data-thread-link]').click()
  await openMcp()
  assert.equal(await page.getByRole('switch', { name: 'Use Documentation in this chat' }).getAttribute('aria-checked'), 'false')
  await page.keyboard.press('Escape')
  await page.locator(`aside [data-thread-id="${chat}"] [data-thread-link]`).click()
  await openMcp()
  assert.equal(await page.getByRole('switch', { name: 'Use Documentation in this chat' }).getAttribute('aria-checked'), 'true')
  await page.keyboard.press('Escape')
  await page.reload()
  await page.locator(`aside [data-thread-id="${chat}"] [data-thread-link]`).click()
  await openMcp()
  assert.equal(await page.getByRole('switch', { name: 'Use Documentation in this chat' }).getAttribute('aria-checked'), 'true')
  await page.getByRole('switch', { name: 'Use Documentation in this chat' }).click()
  await page.screenshot({ path: path.join(root, 'out/mcp-selector.png') })
  await page.keyboard.press('Escape')
  await composer.fill('No MCP needed')
  await composer.press('Enter')
  await page.getByText('Inspecting the project.', { exact: true }).last().waitFor()
  assert.deepEqual(requests.at(-1).mcpSelection, { serverIds: [], loading: 'preload' })
  await cancel.click()
  assert.deepEqual(errors, [])
  console.log('PASS: image/file selection after menu close, previews, removal, reattachment, send payload, and MCP menu, search, disabled servers, selection, loading mode, request payload, per-chat isolation, deselection and reload persistence.')

} finally {
  for (const stream of streams) stream.end()
  await browser?.close()
  await server.close()
}
