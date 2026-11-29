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
  await page.getByRole('button', { name: 'Ran 1 command', exact: true }).click()
  await page.getByRole('button', { name: 'cargo check', exact: true }).click()
  await page.getByText('Failed · exit 101').waitFor()
  await page.getByRole('button', { name: /Explored 1 file, 1 search/ }).click()
  await page.getByRole('button', { name: /Searched for “main”/ }).click()
  await page.getByText('src/main.rs:1: fn main() {', { exact: true }).waitFor()
  assert.equal(await page.getByText('Result:', { exact: true }).count(), 0)
  const renderers = await page.evaluate(async () => Object.keys((await import('/src/renderer/src/features/chat/tool-details.tsx')).TOOL_DETAIL_COMPONENTS))
  assert.equal(renderers.length, 24)
  assert.ok(renderers.includes('read_files_by_python'))
  await page.goto(`http://127.0.0.1:${address.port}/tool-preview?state=approval`)
  await page.getByRole('button', { name: 'Allow', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Deny', exact: true }).waitFor()
  await page.getByText('Waiting to run', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'approval.png') })
  await page.goto(`http://127.0.0.1:${address.port}/tool-preview?state=streaming`)
  await page.waitForFunction(() => typeof window.startToolPreview === 'function')
  await page.evaluate(() => window.startToolPreview())
  const liveGroup = page.locator('[data-slot="tool-group-trigger"]')
  await liveGroup.filter({ hasText: '1 browser action' }).waitFor()
  assert.equal(await liveGroup.getAttribute('aria-expanded'), 'false', 'Running groups start collapsed')
  await liveGroup.click()
  await page.locator('[data-tool-icon="browser_open"][data-running="true"]').first().waitFor()
  await page.evaluate(() => window.advanceToolPreview())
  await page.waitForFunction(() => !document.querySelector('[data-tool-icon][data-running="true"]'))
  assert.equal(await liveGroup.getAttribute('aria-expanded'), 'true', 'Finishing a step preserves user choice')
  await page.evaluate(() => window.advanceToolPreview())
  await liveGroup.filter({ hasText: '2 browser actions' }).waitFor()
  await page.locator('[data-tool-icon="browser_click"][data-running="true"] .agent-click-rings').first().waitFor()
  await page.locator('[data-slot="tool-fallback-trigger"] [data-tool-icon="browser_click"][data-running="true"]').waitFor()
  assert.equal(await liveGroup.getAttribute('aria-expanded'), 'true', 'A new step preserves user choice')
  await page.screenshot({ path: path.join(output, 'animated-click.png') })
  await liveGroup.click()
  await page.evaluate(() => window.advanceToolPreview())
  await page.waitForFunction(() => !document.querySelector('[data-tool-icon][data-running="true"]'))
  assert.equal(await liveGroup.getAttribute('aria-expanded'), 'false')
  await liveGroup.click()
  await page.evaluate(() => window.advanceToolPreview())
  await page.getByText('Streaming response begins.', { exact: true }).waitFor()
  assert.equal(await liveGroup.getAttribute('aria-expanded'), 'false', 'The prior chain closes when response text starts')
  await liveGroup.click()
  await page.evaluate(() => window.advanceToolPreview())
  await page.getByText('Streaming response begins. Finished.', { exact: true }).waitFor()
  assert.equal(await liveGroup.getAttribute('aria-expanded'), 'true', 'Reading an old chain remains possible during text streaming')
  await page.goto(`http://127.0.0.1:${address.port}/tool-preview?state=long-list`)
  await page.getByRole('button', { name: '23 browser actions' }).waitFor()
  const animateGroup = async (opening) => {
    const samples = await page.evaluate(async () => {
      const trigger = document.querySelector('[data-slot="tool-group-trigger"]')
      const panel = document.querySelector('[data-slot="tool-group-content"]')
      const rows = [...panel.querySelectorAll('[data-slot="tool-fallback-root"]')]
      const frames = []
      const started = performance.now()
      trigger.click()
      await new Promise(resolve => {
        const sample = () => {
          const style = getComputedStyle(rows[5])
          frames.push({ elapsed: performance.now() - started, height: panel.getBoundingClientRect().height, filter: style.filter, opacity: style.opacity, transform: style.transform })
          if (performance.now() - started < 550) requestAnimationFrame(sample)
          else resolve()
        }
        requestAnimationFrame(sample)
      })
      return { frames, sameRows: rows.every((row, index) => panel.querySelectorAll('[data-slot="tool-fallback-root"]')[index] === row) }
    })
    assert.equal(samples.sameRows, true, 'Toggling must preserve mounted action rows')
    assert.ok(samples.frames.every(frame => frame.filter === 'none' && frame.opacity === '1' && frame.transform === 'none'), 'Rows must not replay blur/fade/slide animations')
    const heights = samples.frames.map(frame => frame.height)
    for (let index = 1; index < heights.length; index++) {
      assert.ok(opening ? heights[index] >= heights[index - 1] - 1 : heights[index] <= heights[index - 1] + 1, `Panel reversed direction: ${JSON.stringify(samples.frames)}`)
    }
    assert.ok(heights.some(height => height > 20), 'Measure actual dropdown motion')
    const settled = samples.frames.filter(frame => frame.elapsed >= 450)
    assert.ok(settled.every(frame => Math.abs(frame.height - heights.at(-1)) < 1), 'Dropdown must settle in under 500ms')
    assert.ok(opening ? heights.at(-1) > 500 : heights.at(-1) === 0)
  }
  await animateGroup(true)
  await animateGroup(false)
  await animateGroup(true)
  await page.screenshot({ path: path.join(output, 'smooth-browser-actions.png') })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.getByRole('button', { name: '23 browser actions' }).click()
  await page.waitForFunction(() => document.querySelector('[data-slot="tool-group-content"]').hidden)
  assert.equal(await page.locator('[data-slot="tool-group-content"]').evaluate(panel => getComputedStyle(panel).transitionDuration), '0s')
  await page.goto(`http://127.0.0.1:${address.port}/tool-preview?state=mcp`)
  await page.getByRole('button', { name: /Used MCP integration · 4 steps/ }).click()
  const connect = page.getByRole('button', { name: 'Catia connect', exact: true })
  await connect.click()
  const connectDetails = connect.locator('..').locator('[data-slot="generic-tool-details"]')
  await connectDetails.getByText('Launched new CATIA V5 instance (CATIA V5)', { exact: true }).waitFor()
  assert.doesNotMatch(await connectDetails.innerText(), /serverId|arguments|JSON|Raw response|Input|Output/)
  await page.getByRole('button', { name: 'Create Sketch', exact: true }).click()
  await page.getByText('created: true\nradius: 100', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Export document · failed', exact: true }).click()
  await page.getByText(/Document is unavailable/).first().waitFor()
  await page.getByRole('button', { name: 'Validate mesh geometry', exact: true }).click()
  assert.ok(await page.locator('[data-tool-icon="call_mcp_tool"] svg.lucide-mcp-connection').count() >= 2)
  // Return to the first call for a useful review screenshot.
  await connect.scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(output, 'mcp-details.png'), fullPage: true })
  await page.setViewportSize({ width: 900, height: 900 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false)
  assert.deepEqual(errors, [])
  console.log('Verified all 23 renderers, grouping, shell output and failures, search details, file links, right-side diff/file views, and approval controls.')
  console.log(`Screenshots: ${output}`)
} finally {
  await browser?.close()
  await server.close()
}
