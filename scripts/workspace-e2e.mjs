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
const temp = await mkdtemp(path.join(tmpdir(), 'ebb-native-workspace-'))
const project = path.join(temp, 'selected-project')
await mkdir(project)
await writeFile(path.join(project, 'hello.txt'), 'A real project file\n')
const output = path.join(root, 'out/workspace-verification')
await mkdir(output, { recursive: true })
let server, electron, page
try {
  await build({ configFile: false, resolve: { alias: { '@shared': path.join(root, 'src/shared') } }, build: { ssr: path.join(root, 'scripts/fixtures/workspace-main.ts'), outDir: path.join(output, 'main'), emptyOutDir: true, rollupOptions: { external: ['electron', 'node-pty'], output: { format: 'cjs', entryFileNames: 'main.cjs' } } } })
  server = await createServer({ configFile: false, root: path.join(root, 'src/renderer'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), { name: 'local-browser-test', configureServer(server) { server.middlewares.use('/browser-test', (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<title>Local browser test</title><h1>Native browser works</h1>') }) } }], server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const url = `http://127.0.0.1:${server.httpServer.address().port}`
  const env = { ...process.env, EBB_TEST_ROOT: root, EBB_TEST_USER_DATA: path.join(temp, 'profile'), EBB_TEST_RENDERER: url }
  delete env.ELECTRON_RUN_AS_NODE
  electron = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.join(output, 'main/main.cjs')], env })
  page = await electron.firstWindow()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.locator('[data-slot="workspace-launcher"]').waitFor()
  await page.evaluate(async (projectPath) => {
    const { useChatData, useChatPrefs } = await import('/src/features/chat/chat-store.ts')
    useChatData.setState({ projects: [{ id: 'native-test', name: 'Selected project', path: projectPath }] })
    useChatPrefs.setState({ projectId: 'native-test', sidebarOpen: false })
  }, project)
  const bar = await page.locator('[data-slot="window-titlebar"]').boundingBox()
  const tabs = await page.locator('[data-slot="workspace-tabs-header"]').boundingBox()
  assert.ok(tabs.y >= bar.y + bar.height, 'Tabs must be below the separate window title bar')
  for (const name of ['Browser', 'Files', 'Changes', 'Terminal']) await page.getByRole('button', { name, exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'new-tab-chooser.png') })
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page.getByRole('button', { name: 'hello.txt', exact: true }).click()
  await page.getByText('A real project file', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await page.getByRole('textbox', { name: 'Browser search or URL', exact: true }).waitFor()
  await page.getByRole('textbox', { name: 'Browser search or URL', exact: true }).fill(url + '/browser-test')
  await page.getByRole('textbox', { name: 'Browser search or URL', exact: true }).press('Enter')
  await page.waitForFunction(() => window.desktop.browser.getState().then((state) => state.tabs.some((tab) => tab.title === 'Local browser test' && !tab.loading)))
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  await page.getByRole('button', { name: 'Browser', exact: true }).click()
  await page.getByRole('button', { name: /127\.0\.0\.1.*browser-test/ }).waitFor()
  await page.screenshot({ path: path.join(output, 'browser-recents.png') })
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByText(/pwsh.exe.*selected-project|powershell.exe.*selected-project/).waitFor()
  const input = page.locator('[data-slot="terminal-panel"] .xterm-helper-textarea').first()
  await input.fill("Write-Output ('TERMINAL_' + 'READY'); (Get-Location).Path\r")
  // xterm consumes key events; type through its input rather than the file tools.
  await input.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent?.includes('TERMINAL_READY'))
  await page.screenshot({ path: path.join(output, 'project-terminal.png') })
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  await page.getByRole('tab').filter({ hasText: 'Terminal · Selected project' }).click()
  await page.waitForFunction(() => document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent?.includes('TERMINAL_READY'))
  await input.press('Control+c')
  await page.getByRole('combobox', { name: 'Terminal shell', exact: true }).selectOption('cmd')
  await page.getByText(/cmd.exe.*selected-project/).waitFor()
  await input.pressSequentially('echo CMD_READY', { delay: 15 }); await input.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent?.includes('CMD_READY'))
  await page.getByRole('button', { name: 'Enter full view', exact: true }).click()
  await page.getByRole('button', { name: 'Exit full view', exact: true }).click()
  // Main process validates missing working directories and protects project reads.
  await assert.rejects(() => page.evaluate((directory) => window.desktop.terminal.create(directory), path.join(temp, 'missing')))
  await assert.rejects(() => page.evaluate((directory) => window.desktop.files.read(directory, '../outside.txt'), project))
  assert.deepEqual(errors, [])
  console.log('PASS: separate window bar, four-option chooser, native browser navigation and recents, real project file preview, PowerShell/CMD PTY, tab persistence, resize/full view, and invalid path handling.')
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await electron?.close()
  await server?.close()
  await rm(temp, { recursive: true, force: true })
}
