import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer as createHttpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build, createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const profile = await mkdtemp(path.join(tmpdir(), 'ebb-reading-'))
const output = path.join(root, 'out/browser-reading-verification')
await mkdir(output, { recursive: true })
let server, electron, page, tlsServer, gatewayServer
try {
  await build({ configFile: false, resolve: { alias: { '@shared': path.join(root, 'src/shared') } }, build: {
    ssr: path.join(root, 'scripts/fixtures/browser-visualization-main.ts'), outDir: path.join(output, 'main'), emptyOutDir: true,
    rollupOptions: { external: ['electron', 'node-pty'], output: { format: 'cjs', entryFileNames: 'main.cjs' } }
  } })
  server = await createServer({ configFile: false, root: path.join(root, 'src/renderer'), cacheDir: path.join(output, 'vite-cache'),
    resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } },
    plugins: [react(), tailwindcss(), { name: 'visual-fixture', configureServer(server) {
      server.middlewares.use('/visual-fixture', (_req, res) => {
        res.setHeader('Content-Type', 'text/html')
        const rows = Array.from({ length: 1800 }, (_, i) => `<p>Record ${String(i).padStart(4, '0')} — ${'content '.repeat(12)}</p>`).join('')
        res.end(`<title>Long document fixture</title><style>body{font:16px system-ui;padding:24px}#records{height:330px;overflow:auto;border:1px solid;padding:8px}p{margin:8px 0}button{padding:8px}</style><h1>Long document</h1><nav>Old navigation content</nav><div id="records" role="log" aria-label="Records">${rows}<button id="tail-control">Tail control</button></div><footer>Document footer</footer>`)
      })
    } }], server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const url = `http://127.0.0.1:${server.httpServer.address().port}`
  const env = { ...process.env, EBB_TEST_ROOT: root, EBB_TEST_USER_DATA: profile, EBB_TEST_RENDERER: url }
  delete env.ELECTRON_RUN_AS_NODE
  electron = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.join(output, 'main/main.cjs')], env })
  page = await electron.firstWindow()
  page.setDefaultTimeout(15000)
  await page.locator('[data-slot="workspace-launcher"]').waitFor()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const bridge = await electron.evaluate(() => globalThis.visualTest.url)
  const action = async (name, body = {}) => {
    const response = await fetch(`${bridge}/browser/${name}`, { method: 'POST', headers: { Authorization: 'Bearer visual-test-token', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error)
    return result
  }
  const opened = await action('open', { url: url + '/visual-fixture' })
  const tabId = opened.tabId
  const inspect = expression => electron.evaluate(async (_, { tabId, expression }) => {
    const wc = globalThis.visualTest.browser.contents(tabId)
    return wc.executeJavaScriptInIsolatedWorld(1999, [{ code: expression }])
  }, { tabId, expression })
  const state = () => page.evaluate(() => window.desktop.browser.getState())
  const overlay = () => inspect(`(() => { const v=window.__ebbVisual; return v ? {label:v.label.textContent,x:v.x,y:v.y,target:v.target.style.opacity,html:v.root.innerHTML,passThrough:getComputedStyle(v.host).pointerEvents} : null })()`)
  // Prime the renderer compositor so its requestAnimationFrame viewport report runs.
  await page.screenshot({ path: path.join(output, 'initial-workspace.png') })
  assert.equal(await electron.evaluate((_, id) => globalThis.visualTest.browser.isAttached(id), tabId), true)
  const first = await action('snapshot', { tabId, maxItems: 20 })
  assert.equal(first.scope, 'viewport')
  assert.doesNotMatch(first.lines.join('\n'), /Record 1799/)
  const regionLine = first.lines.find(line => line.includes('Records') && line.includes('scrollTop='))
  assert.ok(regionLine, first.text)
  const regionRef = regionLine.match(/^\[(e\d+)\]/)[1]
  const tail = await action('text', { tabId, ref: regionRef, position: 'end', maxChars: 500 })
  assert.match(tail.text, /Record 1799/)
  assert.match(tail.text, /Tail control/)
  assert.ok(tail.start > 100000)
  assert.equal(tail.end, tail.total)
  assert.ok(tail.previousCursor)
  assert.equal(tail.nextCursor, undefined)
  assert.doesNotMatch(tail.text, /scroll or use browser_read_text/)
  // Read the cached previous chunk directly, without moving the page.
  const previous = await action('text', { tabId, cursor: tail.previousCursor, maxChars: 500 })
  assert.equal(previous.captureId, tail.captureId)
  assert.equal(previous.end, tail.start)
  assert.equal(await inspect("document.querySelector('#records').scrollTop"), 0)
  const searched = await action('text', { tabId, ref: regionRef, query: 'Record 1798', occurrence: 'last', maxChars: 500 })
  assert.equal(searched.matchCount, 1)
  assert.match(searched.text, /Record 1798/)
  const missing = await action('text', { tabId, ref: regionRef, query: 'no such record', maxChars: 500 })
  assert.equal(missing.matchCount, 0)
  assert.equal(missing.nextCursor, undefined)
  // Complete text pagination traverses one stable capture with no gaps.
  let read = await action('text', { tabId, ref: regionRef, maxChars: 10000 })
  const capture = read.captureId
  let pages = 1
  while (read.nextCursor) {
    const next = await action('text', { tabId, cursor: read.nextCursor, maxChars: 10000 })
    assert.equal(next.captureId, capture)
    assert.equal(next.start, read.end)
    read = next; pages++
    assert.ok(pages < 100)
  }
  assert.ok(pages > 10)
  assert.equal(read.end, read.total)
  assert.match(read.text, /Tail control/)
  // Snapshot pagination can reach offscreen refs; following pages keep refs stable.
  const all = await action('snapshot', { tabId, scope: 'document', maxItems: 1500 })
  assert.equal(all.hasMore, true)
  assert.ok(all.nextCursor)
  const nextSnapshot = await action('snapshot', { tabId, cursor: all.nextCursor, maxItems: 1500 })
  assert.equal(nextSnapshot.captureId, all.captureId)
  assert.equal(nextSnapshot.start, all.end)
  assert.match(nextSnapshot.lines.join('\n'), /Tail control/)
  const lastSnapshot = await action('snapshot', { tabId, scope: 'document', position: 'end', maxItems: 20 })
  assert.match(lastSnapshot.lines.join('\n'), /Tail control/)
  // A nested scroll reports its own movement even while window.scrollY stays zero.
  const fresh = await action('snapshot', { tabId })
  const panel = fresh.lines.find(line => line.includes('Records') && line.includes('scrollTop=')).match(/^\[(e\d+)\]/)[1]
  const scrolled = await action('scroll', { tabId, containerRef: panel, position: 'end' })
  assert.equal(scrolled.moved, true)
  assert.equal(scrolled.scrollY, 0)
  assert.ok(scrolled.changedRegions.some(region => region.ref === panel && region.scrollTop > 0))
  const view = await action('snapshot', { tabId })
  assert.match(view.lines.join('\n'), /Record 1799/)
  assert.doesNotMatch(view.lines.join('\n'), /Record 0000/)
  const visibleText = await action('text', { tabId, scope: 'viewport', maxChars: 10000 })
  assert.match(visibleText.text, /Record 1799/)
  assert.doesNotMatch(visibleText.text, /Record 0000/)
  // Refresh the panel ref after the new snapshot.
  const tailPanel = view.lines.find(line => line.includes('Records') && line.includes('scrollTop=')).match(/^\[(e\d+)\]/)[1]
  const stuck = await action('scroll', { tabId, containerRef: tailPanel, position: 'end' })
  assert.equal(stuck.moved, false)
  assert.match(stuck.hint, /nextCursor/)
  // Pagination never silently mixes content that changed after capture.
  const old = await action('text', { tabId, scope: 'document', maxChars: 500 })
  await inspect("document.querySelector('#records').insertAdjacentHTML('beforeend','<p>Newly appended evidence</p>'); null")
  const cached = await action('text', { tabId, cursor: old.nextCursor, maxChars: 500 })
  assert.equal(cached.captureId, old.captureId)
  assert.equal(cached.stale, true)
  assert.match(cached.text, /Cached capture:/)
  const updated = await action('text', { tabId, position: 'end', maxChars: 500 })
  assert.match(updated.text, /Newly appended evidence/)
  await action('open', { tabId, url: url + '/visual-fixture?new-document' })
  await assert.rejects(action('text', { tabId, cursor: old.nextCursor }), /expired|another page/)
  // One huge text node inside a scroller must also be clipped to the viewport.
  await inspect(`document.body.innerHTML='<div style="display:contents"><div id="wide" style="height:220px;overflow:auto"><pre id="longtext"></pre></div></div>';document.querySelector('#longtext').textContent=Array.from({length:1000},(_,i)=>'Line '+String(i).padStart(4,'0')).join('\\n');document.querySelector('#wide').scrollTop=1e9;null`)
  const clipped = await action('text', { tabId, scope: 'viewport', maxChars: 10000 })
  assert.match(clipped.text, /Line 0999/)
  assert.doesNotMatch(clipped.text, /Line 0000/)
  // A visible SPA may sit in fixed children while html/body have zero-height boxes.
  await inspect(`document.documentElement.style.cssText='height:0;overflow:hidden';document.body.style.cssText='height:0;margin:0;overflow:hidden';document.body.innerHTML='<main style="position:fixed;inset:0;background:white"><h1>Visible SPA content</h1><button>Visible action</button></main>';null`)
  const spa = await action('snapshot', { tabId })
  assert.match(spa.lines.join('\n'), /Visible action/, 'A visible SPA must not produce an empty viewport snapshot')
  assert.doesNotMatch(spa.text, /does not prove|before answering|Start a fresh read/)
  assert.equal(spa.hasMore, false)
  await inspect("document.querySelector('main').style.position='absolute';null")
  const absolute = await action('snapshot', { tabId })
  assert.match(absolute.lines.join('\n'), /Visible action/)
  // Actual zero-height scroll clipping must still exclude normal-flow text.
  await inspect(`document.documentElement.style.cssText='';document.body.style.cssText='margin:0';document.body.innerHTML='<div style="height:0;overflow:hidden"><span>Clipped normal content</span></div><button>Visible normal action</button>';null`)
  const reallyClipped = await action('snapshot', { tabId })
  assert.match(reallyClipped.lines.join('\n'), /Visible normal action/)
  assert.doesNotMatch(reallyClipped.lines.join('\n'), /Clipped normal content/)
  assert.deepEqual(errors, [])
  console.log(`PASS: viewport clipping, scoped/tail/search reading, ${pages} complete text pages, snapshot pages, stable/stale cursors, nested scroll movement and navigation invalidation.`)
} finally {
  await electron?.close()
  await server?.close()
}
