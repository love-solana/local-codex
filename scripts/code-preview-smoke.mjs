import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'out/code-preview-verification')
await mkdir(output, { recursive: true })
const server = await createServer({ configFile: false, root, cacheDir: path.join(output, 'vite-cache'), resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, plugins: [react(), tailwindcss(), { name: 'code-preview', configureServer(server) { server.middlewares.use('/code-preview', async (_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/code-preview', '<!doctype html><html><head><title>Code preview verification</title></head><body><div id="root"></div><script type="module" src="/scripts/fixtures/code-preview.tsx"></script></body></html>')) }) } }], server: { host: '127.0.0.1', port: 0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const url = `http://127.0.0.1:${server.httpServer.address().port}/code-preview`
  await page.goto(url)
  for (const name of ['export_blackwell.py', 'workspace-main.ts', 'example.js', 'Example.java', 'main.rs', 'main.c', 'app.tsx']) {
    const file = page.getByRole('button', { name, exact: true })
    await file.click()
    assert.equal(await file.getAttribute('aria-pressed'), 'true')
    assert.ok(await file.locator('svg').count())
    const preview = page.locator('pre[data-language]').last()
    await preview.locator('.token.keyword').first().waitFor()
    assert.ok(await preview.locator('.source-line-number').count())
  }
  await page.getByRole('button', { name: 'export_blackwell.py', exact: true }).click()
  const chat = page.locator('.aui-md')
  await chat.locator('pre[data-language="python"] .token.string').first().waitFor()
  assert.match(await chat.locator('pre[data-language="python"] code').textContent(), /pd\n\n# NVIDIA/, 'Blank source lines must not gain extra newlines')
  const keywordColors = await page.locator('pre[data-language="python"]').evaluateAll((blocks) => blocks.map((block) => getComputedStyle(block.querySelector('.token.keyword')).color))
  assert.equal(new Set(keywordColors).size, 1, 'Chat and Files must use the same token colors')
  await page.screenshot({ path: path.join(output, 'files-and-chat-dark.png') })
  await page.getByRole('button', { name: 'unknown.xyz', exact: true }).click()
  assert.match(await page.locator('pre[data-language="xyz"]').innerText(), /<script>/)
  assert.equal(await page.locator('pre[data-language="xyz"] script').count(), 0)
  const multiline = await page.evaluate(() => window.previewTokenize('/* first\nsecond */\nconst value = "hello"', 'ts'))
  assert.ok(multiline[1].some((token) => token.types.includes('comment')))
  await page.goto(url + '?diff')
  const diff = page.getByRole('region', { name: 'src/workspace-main.ts diff' })
  await diff.locator('.diff-added .token.keyword').first().waitFor()
  assert.ok(await diff.locator('.diff-removed .diff-word').count())
  assert.ok(await diff.locator('.diff-added .diff-word').count())
  const colors = await diff.evaluate((element) => ['.diff-added', '.diff-removed'].map((selector) => getComputedStyle(element.querySelector(selector)).backgroundColor))
  assert.notEqual(colors[0], colors[1])
  await page.screenshot({ path: path.join(output, 'changes-dark.png') })
  await page.evaluate(() => document.documentElement.classList.remove('dark'))
  await page.screenshot({ path: path.join(output, 'changes-light.png') })
  assert.deepEqual(errors, [])
  console.log('PASS: Python, TS, JS, Java, Rust, C, TSX; file icons, line numbers, selection, chat fences, matching colors, multiline tokens, safe fallback, diff syntax and word highlights, dark/light themes.')
  console.log(`Screenshots: ${output}`)
} finally {
  await browser?.close()
  await server.close()
}
