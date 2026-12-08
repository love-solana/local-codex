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
const profile = await mkdtemp(path.join(tmpdir(), 'ebb-visualization-'))
const output = path.join(root, 'out/browser-visualization-verification')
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
        res.end(`<title>Agent visualization test</title><style>body{font:16px system-ui;padding:40px;background:#fafafa}input,button,select{display:block;margin:20px 0;padding:12px;width:260px}h1{font-size:26px}</style>
          <h1>Live browser interaction</h1><input aria-label="Email"><input aria-label="Password" type="password">
          <button onclick="this.textContent='Clicked';window.clicks=(window.clicks||0)+1">Continue</button>
          <select aria-label="Choice"><option>One</option><option>Two</option></select>
          <div style="height:1600px"></div><button>Bottom button</button>`)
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
  const snap = await action('snapshot', { tabId })
  const ref = label => {
    const line = snap.text.split('\n').find(line => line.includes(label))
    assert.ok(line, label)
    return line.match(/^\[(e\d+)\]/)[1]
  }
  assert.doesNotMatch(snap.text, /Agent ·|Action completed|ebb-agent-visual/)
  await action('type', { tabId, ref: ref('Email'), text: 'agent@example.test' })
  assert.equal(await inspect(`document.querySelector('input').value`), 'agent@example.test')
  assert.equal((await overlay()).passThrough, 'none')
  assert.ok((await overlay()).x > 0, JSON.stringify(await overlay()))
  await action('type', { tabId, ref: ref('Password'), text: 'secret-test-value' })
  assert.doesNotMatch(JSON.stringify(await state()) + JSON.stringify(await overlay()), /secret-test-value/)
  await action('click', { tabId, ref: ref('Continue') })
  assert.equal(await inspect(`document.querySelector('button').textContent`), 'Clicked')
  // Page zoom must keep the CSS overlay aligned with the real CDP click target.
  await electron.evaluate((_, id) => globalThis.visualTest.browser.contents(id).setZoomFactor(1.25), tabId)
  await action('click', { tabId, ref: ref('Continue') })
  const alignment = await inspect(`(() => {const v=window.__ebbVisual;const r=document.querySelector('button').getBoundingClientRect();return {x:v.x,y:v.y,cx:r.left+r.width/2,cy:r.top+r.height/2}})()`)
  assert.ok(Math.abs(alignment.x - alignment.cx) < 1 && Math.abs(alignment.y - alignment.cy) < 1)
  assert.equal(await electron.evaluate((_, id) => globalThis.visualTest.browser.contents(id).executeJavaScript('window.clicks'), tabId), 2)
  await electron.evaluate((_, id) => globalThis.visualTest.browser.contents(id).setZoomFactor(1), tabId)
  await action('select', { tabId, ref: ref('Choice'), values: ['Two'] })
  assert.equal(await inspect(`document.querySelector('select').value`), 'Two')
  await action('scroll', { tabId, direction: 'down' })
  assert.ok(await inspect('scrollY') > 0)
  assert.equal((await overlay()).target, '0', 'Scrolling clears stale highlights')

  // A real running action opens the workspace and lights up the existing browser tab.
  await page.evaluate(async () => {
    const { useWorkspace } = await import('/src/features/workspace/store.ts')
    useWorkspace.getState().openTool('changes')
    useWorkspace.getState().toggleVisible(false)
  })
  const waiting = action('wait', { tabId, ms: 1200 })
  await page.getByLabel('Agent using browser', { exact: true }).waitFor()
  await page.locator('[data-slot="browser-agent-status"]').filter({ hasText: 'Waiting for page' }).waitFor()
  assert.equal(await page.evaluate(async () => (await import('/src/features/workspace/store.ts')).useWorkspace.getState().activeId), tabId)
  await waiting

  // Capture the actual native browser view with a target and cursor, rather than the renderer placeholder.
  await action('type', { tabId, ref: ref('Email'), text: 'agent@example.test' })
  const nativeImage = await electron.evaluate(async (_, tabId) => {
    const image = await globalThis.visualTest.browser.contents(tabId).capturePage()
    return image.toPNG().toString('base64')
  }, tabId)
  await writeFile(path.join(output, 'live-browser.png'), Buffer.from(nativeImage, 'base64'))
  await page.screenshot({ path: path.join(output, 'workspace.png') })
  const captured = await action('screenshot', { tabId })
  assert.equal(captured.tabId, tabId)
  assert.equal(captured.mediaType, 'image/jpeg')
  assert.equal(captured.url, url + '/visual-fixture')
  assert.ok(Buffer.from(captured.data, 'base64').length > 1000)
  await writeFile(path.join(output, 'browser-tool-screenshot.jpg'), Buffer.from(captured.data, 'base64'))

  await assert.rejects(action('click', { tabId, ref: 'missing' }), /gone/)
  assert.equal((await state()).tabs.find(tab => tab.id === tabId).activity.phase, 'failed')
  assert.equal((await overlay()).label, 'Browser action failed')
  // Navigation reinstalls the overlay, and stale cleanup never clears a newer action.
  await action('open', { tabId, url: url + '/visual-fixture?next' })
  assert.ok(await overlay())
  const longWait = action('wait', { tabId, ms: 2000 })
  await page.locator('[data-slot="browser-agent-status"]').filter({ hasText: 'Waiting for page' }).waitFor()
  await new Promise(resolve => setTimeout(resolve, 1700))
  assert.equal((await state()).tabs.find(tab => tab.id === tabId).activity.phase, 'running')
  await longWait
  await page.waitForFunction(() => window.desktop.browser.getState().then(state => state.tabs.every(tab => !tab.activity)))
  for (let attempt = 0; attempt < 40 && await overlay(); attempt++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(await overlay(), null)
  await inspect('location.reload(); null')
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(await overlay(), null, 'Idle navigation must not resurrect the overlay')
  // Closing a tab during an action must not leave timers or renderer errors behind.
  const closing = action('wait', { tabId, ms: 400 }).catch(() => null)
  await page.getByLabel('Agent using browser', { exact: true }).waitFor()
  await page.evaluate(id => window.desktop.browser.close(id), tabId)
  await closing
  // The bundled self-signed key is test-only. Approval is scoped to the exact origin/certificate.
  tlsServer = createHttpsServer({ key: await readFile(path.join(root, 'scripts/fixtures/tls/localhost-key.pem')), cert: await readFile(path.join(root, 'scripts/fixtures/tls/localhost-cert.pem')) }, (_req, res) => {
    res.end('<title>Local HTTPS fixture</title><h1>Certificate bypass worked</h1>')
  })
  await new Promise(resolve => tlsServer.listen(0, '127.0.0.1', resolve))
  const tlsPort = tlsServer.address().port
  const tlsId = await page.evaluate(url => window.desktop.browser.create(url), `https://localhost:${tlsPort}/`)
  await page.locator('[data-slot="certificate-warning"]').waitFor()
  const failure = (await state()).tabs.find(tab => tab.id === tlsId).certificateError
  assert.ok(failure?.fingerprint)
  const warningSnapshot = await action('snapshot', { tabId: tlsId })
  assert.match(warningSnapshot.text, /This warning belongs to the app UI/)
  assert.doesNotMatch(warningSnapshot.text, /chrome-error:\/\//)
  const firstProceedRef = warningSnapshot.text.match(/\[(certificate-proceed-[^\]]+)\]/)[1]
  await page.evaluate(id => window.desktop.browser.proceedCertificate(id, 'stale-fingerprint'), tlsId)
  assert.ok((await state()).tabs.find(tab => tab.id === tlsId).certificateError, 'Stale approval must not bypass TLS')
  await page.screenshot({ path: path.join(output, 'certificate-warning.png') })
  await page.getByRole('button', { name: `Proceed to localhost:${tlsPort} (unsafe)`, exact: true }).click()
  await page.waitForFunction(id => window.desktop.browser.getState().then(state => state.tabs.some(tab => tab.id === id && tab.title === 'Local HTTPS fixture' && !tab.loading)), tlsId)
  assert.equal((await state()).tabs.find(tab => tab.id === tlsId).insecure, true)
  await page.getByText('Not secure', { exact: true }).waitFor()
  // A different origin using the same certificate still needs its own approval.
  const otherId = await page.evaluate(url => window.desktop.browser.create(url), `https://127.0.0.1:${tlsPort}/`)
  await page.waitForFunction(id => window.desktop.browser.getState().then(state => state.tabs.some(tab => tab.id === id && !!tab.certificateError)), otherId)
  await page.getByRole('button', { name: 'Back to safety', exact: true }).click()
  await page.waitForFunction(id => window.desktop.browser.getState().then(state => state.tabs.some(tab => tab.id === id && tab.url === 'about:blank' && !tab.certificateError && !tab.insecure)), otherId)
  // The agent must see and operate the same app-owned warning through the browser bridge.
  const blocked = await action('open', { tabId: otherId, url: `https://127.0.0.1:${tlsPort}/` })
  assert.equal(blocked.blocked, 'certificate')
  assert.equal(blocked.url, `https://127.0.0.1:${tlsPort}/`)
  assert.match(blocked.text, /Proceed to 127\.0\.0\.1/)
  assert.equal((await state()).tabs.find(tab => tab.id === otherId).activity.phase, 'failed', 'Blocked navigation must not claim completion')
  const agentWarning = await action('snapshot', { tabId: otherId })
  assert.equal((await action('text', { tabId: otherId })).text, agentWarning.text)
  await assert.rejects(action('press', { tabId: otherId, key: 'thisisunsafe' }), /certificate warning/)
  await assert.rejects(action('evaluate', { tabId: otherId, expression: 'document.body.innerText' }), /certificate warning/)
  await assert.rejects(action('click', { tabId: otherId, ref: firstProceedRef }), /exact warning button ref/, 'Refs from another tab must not approve this certificate')
  const backRef = agentWarning.text.match(/\[(certificate-back-[^\]]+)\]/)[1]
  await action('click', { tabId: otherId, ref: backRef })
  assert.equal((await state()).tabs.find(tab => tab.id === otherId).url, 'about:blank')
  await action('open', { tabId: otherId, url: `https://127.0.0.1:${tlsPort}/` })
  const freshWarning = await action('snapshot', { tabId: otherId })
  const proceedRef = freshWarning.text.match(/\[(certificate-proceed-[^\]]+)\]/)[1]
  const proceeded = await action('click', { tabId: otherId, ref: proceedRef })
  assert.equal(proceeded.blocked, undefined)
  assert.equal(proceeded.title, 'Local HTTPS fixture')
  const loadedPage = await action('snapshot', { tabId: otherId })
  assert.match(loadedPage.text, /Certificate bypass worked/)
  assert.doesNotMatch(loadedPage.text, /chrome-error:\/\/|Browser blocked/)
  await assert.rejects(action('click', { tabId: otherId, ref: proceedRef }), /gone/, 'Warning refs cannot operate the loaded webpage')
  // A successful TLS exception can still lead to an empty HTTP error response.
  let recovered = false
  gatewayServer = createHttpsServer({ key: await readFile(path.join(root, 'scripts/fixtures/tls/localhost-key.pem')), cert: await readFile(path.join(root, 'scripts/fixtures/tls/localhost-cert.pem')) }, (_req, res) => {
    setTimeout(() => {
      res.statusCode = recovered ? 200 : 502
      res.end(recovered ? '<title>Recovered server</title><h1>Recovered content</h1>' : '')
    }, 700)
  })
  await new Promise(resolve => gatewayServer.listen(0, '127.0.0.1', resolve))
  const gatewayUrl = `https://localhost:${gatewayServer.address().port}/`
  const gatewayId = await page.evaluate(url => window.desktop.browser.create(url), gatewayUrl)
  await page.locator('[data-slot="certificate-warning"]').waitFor()
  const gatewayWarning = await action('snapshot', { tabId: gatewayId })
  const gatewayProceedRef = gatewayWarning.text.match(/\[(certificate-proceed-[^\]]+)\]/)[1]
  const retrying = action('click', { tabId: gatewayId, ref: gatewayProceedRef })
  await page.getByRole('button', { name: 'Opening site…', exact: true }).waitFor()
  assert.ok((await state()).tabs.find(tab => tab.id === gatewayId).certificateError, 'Keep the certificate screen during retry')
  const failedPage = await retrying
  assert.equal(failedPage.blocked, 'load-error')
  assert.match(failedPage.error, /HTTP 502/)
  await page.locator('[data-slot="browser-load-error"]').filter({ hasText: 'HTTP 502' }).waitFor()
  assert.equal((await state()).tabs.find(tab => tab.id === gatewayId).activity.phase, 'failed')
  assert.match((await action('snapshot', { tabId: gatewayId })).text, /Error: HTTP 502/)
  assert.match((await action('text', { tabId: gatewayId })).text, /not a loaded webpage/)
  await assert.rejects(action('screenshot', { tabId: gatewayId }), /site failed to load/)
  await page.screenshot({ path: path.join(output, 'empty-502-error.png') })
  recovered = true
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await page.waitForFunction(id => window.desktop.browser.getState().then(state => state.tabs.some(tab => tab.id === id && tab.title === 'Recovered server' && !tab.loading && !tab.loadFailure && !tab.certificateError)), gatewayId)
  assert.match((await action('snapshot', { tabId: gatewayId })).text, /Recovered content/)
  assert.deepEqual(errors, [])
  console.log('PASS: live visualization, manual/agent TLS approval, retained certificate screen during retry, empty HTTP 502 error reporting, and recovery to a real loaded page.')
  console.log(`Screenshots: ${output}`)
} finally {
  await electron?.close()
  if (tlsServer) { tlsServer.closeAllConnections(); await new Promise(resolve => tlsServer.close(resolve)) }
  if (gatewayServer) { gatewayServer.closeAllConnections(); await new Promise(resolve => gatewayServer.close(resolve)) }
  await server?.close()
}
