// Drives the built Electron app end to end with a throwaway profile and the scripted mock LLM.
// Usage: npm run build && node scripts/e2e-app.mjs   (screenshots go to the temp dir printed at the end)
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { _electron as electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const electronPath = require('electron')
const profile = mkdtempSync(path.join(os.tmpdir(), 'ebb-e2e-'))
const shots = path.join(profile, 'shots')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = (label) => console.log(`\n=== ${label}`)

const mock = spawn(process.execPath, [path.join(root, 'scripts/mock-llm.mjs')], { stdio: ['ignore', 'pipe', 'inherit'] })
const mockPort = await new Promise((resolve) => mock.stdout.on('data', (d) => /MOCK_LLM_LISTENING (\d+)/.test(d) && resolve(Number(RegExp.$1))))

const app = await electron.launch({ executablePath: electronPath, args: ['.', `--user-data-dir=${profile}`], cwd: root })
let failed = false
try {
  const win = await app.firstWindow()
  win.on('console', (msg) => msg.type() === 'error' && console.log('[renderer error]', msg.text().slice(0, 300)))
  win.on('pageerror', (err) => console.log('[page error]', err.message.slice(0, 500)))
  await win.waitForLoadState('domcontentloaded')
  await sleep(3000)
  await win.screenshot({ path: path.join(shots, '0-boot.png') })
  console.log('boot DOM length:', await win.evaluate(() => document.getElementById('root')?.innerHTML.length ?? -1))

  step('wait for services')
  let state
  for (let i = 0; i < 120; i++) {
    state = await win.evaluate(() => window.desktop.services.getState())
    if (state.services.length === 3 && state.services.every((s) => s.state === 'running')) break
    await sleep(500)
  }
  console.log(state.services.map((s) => `${s.name}:${s.state}${s.error ? ` (${s.error})` : ''}`).join('  '))
  if (!state.services.every((s) => s.state === 'running')) throw new Error('services did not start')

  const api = async (base, p, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(state[base] + p, { method, headers: { Authorization: `Bearer ${state.uiToken}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    return res.json()
  }
  const provider = await api('backendUrl', '/providers', { name: 'Mock LLM', kind: 'openai-compatible', base_url: `http://127.0.0.1:${mockPort}/v1`, models: null })
  await api('backendUrl', '/settings', { default_model: { provider_id: provider.id, model_id: 'mock-agent' } }, 'PUT')
  const project = await api('backendUrl', '/projects', { path: root })
  await win.evaluate((id) => {
    const prefs = JSON.parse(localStorage.getItem('chat:prefs') ?? '{"state":{},"version":0}')
    prefs.state = { ...prefs.state, projectId: id, model: null, autoApprove: false, mode: 'chat' }
    localStorage.setItem('chat:prefs', JSON.stringify(prefs))
  }, project.id)
  await win.reload()
  await win.waitForSelector('textarea[aria-label="Message input"]', { timeout: 30000 })
  await sleep(1500)
  await win.screenshot({ path: path.join(shots, '1-welcome.png') })

  const send = async (text) => {
    const input = win.locator('textarea[aria-label="Message input"]')
    await input.fill(text)
    await input.press('Enter')
  }
  const waitText = async (needle, timeout = 60000) => {
    await win.waitForFunction((n) => document.body.innerText.includes(n), needle, { timeout })
  }

  step('chat mode: browser_open + browser_snapshot via ToolLoopAgent')
  await send('Open example [[tool:browser_open {"url":"https://example.com"}]] [[tool:browser_snapshot {}]]')
  await waitText('Tool result:')
  await sleep(1000)
  const tabs = await win.evaluate(() => window.desktop.browser.getState())
  console.log('browser tabs:', tabs.tabs.map((t) => `${t.title} ${t.url}`))
  await win.screenshot({ path: path.join(shots, '2-chat-browser.png') })

  step('agent mode: snapshot + click via WorkflowAgent')
  await win.getByRole('button', { name: 'Agent', exact: true }).click()
  await win.getByRole('button', { name: 'New chat' }).first().click()
  await sleep(500)
  await send('Follow the link [[tool:browser_snapshot {}]] [[tool:browser_click {"ref":"e1"}]]')
  await waitText('Tool result:', 90000)
  await sleep(1500)
  const after = await win.evaluate(() => window.desktop.browser.getState())
  console.log('after click:', after.tabs.map((t) => t.url))
  await win.screenshot({ path: path.join(shots, '3-agent-click.png') })

  step('approval gate: run_python without auto-approve')
  await win.getByRole('button', { name: 'Chat', exact: true }).click()
  await win.getByRole('button', { name: 'New chat' }).first().click()
  await sleep(500)
  await send('Calculate [[tool:run_python {"code":"print(6*7)"}]]')
  const approve = win.getByRole('button', { name: /^(Approve|Allow)/ }).first()
  await approve.waitFor({ timeout: 30000 })
  await win.screenshot({ path: path.join(shots, '4-approval.png') })
  await approve.click()
  await waitText('"stdout":"42', 60000).catch(async () => waitText('42', 30000))
  await sleep(800)
  await win.screenshot({ path: path.join(shots, '5-approved.png') })

  step('persistence: threads survive a reload')
  await sleep(2500)
  const threads = await api('backendUrl', '/threads')
  console.log('threads in DB:', threads.map((t) => `${t.mode}:${t.title ?? '(untitled)'}`))
  const msgs = await api('backendUrl', `/threads/${threads[0].id}/messages`)
  console.log('messages in newest thread:', msgs.length)
  await win.reload()
  await win.waitForSelector('textarea[aria-label="Message input"]', { timeout: 30000 })
  await sleep(1500)
  await win.screenshot({ path: path.join(shots, '6-after-reload.png') })

  step('settings dialog')
  await win.getByRole('button', { name: 'Settings' }).click()
  await sleep(800)
  await win.screenshot({ path: path.join(shots, '7-settings.png') })
  await win.keyboard.press('Escape')
} catch (err) {
  failed = true
  console.error('\nE2E FAILED:', err.message)
  await (await app.firstWindow()).screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
} finally {
  await app.close().catch(() => {})
  mock.kill()
  console.log(`\nscreenshots: ${shots}`)
  process.exitCode = failed ? 1 : 0
}
