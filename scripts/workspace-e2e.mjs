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
const secondProject = path.join(temp, 'second-project')
await mkdir(secondProject)
await writeFile(path.join(secondProject, 'second.txt'), 'Only the second project\n')
const output = path.join(root, 'out/workspace-verification')
await mkdir(output, { recursive: true })
let server, electron, page
try {
  await build({ configFile: false, resolve: { alias: { '@shared': path.join(root, 'src/shared') } }, build: { ssr: path.join(root, 'scripts/fixtures/workspace-main.ts'), outDir: path.join(output, 'main'), emptyOutDir: true, rollupOptions: { external: ['electron', 'node-pty'], output: { format: 'cjs', entryFileNames: 'main.cjs' } } } })
  server = await createServer({ configFile: false, root: path.join(root, 'src/renderer'), cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), { name: 'local-browser-test', configureServer(server) { server.middlewares.use('/browser-test', (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<title>Local browser test</title><h1>Native browser works</h1>') }) } }], server: { host: '127.0.0.1', port: 0 } })
  await server.listen()
  const url = `http://127.0.0.1:${server.httpServer.address().port}`
  const env = { ...process.env, EBB_TEST_ROOT: root, EBB_TEST_USER_DATA: path.join(temp, 'profile'), EBB_TEST_RENDERER: url }
  delete env.ELECTRON_RUN_AS_NODE
  electron = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [path.join(output, 'main/main.cjs')], env })
  page = await electron.firstWindow()
  page.setDefaultTimeout(20000)
  const errors = []
  page.on('pageerror', (error) => { errors.push(error.message); console.error(error.message) })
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
  // Switching projects uses the same preference action as sidebar chat selection.
  const selectProject = (id) => page.evaluate(async (projectId) => {
    const { useChatPrefs } = await import('/src/features/chat/chat-store.ts')
    useChatPrefs.getState().setProjectId(projectId)
  }, id)
  await page.evaluate(async (projectPath) => {
    const { useChatData } = await import('/src/features/chat/chat-store.ts')
    useChatData.setState((state) => ({ projects: [...state.projects, { id: 'second-test', name: 'Second project', path: projectPath }] }))
  }, secondProject)
  const primaryState = await page.evaluate(async () => {
    const { useWorkspace } = await import('/src/features/workspace/store.ts')
    const state = useWorkspace.getState()
    return { ids: state.tabs.map((tab) => tab.id), activeId: state.activeId, browserId: state.browser.tabs.find((tab) => tab.url)?.id }
  })
  // A value in the actual native page must survive going away and returning.
  await electron.evaluate(({ webContents }) => {
    const native = webContents.getAllWebContents().find((contents) => contents.getURL().includes('/browser-test'))
    return native.executeJavaScript('window.projectMarker = "PRESERVED_NATIVE_PAGE"')
  })
  await selectProject('second-test')
  assert.equal(await page.getByRole('tab').count(), 0, 'New project starts with its own empty tab list')
  assert.equal(await page.locator('[data-slot="terminal-panel"]:visible').count(), 0)
  assert.equal(await page.getByText('A real project file', { exact: true }).isVisible(), false)
  await page.getByRole('button', { name: 'Files', exact: true }).click()
  await page.getByRole('button', { name: 'second.txt', exact: true }).click()
  await page.getByText('Only the second project', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'New tab', exact: true }).click()
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  await page.getByText(/powershell.exe.*second-project|pwsh.exe.*second-project/).waitFor()
  const secondInput = page.locator('[data-slot="terminal-panel"]:visible .xterm-helper-textarea')
  await secondInput.pressSequentially("Write-Output ('SECOND_' + 'PROJECT')", { delay: 5 }); await secondInput.press('Enter')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="terminal-panel"] .xterm-screen')].some((el) => el.textContent.includes('SECOND_PROJECT')))
  await page.screenshot({ path: path.join(output, 'isolated-second-project.png') })
  await selectProject('native-test')
  assert.equal(await page.getByRole('combobox', { name: 'Terminal shell', exact: true }).inputValue(), 'cmd')
  await page.getByText(/cmd.exe.*selected-project/).waitFor()
  assert.equal(await page.locator('[data-slot="terminal-panel"]:visible').count(), 1)
  const restored = await page.evaluate(async () => {
    const { useWorkspace } = await import('/src/features/workspace/store.ts')
    const state = useWorkspace.getState()
    return { ids: state.tabs.map((tab) => tab.id), activeId: state.activeId }
  })
  assert.deepEqual(restored, { ids: primaryState.ids, activeId: primaryState.activeId })
  // Same-project chat/new-chat selection must not recreate the pane or PTY.
  await selectProject('native-test')
  await input.pressSequentially('echo STILL_SAME_TERMINAL', { delay: 5 }); await input.press('Enter')
  await page.waitForFunction(() => document.querySelector('[data-slot="terminal-panel"]:not([hidden]) .xterm-screen')?.textContent?.includes('STILL_SAME_TERMINAL'))
  await page.getByRole('tab').filter({ hasText: 'Files' }).click()
  await page.getByText('A real project file', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'hello.txt', exact: true }).getAttribute('aria-pressed'), 'true')
  // Each project owns its review scope, selection and tracked changes.
  await page.evaluate(async ({ primary, secondary }) => {
    const { getProjectChangesStore } = await import('/src/features/workspace/changes-store.ts')
    const { fileChangeResult } = await import('/@fs/' + primary.root.replaceAll('\\', '/') + '/src/shared/tool-results.ts')
    const a = getProjectChangesStore('native-test').getState()
    const b = getProjectChangesStore('second-test').getState()
    a.remember('a-change', fileChangeResult('a.ts', primary.path, 'const a = 1', 'const a = 2', false))
    b.remember('b-change', fileChangeResult('b.ts', secondary, '', 'const b = true', true))
    a.setScope('history'); a.select('a-change')
    b.setScope('last-turn')
  }, { primary: { root, path: project }, secondary: secondProject })
  await selectProject('second-test')
  await page.getByRole('tab').filter({ hasText: 'Files' }).click()
  await page.getByText('Only the second project', { exact: true }).waitFor()
  const isolatedChanges = await page.evaluate(async () => {
    const { useChanges } = await import('/src/features/workspace/changes-store.ts')
    const state = useChanges.getState()
    return { paths: state.entries.map((entry) => entry.path), scope: state.scope }
  })
  assert.deepEqual(isolatedChanges, { paths: ['b.ts'], scope: 'last-turn' })
  // Projectless chats have a separate empty workspace too.
  await selectProject(null)
  assert.equal(await page.getByRole('tab').filter({ hasText: /Files|Terminal|Changes|Local browser/ }).count(), 0)
  await selectProject('native-test')
  assert.equal(await page.getByRole('tab').filter({ hasText: 'Files' }).getAttribute('aria-selected'), 'true')
  const primaryChanges = await page.evaluate(async () => {
    const { useChanges } = await import('/src/features/workspace/changes-store.ts')
    const state = useChanges.getState()
    return { paths: state.entries.map((entry) => entry.path), scope: state.scope, selected: state.selectedId }
  })
  assert.deepEqual(primaryChanges, { paths: ['a.ts'], scope: 'history', selected: 'a-change' })
  // A native create resolving after a project switch must stay with its origin.
  const delayed = await page.evaluate(async (target) => {
    const { useWorkspace } = await import('/src/features/workspace/store.ts')
    const { useChatPrefs } = await import('/src/features/chat/chat-store.ts')
    const before = useWorkspace.getState().tabs.map((tab) => tab.id)
    const pending = useWorkspace.getState().openBrowser(target)
    useChatPrefs.getState().setProjectId('second-test')
    const expectedActive = useWorkspace.getState().activeId
    await pending
    const state = useWorkspace.getState()
    return {
      currentIds: state.tabs.map((tab) => tab.id), expectedActive, activeId: state.activeId,
      created: state.parked['native-test'].tabs.filter((tab) => !before.includes(tab.id)),
      allIds: state.parked['native-test'].tabs.map((tab) => tab.id),
    }
  }, url + '/browser-test?late')
  assert.equal(delayed.activeId, delayed.expectedActive)
  assert.equal(delayed.created.length, 1)
  assert.equal(delayed.created[0].projectId, 'native-test')
  assert.equal(delayed.currentIds.includes(delayed.created[0].id), false)
  assert.equal(new Set(delayed.allIds).size, delayed.allIds.length)
  // A popup from a parked native page inherits its original project.
  const beforePopup = await page.evaluate(() => window.desktop.browser.getState())
  await electron.evaluate(({ webContents }) => webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/browser-test')).executeJavaScript('window.open(location.href + "?popup")'))
  await page.waitForFunction((count) => window.desktop.browser.getState().then((state) => state.tabs.length === count + 1), beforePopup.tabs.length)
  const popupState = await page.evaluate(() => window.desktop.browser.getState())
  const popup = popupState.tabs.find((tab) => !beforePopup.tabs.some((old) => old.id === tab.id))
  assert.equal(popup.projectId, 'native-test')
  assert.equal(popupState.activeId, null, 'A background project popup must not become the native foreground tab')
  await selectProject('native-test')
  const nativeMarker = await electron.evaluate(({ webContents }) => webContents.getAllWebContents().find((contents) => contents.getURL().endsWith('/browser-test')).executeJavaScript('window.projectMarker'))
  assert.equal(nativeMarker, 'PRESERVED_NATIVE_PAGE')
  await page.screenshot({ path: path.join(output, 'restored-first-project.png') })
  // Main process validates missing working directories and protects project reads.
  await assert.rejects(() => page.evaluate((directory) => window.desktop.terminal.create(directory), path.join(temp, 'missing')))
  await assert.rejects(() => page.evaluate((directory) => window.desktop.files.read(directory, '../outside.txt'), project))
  assert.deepEqual(errors, [])
  console.log('PASS: separate window bar, four-option chooser, native browser navigation and recents, real project file preview, PowerShell/CMD PTY, tab persistence, resize/full view, invalid path handling, isolated project/projectless workspaces, live PTY preservation, selected files, review scopes and native browser DOM preservation.')
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  throw error
} finally {
  await electron?.close()
  await server?.close()
  await rm(temp, { recursive: true, force: true })
}
