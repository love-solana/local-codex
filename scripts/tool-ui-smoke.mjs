import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const output = path.join(root, 'out/tool-ui-verification')
await mkdir(output, { recursive: true })
const server = await createServer({
  configFile: false, root,
  resolve: { alias: { '@': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } },
  plugins: [react(), tailwindcss(), {
    name: 'tool-preview-html',
    configureServer(server) {
      server.middlewares.use('/tool-preview', async (_req, res) => {
        const html = await server.transformIndexHtml('/tool-preview', '<!doctype html><html><head><title>Tool UI preview</title></head><body><div id="root"></div><script type="module" src="/scripts/fixtures/tool-ui.tsx"></script></body></html>')
        res.setHeader('Content-Type', 'text/html')
        res.end(html)
      })
    },
  }],
  server: { host: '127.0.0.1', port: 0 },
})
let browser
try {
  await server.listen()
  const address = server.httpServer.address()
  browser = await chromium.launch({ executablePath: process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${address.port}/tool-preview`)
  const group = page.getByRole('button', { name: /Edited 1 file, ran 1 command/ })
  await group.waitFor()
  await page.screenshot({ path: path.join(output, 'summary.png') })
  await group.click()
  await page.getByRole('button', { name: 'cargo run', exact: true }).click()
  await page.getByText('Success · exit 0').waitFor()
  await page.getByRole('button', { name: /Edited main.rs/ }).click()
  await page.getByRole('region', { name: 'src/main.rs diff' }).waitFor()
  assert.match(await page.getByRole('region', { name: 'src/main.rs diff' }).innerText(), /Ready/)
  await page.screenshot({ path: path.join(output, 'shell-and-changes.png') })
  assert.equal(await page.getByRole('button', { name: 'File', exact: true }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Changes', exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Collapse all diffs', exact: true }).click()
  assert.equal(await page.getByRole('region', { name: 'src/main.rs diff' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Collapse all diffs', exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Expand all diffs', exact: true }).click()
  await page.getByRole('region', { name: 'src/main.rs diff' }).waitFor()
  await page.getByRole('button', { name: 'Hide changed files', exact: true }).click()
  assert.equal(await page.getByRole('textbox', { name: 'Filter changed files' }).count(), 0)
  await page.getByRole('region', { name: 'src/main.rs diff' }).waitFor()
  await page.getByRole('button', { name: 'Show changed files', exact: true }).click()
  await page.getByRole('button', { name: /main.rs.*Modified/ }).waitFor()
  await page.getByRole('button', { name: 'src', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: /main.rs.*M/ }).count(), 0)
  await page.getByRole('button', { name: 'src', exact: true }).click()
  await page.getByRole('button', { name: /Ran 1 command.*1 failed/ }).click()
  await page.getByRole('button', { name: /Command failed · cargo check/ }).click()
  await page.getByText('Failed · exit 101').waitFor()
  await page.getByRole('button', { name: /Explored 1 file, 1 search/ }).click()
  await page.getByRole('button', { name: /Searched for “main”/ }).click()
  await page.getByText('src/main.rs:1: fn main() {', { exact: true }).waitFor()
  assert.equal(await page.getByText('Result:', { exact: true }).count(), 0)
  const renderers = await page.evaluate(async () => Object.keys((await import('/src/renderer/src/features/chat/tool-details.tsx')).TOOL_DETAIL_COMPONENTS))
  assert.equal(renderers.length, 23)
  await page.goto(`http://127.0.0.1:${address.port}/tool-preview?state=approval`)
  await page.getByRole('button', { name: 'Allow', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Deny', exact: true }).waitFor()
  await page.getByText('Waiting to run', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'approval.png') })
  assert.deepEqual(errors, [])
  console.log('Verified all 23 renderers, grouping, shell output and failures, search details, file links, right-side diff/file views, and approval controls.')
  console.log(`Screenshots: ${output}`)
} finally {
  await browser?.close()
  await server.close()
}
