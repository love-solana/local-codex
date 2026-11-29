// Run after dist:dir, or pass the path to another unpacked Windows app.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const executablePath = path.resolve(process.argv[2] || path.join(root, 'dist/win-unpacked/Electron Browser Builtin.exe'))
const profile = await mkdtemp(path.join(tmpdir(), 'ebb-packaged-terminal-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], env, timeout: 30000 })
try {
  const metadata = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, path: app.getAppPath() }))
  assert.equal(metadata.packaged, true)
  assert.ok(metadata.path.endsWith('app.asar'), metadata.path)
  const page = await app.firstWindow()
  page.setDefaultTimeout(30000)
  await page.getByRole('button', { name: 'Terminal', exact: true }).click()
  const panel = page.locator('[data-slot="terminal-panel"]:visible')
  const input = panel.locator('.xterm-helper-textarea')
  const outputContains = (text) => page.waitForFunction((expected) =>
    [...document.querySelectorAll('[data-slot="terminal-panel"] .xterm-screen')].some((el) => el.textContent.includes(expected)), text)
  await panel.getByText(/(?:powershell|pwsh)\.exe/i).waitFor()
  await page.waitForFunction(() => /PS [^>]*>/.test(document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent || ''))
  // Split markers so echoed input cannot satisfy the output assertion.
  await input.pressSequentially("Write-Output ('PACKAGED_PS_' + 'READY')", { delay: 5 })
  await input.press('Enter')
  await outputContains('PACKAGED_PS_READY')
  await page.setViewportSize({ width: 1100, height: 700 })
  await page.evaluate(() => window.dispatchEvent(new Event('resize')))
  await input.pressSequentially("Write-Output ('RESIZED_' + 'READY')", { delay: 5 })
  await input.press('Enter')
  await outputContains('RESIZED_READY')
  await panel.getByRole('combobox', { name: 'Terminal shell', exact: true }).selectOption('cmd')
  await panel.getByText(/cmd\.exe/i).waitFor()
  await page.waitForFunction(() => /[A-Z]:\\[^>]*>/i.test(document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent || ''))
  await input.pressSequentially('set "EBB_SMOKE=PACKAGED_CMD_"', { delay: 5 })
  await input.press('Enter')
  await input.pressSequentially('echo %EBB_SMOKE%READY', { delay: 5 })
  await input.press('Enter')
  await outputContains('PACKAGED_CMD_READY')
  await input.pressSequentially('exit', { delay: 5 })
  await input.press('Enter')
  await panel.getByRole('status').filter({ hasText: 'Terminal exited · code 0' }).waitFor()
  await panel.getByRole('button', { name: 'Restart terminal' }).click()
  await panel.getByRole('status').waitFor({ state: 'hidden' })
  await page.waitForFunction(() => /[A-Z]:\\[^>]*>/i.test(document.querySelector('[data-slot="terminal-panel"] .xterm-screen')?.textContent || ''))
  await input.pressSequentially('set "EBB_SMOKE=RESTART_"', { delay: 5 })
  await input.press('Enter')
  await input.pressSequentially('echo %EBB_SMOKE%READY', { delay: 5 })
  await input.press('Enter')
  await outputContains('RESTART_READY')
  assert.equal(await panel.getByRole('alert').count(), 0)
  await page.screenshot({ path: path.join(profile, 'terminal.png') })
  console.log('PASS: packaged ASAR app — PowerShell, CMD, resize, exit and restart')
  console.log(`App: ${metadata.path}\nScreenshot/profile: ${profile}`)
} catch (error) {
  const page = await app.firstWindow()
  await page.screenshot({ path: path.join(profile, 'failure.png') }).catch(() => {})
  console.error(`Failed test profile: ${profile}`)
  throw error
} finally {
  await app.close()
}
