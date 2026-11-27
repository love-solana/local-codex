import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const profile = path.join(root, 'out/startup-verification', `profile-${Date.now()}`)
await mkdir(profile, { recursive: true })
const executablePath = createRequire(import.meta.url)('electron')
const args = [path.join(root, 'out/main/index.js'), `--user-data-dir=${profile}`]
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let first
let second
try {
  first = await _electron.launch({ executablePath, args, env })
  const page = await first.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  assert.equal(await first.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true)
  // A new launch must recover a hidden existing window instead of silently exiting.
  await first.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
  assert.equal(await first.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  second = spawn(executablePath, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  second.stdout.on('data', (data) => { output += data })
  second.stderr.on('data', (data) => { output += data })
  const exitCode = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Duplicate instance did not exit within 10 seconds')), 10_000)
    second.once('error', (error) => { clearTimeout(timeout); reject(error) })
    second.once('exit', (code) => { clearTimeout(timeout); resolve(code) })
  })
  assert.equal(exitCode, 0, output)
  assert.doesNotMatch(output, /Unable to move the cache|Unable to create cache|Gpu Cache Creation failed/)
  assert.equal(await first.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1)
  assert.equal(await first.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true)
  assert.equal(await first.evaluate(({ app }) => app.getPath('userData')), profile)
  console.log('PASS: production app opens visibly; second launch restores the hidden window and exits cleanly without cache errors or an extra window. Tested with an isolated profile.')
} finally {
  if (second && second.exitCode === null) second.kill()
  await first?.close()
}
