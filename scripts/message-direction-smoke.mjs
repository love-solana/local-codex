import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'out/message-direction-verification')
await mkdir(output, { recursive: true })
const server = await createServer({ configFile: false, root, cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
  name: 'message-direction-preview', configureServer(server) {
    server.middlewares.use('/direction-preview', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html')
      res.end(await server.transformIndexHtml('/direction-preview', '<html><body><div id="root"></div><script type="module" src="/scripts/fixtures/message-direction.tsx"></script></body></html>'))
    })
  },
}], server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
  const errors = [], calls = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => { if (request.url().includes('/api/chat')) calls.push(request.url()) })
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/direction-preview`)
  const toggle = page.getByRole('button', { name: 'Right-to-left messages', exact: true })
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false', 'No automatic language detection')
  await toggle.click()
  for (const selector of ['.aui-user-message-content', '[data-slot="aui_assistant-message-content"] .aui-md', '.aui-md h2', '.aui-md ol']) {
    const targets = page.locator(selector)
    assert.ok(await targets.count() > 0, selector)
    assert.ok((await targets.evaluateAll((elements) => elements.map((element) => getComputedStyle(element).direction))).every((value) => value === 'rtl'), selector)
  }
  assert.ok((await page.locator('.aui-md pre').evaluateAll((elements) => elements.map((element) => getComputedStyle(element).direction))).every((value) => value === 'ltr'))
  await page.locator('[data-slot="aui_thread-viewport"]').evaluate((element) => { element.scrollTop = 0 })
  await page.locator('.aui-md h2').first().scrollIntoViewIfNeeded()
  await page.locator('.aui-md h2').first().waitFor({ state: 'visible' })
  await page.waitForFunction(() => {
    const heading = document.querySelector('.aui-md h2')?.getBoundingClientRect()
    return heading && heading.top >= 40 && heading.bottom < innerHeight - 180
  })
  const user = page.locator('[data-slot="aui_user-message-root"]').first()
  await page.locator('header').hover()
  assert.equal(await user.locator('time').isVisible(), false, 'User time is hidden until hover')
  assert.equal(await user.locator('.aui-user-action-copy').isVisible(), false, 'User actions are hidden until hover')
  await user.locator('.aui-user-message-content').hover()
  const copy = user.getByRole('button', { name: 'Copy message', exact: true })
  const edit = user.getByRole('button', { name: 'Edit', exact: true })
  const bubble = await user.locator('.aui-user-message-content').boundingBox()
  const copyBox = await copy.boundingBox(), editBox = await edit.boundingBox()
  assert.ok(await copy.isVisible() && await edit.isVisible() && await user.locator('time').isVisible())
  await page.mouse.move(bubble.x + bubble.width / 2, copyBox.y + copyBox.height / 2)
  assert.ok(await copy.isVisible(), 'Actions remain visible in the space under the bubble')
  assert.ok(copyBox.y >= bubble.y + bubble.height, 'Actions sit below the bubble')
  assert.ok(Math.abs(copyBox.y - editBox.y) < 2 && editBox.x > copyBox.x, 'Copy/edit are horizontal')
  assert.equal(await user.locator('time').getAttribute('datetime'), '2026-12-01T19:18:00.000Z')
  const assistantTime = page.locator('[data-slot="aui_assistant-message-footer"] time').first()
  assert.equal(await assistantTime.getAttribute('datetime'), '2026-12-01T19:23:00.000Z')
  assert.ok(await assistantTime.getAttribute('title'), 'Full date available on hover')
  assert.equal(await assistantTime.isVisible(), false, 'AI time is hidden while another message is hovered')
  const assistant = page.locator('[data-slot="aui_assistant-message-root"]').first()
  assert.ok(await assistant.locator('.aui-assistant-action-bar-root').getByRole('button', { name: 'Copy', exact: true }).isVisible(), 'AI actions stay visible without hover')
  await page.screenshot({ path: path.join(output, 'rtl.png'), animations: 'disabled' })
  await assistant.locator('.aui-md h2').hover()
  assert.ok(await assistantTime.isVisible(), 'AI time appears on reply hover')
  assert.equal(await copy.isVisible(), false, 'User actions disappear when leaving the bubble and footer')
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true })
  await composer.fill('پیام تازه'); await composer.press('Enter')
  await page.getByText('پاسخ جدید برای بررسی جهت پیام.', { exact: true }).waitFor()
  assert.equal(await page.locator('.aui-user-message-content').last().evaluate((element) => getComputedStyle(element).direction), 'rtl')
  await toggle.click()
  assert.equal(await page.locator('.aui-md').last().evaluate((element) => getComputedStyle(element).direction), 'ltr')
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
  console.log('PASS: manual RTL/LTR for old, scrolled and new user/AI messages, headings and lists; code stays LTR; no chat API calls.')
} finally { await browser?.close(); await server.close() }
