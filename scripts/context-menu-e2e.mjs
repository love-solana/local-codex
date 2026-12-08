import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build, createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const temp = await mkdtemp(path.join(tmpdir(), 'ebb-context-menu-'))
const project = path.join(temp, 'project')
await mkdir(project)
await writeFile(path.join(project, 'hello.txt'), 'Context menu file contents')
const output = path.join(root, 'out/context-menu-verification')
await mkdir(output, { recursive: true })
let server, app, page
try {
  await build({ configFile: false, resolve: { alias: { '@shared': path.join(root, 'src/shared') } }, build: { ssr: path.join(root, 'scripts/fixtures/workspace-main.ts'), outDir: path.join(output, 'main'), emptyOutDir: true, rollupOptions: { external: ['electron', 'node-pty'], output: { format: 'cjs', entryFileNames: 'main.cjs' } } } })
  server = await createServer({ configFile: false, root: path.join(root, 'src/renderer'), cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
    name: 'context-menu-fixture', configureServer(server) {
      server.middlewares.use('/context-preview', async (_req, res) => {
        res.setHeader('Content-Type', 'text/html')
        res.end(await server.transformIndexHtml('/context-preview', `<html><body><div id="root"></div><script type="module" src="/@fs/${root.replaceAll('\\', '/')}/scripts/fixtures/context-ui.tsx"></script></body></html>`))
      })
      server.middlewares.use('/native-test', (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<title>Native menu test</title><a href="https://example.test/">Test link</a><p>Native text</p><input value="Editable">') })
    },
  }], server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const url = `http://127.0.0.1:${server.httpServer.address().port}`
  const env = { ...process.env, EBB_TEST_ROOT: root, EBB_TEST_USER_DATA: path.join(temp, 'profile'), EBB_TEST_RENDERER: url + '/context-preview' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.join(output, 'main/main.cjs')], env })
  // Inspect real native Menu instances and execute their callbacks without requiring OS menu automation.
  await app.evaluate(({ Menu }) => {
    globalThis.menuRequests = []
    globalThis.nextMenuAction = null
    Menu.prototype.popup = function (options) {
      globalThis.menuRequests.push(this.items.map((item) => ({ id: item.id, label: item.label, role: item.role, enabled: item.enabled, type: item.type })))
      const item = this.getMenuItemById(globalThis.nextMenuAction || '') || this.items.find((item) => item.label === globalThis.nextMenuAction)
      globalThis.nextMenuAction = null
      if (item?.enabled) item.click(item, options.window, {})
      options.callback?.()
    }
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  // Keep test clipboard operations isolated from the user's system clipboard.
  await page.evaluate(() => {
    globalThis.testClipboard = ''
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text) => { globalThis.testClipboard = text },
      readText: async () => globalThis.testClipboard,
    } })
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const menu = async (locator, action = null) => {
    const count = await app.evaluate(() => globalThis.menuRequests.length)
    await app.evaluate((_electron, id) => { globalThis.nextMenuAction = id }, action)
    await locator.dispatchEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
    await page.waitForFunction(() => true)
    for (let i = 0; i < 100; i++) {
      const result = await app.evaluate(() => globalThis.menuRequests)
      if (result.length > count) return result.at(-1)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('Context menu did not open')
  }
  const user = page.locator('[data-slot="aui_user-message-root"]')
  await user.hover()
  await user.getByRole('button', { name: 'Copy message', exact: true }).click()
  await user.locator('.aui-user-action-copy .lucide-check').waitFor()
  assert.equal(await page.evaluate(() => globalThis.testClipboard), 'Please inspect this project.')
  const userItems = await menu(user, 'copy-message')
  assert.ok(userItems.some((item) => item.label === 'Edit message'), JSON.stringify({ items: userItems, html: await user.innerHTML() }))
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => globalThis.testClipboard), 'Please inspect this project.')
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true })
  await composer.fill('Keep my draft')
  await menu(user, 'quote-message')
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Message input"]').value.includes('> Please inspect this project.'))
  assert.match(await composer.inputValue(), /^Keep my draft/)
  // Draft changes survive React updates; quoting must never submit the conversation.
  assert.equal(await page.locator('[data-slot="aui_user-message-root"]').count(), 1)
  const editor = await menu(composer)
  assert.ok(editor.some((item) => item.role === 'paste'))
  assert.ok(editor.some((item) => item.role === 'undo'))
  const assistant = page.locator('[data-slot="aui_assistant-message-root"]')
  const assistantItems = await menu(assistant)
  assert.ok(assistantItems.some((item) => item.label === 'Regenerate response'))
  const codeItems = await menu(assistant.locator('pre'), 'copy-code')
  assert.ok(codeItems.some((item) => item.label === 'Copy text block'))
  await page.waitForTimeout(100)
  assert.match(await page.evaluate(() => globalThis.testClipboard), /Context menu code sample/)
  await page.evaluate(() => {
    const element = document.querySelector('.aui-user-message-content')
    const range = document.createRange(); range.selectNodeContents(element)
    window.getSelection().removeAllRanges(); window.getSelection().addRange(range)
  })
  const selectionMenu = await menu(user)
  assert.ok(selectionMenu.some((item) => item.label === 'Copy selected text'))
  assert.ok(selectionMenu.some((item) => item.label === 'Quote selection in chat'))
  await page.evaluate(() => window.getSelection().removeAllRanges())
  await menu(user, 'message-action')
  await page.locator('[data-slot="aui_edit-composer-wrapper"]').waitFor()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(await page.locator('[data-slot="aui_user-message-root"]').count(), 1)
  await page.evaluate(async (projectPath) => {
    const { useChatData, useChatPrefs } = await import('/src/features/chat/chat-store.ts')
    useChatData.setState({ projects: [{ id: 'context-project', name: 'Context project', path: projectPath }] })
    useChatPrefs.getState().setProjectId('context-project')
  }, project)
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  const file = page.getByRole('button', { name: 'hello.txt', exact: true })
  const fileItems = await menu(file, 'copy-relative-path')
  assert.ok(fileItems.some((item) => item.label === 'Show in File Explorer'))
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => globalThis.testClipboard), 'hello.txt')
  await menu(file, 'preview-file')
  await page.getByText('Context menu file contents', { exact: true }).waitFor()
  await menu(file, 'copy-file-content')
  await page.waitForTimeout(100)
  assert.equal(await page.evaluate(() => globalThis.testClipboard), 'Context menu file contents')
  await assert.rejects(() => page.evaluate((root) => window.desktop.files.reveal(root, '../outside'), project))
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  const terminal = page.locator('[data-slot="terminal-panel"]:visible')
  await terminal.getByText(/(?:powershell|pwsh)\.exe/).waitFor()
  const terminalItems = await menu(terminal)
  assert.equal(terminalItems.find((item) => item.id === 'terminal-copy').enabled, false)
  assert.ok(terminalItems.some((item) => item.label === 'Paste into terminal'))
  assert.ok(terminalItems.some((item) => item.label === 'Interrupt command (Ctrl+C)'))
  await page.waitForFunction(() => /PS [^>]*>/.test(document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent || ''))
  await page.evaluate(() => { globalThis.testClipboard = "Write-Output ('MENU_PASTE_' + 'READY')" })
  await menu(terminal, 'terminal-paste')
  await page.waitForTimeout(100)
  await terminal.locator('.xterm-helper-textarea').press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent?.includes('MENU_PASTE_READY'))
  await menu(terminal, 'terminal-select-all')
  const selectedTerminal = await menu(terminal)
  assert.equal(selectedTerminal.find((item) => item.id === 'terminal-copy').enabled, true)
  const tabs = page.getByRole('tab')
  const tabItems = await menu(tabs.first())
  assert.ok(tabItems.some((item) => item.label === 'Close other tabs' && item.enabled))
  await menu(tabs.first(), 'close-right-tabs')
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length === 1)
  await page.evaluate(async ({ root, project }) => {
    const { useChanges } = await import('/src/features/workspace/changes-store.ts')
    const { fileChangeResult } = await import('/@fs/' + root.replaceAll('\\', '/') + '/src/shared/tool-results.ts')
    useChanges.getState().remember('context-change', fileChangeResult('hello.txt', project, 'Before', 'After', false))
    const { useWorkspace } = await import('/src/features/workspace/store.ts')
    useWorkspace.getState().openTool('changes')
  }, { root, project })
  const diff = page.getByRole('button', { name: 'Toggle diff for hello.txt' })
  await diff.waitFor()
  const diffItems = await menu(diff, 'copy-diff')
  assert.ok(diffItems.some((item) => item.label === 'Copy previous text'))
  await page.waitForTimeout(100)
  assert.match(await page.evaluate(() => globalThis.testClipboard), /-Before\r?\n\+After/)
  await page.evaluate(async (url) => { const { useWorkspace } = await import('/src/features/workspace/store.ts'); await useWorkspace.getState().openBrowser(url) }, url + '/native-test')
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await app.evaluate(({ webContents }) => webContents.getAllWebContents().some((contents) => contents.getTitle() === 'Native menu test'))) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const nativeMenu = await app.evaluate(({ webContents }) => {
    const all = webContents.getAllWebContents()
    const wc = all.find((contents) => contents.getTitle() === 'Native menu test')
    if (!wc) throw new Error(JSON.stringify(all.map((contents) => ({ url: contents.getURL(), title: contents.getTitle() }))))
    globalThis.nextMenuAction = 'Quote selection in chat'
    wc.emit('context-menu', {}, { isEditable: false, selectionText: 'Native text', linkURL: 'https://example.test/', mediaType: 'none', srcURL: '', x: 20, y: 20 })
    return globalThis.menuRequests.at(-1)
  })
  for (const label of ['Copy selected text', 'Open link in new tab', 'Copy link address', 'Back', 'Reload page', 'Inspect element']) assert.ok(nativeMenu.some((item) => item.label === label), label)
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Message input"]').value.includes('> Native text'))
  assert.deepEqual(errors, [])
  await page.screenshot({ path: path.join(output, 'context-surfaces.png') })
  console.log('PASS: native menu IPC, copy message/code/path/diff, quote without sending, edit/paste roles, selection, file preview, reveal containment, terminal selection, tab targeting and native browser menus.')
} finally {
  await app?.close()
  await server?.close()
  await rm(temp, { recursive: true, force: true })
}
