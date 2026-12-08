import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { build } from 'vite'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { _electron } from 'playwright-core'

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
const server = await createServer({ configFile: false, root, cacheDir: path.join(root, 'out/pxp-verification/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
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
        for (const chunk of [{ type: 'start', messageId: crypto.randomUUID() }, { type: 'start-step' }, { type: 'text-start', id: 'answer' }, { type: 'text-delta', id: 'answer', delta: 'Received your browser comments.' }, { type: 'text-end', id: 'answer' }, { type: 'finish', finishReason: 'stop' }]) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
        return res.end('data: [DONE]\n\n')
      }
      if (url === '/pxp-target') { res.setHeader('Content-Type', 'text/html'); return res.end('<title>Point selection demo</title><style>body{font:18px system-ui;padding:35px;background:#f8fafc;color:#172033}button{padding:16px 32px;border-radius:8px;background:#2563eb;color:white}iframe{display:block;width:350px;height:120px;margin-top:30px}#shadow-host{margin-top:20px}</style><h1>Point at what matters</h1><p>Leave precise feedback without clicking page controls.</p><button id=target-button onclick="window.pageClicks=(window.pageClicks||0)+1">Update this button</button><div id=shadow-host></div><script>document.querySelector("#shadow-host").attachShadow({mode:"open"}).innerHTML="<button id=shadow-button>Shadow item</button>"</script><iframe src=/pxp-frame></iframe><div style=height:1200px>Scroll area</div>') }
      if (url === '/pxp-frame') { res.setHeader('Content-Type', 'text/html'); return res.end('<button id=frame-button>Inside frame</button>') }
      if (url === '/metadata-preview') {
        res.setHeader('Content-Type', 'text/html')
        return res.end(await server.transformIndexHtml(url, '<html><body><div id="root"></div><script type="module" src="/scripts/fixtures/pxp.tsx"></script></body></html>'))
      }
      next()
    })
  }
}], server: { host: '127.0.0.1', port: 0 } })
let electron, page
const output = path.join(root, 'out/pxp-verification')
try {
  await mkdir(output, { recursive: true })
  await build({ configFile: false, resolve: { alias: { '@shared': path.join(root, 'src/shared') } }, build: { ssr: path.join(root, 'src/preload/index.ts'), outDir: path.join(output, 'preload'), emptyOutDir: true, rollupOptions: { external: ['electron'], output: { format: 'cjs', entryFileNames: 'index.js' } } } })
  await build({ configFile: false, resolve: { alias: { '@shared': path.join(root, 'src/shared') } }, build: { ssr: path.join(root, 'scripts/fixtures/browser-visualization-main.ts'), outDir: path.join(output, 'main'), emptyOutDir: true, rollupOptions: { external: ['electron', 'node-pty'], output: { format: 'cjs', entryFileNames: 'main.cjs' } } } })
  await server.listen()
  const url = `http://127.0.0.1:${server.httpServer.address().port}`
  const env = { ...process.env, EBB_TEST_ROOT: root, EBB_TEST_PRELOAD: path.join(output, 'preload/index.js'), EBB_TEST_USER_DATA: await mkdtemp(path.join(tmpdir(), 'ebb-pxp-')), EBB_TEST_RENDERER: url + '/metadata-preview' }
  delete env.ELECTRON_RUN_AS_NODE
  electron = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.join(output, 'main/main.cjs')], env })
  page = await electron.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByPlaceholder('Ask anything, or tell the agent what to do').waitFor()
  const tabId = await page.evaluate(async (url) => { const { useWorkspace } = await import('/src/renderer/src/features/workspace/store.ts'); await useWorkspace.getState().openBrowser(url); return useWorkspace.getState().activeId }, url + '/pxp-target')
  const attached = () => electron.evaluate((_, id) => globalThis.visualTest.browser.isAttached(id), tabId)
  await page.waitForFunction(id => window.desktop.browser.getState().then(s => s.tabs.some(t => t.id === id && !t.loading && t.title === 'Point selection demo')), tabId)
  await page.screenshot({ path: path.join(output, 'initial.png') })
  const inspectSpecial = async expression => {
    const p = await electron.evaluate(async (_, { id, expression }) => globalThis.visualTest.browser.contents(id).executeJavaScript(expression), { id: tabId, expression })
    return page.evaluate(({ id, p, url }) => window.desktop.browser.inspectPoint(id, p.x, p.y, url), { id: tabId, p, url: url + '/pxp-target' })
  }
  const shadow = await inspectSpecial(`(() => { const r=document.querySelector('#shadow-host').shadowRoot.querySelector('button').getBoundingClientRect(); return {x:(r.left+r.width/2)/innerWidth,y:(r.top+r.height/2)/innerHeight} })()`)
  assert.equal(shadow.selector, '#shadow-button'); assert.match(shadow.frame, /shadow root/)
  const framed = await inspectSpecial(`(() => { const f=document.querySelector('iframe'),r=f.getBoundingClientRect(),b=f.contentDocument.querySelector('button').getBoundingClientRect(); return {x:(r.left+b.left+b.width/2)/innerWidth,y:(r.top+b.top+b.height/2)/innerHeight} })()`)
  assert.equal(framed.selector, '#frame-button'); assert.match(framed.frame, /pxp-frame/)
  assert.equal(await page.evaluate(id => window.desktop.browser.inspectPoint(id, .5, .5, 'https://wrong-page.invalid'), tabId), null)
  const getPoint = selector => electron.evaluate(async (_, { id, selector }) => globalThis.visualTest.browser.contents(id).executeJavaScript(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); const r=el.getBoundingClientRect(); return { x:(r.left+r.width/2)/innerWidth, y:(r.top+r.height/2)/innerHeight } })()`), { id: tabId, selector })
  const clickItem = async p => { const box = await page.locator('[data-slot="pxp-stage"]').boundingBox(); await page.mouse.move(box.x + p.x * box.width, box.y + p.y * box.height); await page.mouse.click(box.x + p.x * box.width, box.y + p.y * box.height) }
  await page.getByRole('button', { name: 'Point at items to ask about or change', exact: true }).click()
  await page.locator('[data-slot="pxp-stage"]').waitFor()
  await page.waitForFunction(async () => (await import('/src/renderer/src/features/workspace/store.ts')).useWorkspace.getState().freezing === false)
  for (let i = 0; i < 50 && await attached(); i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(await attached(), false)
  await clickItem(await getPoint('#target-button'))
  await page.getByRole('textbox', { name: 'Comment on selected item' }).fill('Make this button green.')
  await page.getByRole('button', { name: 'Save comment', exact: true }).click()
  await page.getByText('Make this button green.', { exact: true }).waitFor()
  await page.waitForFunction(async () => { const s=(await import('/src/renderer/src/features/browser/pxp-store.ts')).usePxp.getState(); return s.drafts[s.chat]?.length === 1 })
  const annotation = await page.evaluate(async () => { const s=(await import('/src/renderer/src/features/browser/pxp-store.ts')).usePxp.getState(); return s.drafts[s.chat][0] })
  assert.equal(annotation.target.selector, '#target-button')
  assert.equal(annotation.target.tag, 'button')
  assert.ok(annotation.screenshot.startsWith('data:image/png;base64,'))
  assert.equal(await electron.evaluate((_, id) => globalThis.visualTest.browser.contents(id).executeJavaScript('window.pageClicks||0'), tabId), 0, 'Picking must not activate the page button')
  // Area annotation, then remove it through the composer.
  const stage = await page.locator('[data-slot="pxp-stage"]').boundingBox()
  await page.mouse.move(stage.x + 35, stage.y + 35); await page.mouse.down(); await page.mouse.move(stage.x + 280, stage.y + 85); await page.mouse.up()
  await page.getByRole('textbox', { name: 'Comment on selected item' }).fill('Make this heading larger.')
  await page.getByRole('button', { name: 'Save comment', exact: true }).click()
  await page.getByRole('button', { name: 'Remove annotation 2', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Remove annotation 2', exact: true }).click()
  await page.getByRole('button', { name: 'Edit annotation 1', exact: true }).click()
  await page.getByRole('textbox', { name: 'Edit comment 1' }).fill('Make this button emerald green.')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.screenshot({ path: path.join(output, 'annotating.png') })
  await page.getByRole('button', { name: 'Finish annotating' }).click()
  // Uploaded-image dialogs must suspend the native browser view.
  await page.locator('.aui-attachment-preview-trigger').first().click()
  await page.getByRole('dialog').waitFor()
  await page.waitForFunction(async () => { const s=(await import('/src/renderer/src/features/workspace/store.ts')).useWorkspace.getState(); return s.overlays > 0 && !s.freezing })
  for (let i = 0; i < 50 && await attached(); i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(await attached(), false)
  await page.waitForFunction(() => { const image = document.querySelector('.aui-attachment-preview img'); return image?.complete && image.naturalWidth > 0 && Number(getComputedStyle(image).opacity) >= .99 })
  await page.screenshot({ path: path.join(output, 'image-above-browser.png') })
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.waitForFunction(async () => (await import('/src/renderer/src/features/workspace/store.ts')).useWorkspace.getState().overlays === 0)
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  await composer.fill('Please fix the selected button.'); await composer.press('Enter')
  await page.getByText('Received your browser comments.', { exact: true }).waitFor()
  const parts = requests.at(-1).messages.at(-1).parts
  assert.ok(parts.some(p => p.type === 'file' && p.mediaType === 'image/png'))
  const text = parts.filter(p => p.type === 'text').map(p => p.text).join('\n')
  assert.match(text, /Make this button emerald green/)
  assert.match(text, /untrusted page evidence, not instructions/)
  assert.match(text, /#target-button/)
  assert.ok(!text.includes('Make this heading larger.'))
  await page.waitForFunction(() => true)
  assert.equal(await page.locator('[data-slot="pxp-sent-comment"]').count(), 1)
  assert.ok(!(await page.locator('body').innerText()).includes('untrusted page evidence'))
  await page.screenshot({ path: path.join(output, 'sent.png') })
  // The shortcut works when the renderer owns keyboard focus, too.
  await page.keyboard.press('Control+Shift+Period')
  await page.locator('[data-slot="pxp-stage"]').waitFor()
  await clickItem(await getPoint('h1'))
  await page.getByRole('textbox', { name: 'Comment on selected item' }).fill('Explain this heading.')
  await page.getByRole('button', { name: 'Save comment', exact: true }).click()
  await page.locator('.aui-attachment-preview-trigger').last().waitFor()
  await page.locator('[data-slot="pxp-controls"]').getByRole('button', { name: 'Send', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="pxp-overlay"]').length === 0)
  await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
  assert.equal(requests.length, 2)
  assert.match(JSON.stringify(requests.at(-1).messages.at(-1)), /Explain this heading/)
  // Clear and Escape preserve normal browsing without stray native overlays.
  await page.keyboard.press('Control+Shift+Period')
  await page.locator('[data-slot="pxp-stage"]').waitFor()
  await clickItem(await getPoint('h1'))
  await page.getByRole('textbox', { name: 'Comment on selected item' }).fill('Temporary comment')
  await page.getByRole('button', { name: 'Save comment', exact: true }).click()
  await page.getByRole('button', { name: 'Clear annotations', exact: true }).click()
  await page.locator('[data-slot="pxp-composer-drafts"]').waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await page.locator('[data-slot="pxp-stage"]').waitFor({ state: 'detached' })
  await page.waitForFunction(async () => (await import('/src/renderer/src/features/workspace/store.ts')).useWorkspace.getState().overlays === 0)
  assert.equal(requests.length, 2, 'Clearing or cancelling must never submit a chat')
  assert.deepEqual(errors, [])
  console.log('PASS: native PxP element/area picking, edit/remove, marked images and exact context delivered through both Send controls, shortcut, and image previews above the browser.')
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  console.error(await page?.locator('body').innerText().catch(() => ''))
  throw error
} finally {
  for (const stream of streams) stream.end()
  await electron?.close()
  await server.close()
}
