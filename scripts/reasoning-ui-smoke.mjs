import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ configFile: false, root, cacheDir: path.join(root, 'out/reasoning-verification/vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), {
  name: 'reasoning-preview', configureServer(server) {
    server.middlewares.use('/reasoning-preview', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html')
      res.end(await server.transformIndexHtml('/reasoning-preview', '<html><body><div id="root"></div><script type="module" src="/scripts/fixtures/reasoning-ui.tsx"></script></body></html>'))
    })
  }
}], server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 850, height: 600 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/reasoning-preview`)
  await page.evaluate(async () => {
    const { useChatData } = await import('/src/renderer/src/features/chat/chat-store.ts')
    const original = useChatData.getState().models
    let opens = 0
    useChatData.setState({ async loadModels(refresh) {
      if (!refresh) return
      opens++
      if (opens === 1) {
        useChatData.setState({ modelsLoading: true })
        await new Promise((resolve) => window.addEventListener('finish-model-refresh', resolve, { once: true }))
      }
      useChatData.setState({ models: [...original, {
        providerId: 'local', providerName: 'Local test provider', kind: 'openai-compatible',
        models: opens === 1 ? [] : [{ id: 'recovered-model', name: 'Recovered model' }],
        error: opens === 1 ? 'offline' : undefined
      }], modelsLoading: false })
    } })
  })
  const picker = page.getByRole('button', { name: 'Select reasoning effort', exact: true })
  await picker.click()
  await page.getByRole('button', { name: 'Choose model', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'Refreshing models…' }).waitFor()
  await page.getByRole('button', { name: 'custom', exact: true }).waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('finish-model-refresh')))
  await page.getByText('Unavailable', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'custom', exact: true }).click()
  await page.getByRole('button', { name: 'Max', exact: true }).click()
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), 'Max')
  await page.getByRole('slider').focus()
  await page.keyboard.press('ArrowLeft')
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), 'High')
  await mkdir(path.join(root, 'out/reasoning-verification'), { recursive: true })
  await page.getByRole('button', { name: 'Choose model', exact: true }).click()
  await page.getByRole('button', { name: 'recovered-model', exact: true }).waitFor()
  assert.equal(await page.getByText('Unavailable', { exact: true }).count(), 0)
  await page.getByText('Google Gemini', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(root, 'out/reasoning-verification/models.png'), animations: 'disabled' })
  await page.getByRole('button', { name: 'gemini-3.5-flash', exact: false }).click()
  assert.equal(await page.getByRole('slider').getAttribute('max'), '3')
  await page.getByRole('button', { name: 'Low', exact: true }).click()
  await page.getByRole('button', { name: 'Choose model', exact: true }).click()
  await page.getByRole('button', { name: 'custom', exact: true }).click()
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), 'High')
  await page.screenshot({ path: path.join(root, 'out/reasoning-verification/picker.png') })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Plain model', exact: true }).click()
  assert.equal(await picker.count(), 0)
  await page.getByRole('button', { name: 'Custom model', exact: true }).click()
  await picker.click()
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), 'High')
  await page.getByRole('button', { name: 'Reset reasoning effort' }).click()
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), 'Provider default')
  await page.getByRole('button', { name: 'Choose model', exact: true }).click()
  await page.getByRole('button', { name: 'qwen3.8-flash-next-iq3_xxs', exact: true }).click()
  const fill = page.locator('[data-slot="reasoning-slider-fill"]')
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuetext'), 'Provider default')
  assert.equal(await fill.evaluate((element) => element.style.width), '25%', 'Initial provider default must fill to the visible thumb')
  await page.getByRole('button', { name: 'Medium', exact: true }).click()
  assert.equal(await fill.evaluate((element) => element.style.width), '50%')
  await page.getByRole('button', { name: 'Low', exact: true }).click()
  assert.equal(await fill.evaluate((element) => element.style.width), '25%')
  await page.getByRole('button', { name: 'Reset reasoning effort' }).click()
  assert.equal(await fill.evaluate((element) => element.style.width), '25%')
  await page.screenshot({ path: path.join(root, 'out/reasoning-verification/local-initial.png'), animations: 'disabled' })
  assert.deepEqual(errors, [])
  console.log('Combined picker: nested provider/model selection, custom levels, slider keyboard input, model switching and reset passed.')
} finally {
  await browser?.close()
  await server.close()
}
