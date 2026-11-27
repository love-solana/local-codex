import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'out/attachment-verification')
const profile = path.join(output, `profile-${Date.now()}`)
await mkdir(profile, { recursive: true })
const image = path.join(output, 'preview.png')
const file = path.join(output, 'notes.txt')
await writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'))
await writeFile(file, 'Attachment regression test')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
let app
try {
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--user-data-dir=${profile}`], env, cwd: root })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const menu = page.getByRole('button', { name: 'Add attachments and MCPs' })
  await menu.waitFor({ timeout: 60000 })
  const choose = async (files) => {
    await menu.click()
    const opened = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Upload or add files' }).click()
    const chooser = await opened
    await page.getByRole('button', { name: 'Upload or add files' }).waitFor({ state: 'hidden' })
    await chooser.setFiles(files)
  }
  const secondImage = path.join(output, 'second.png')
  await writeFile(secondImage, await (await import('node:fs/promises')).readFile(image))
  await choose([image, file, secondImage])
  const attachments = page.locator('.aui-composer-attachments .aui-attachment-root')
  await attachments.nth(1).waitFor({ timeout: 5000 })
  assert.equal(await attachments.count(), 3)
  await page.getByRole('button', { name: 'Preview preview.png', exact: true }).waitFor()
  await page.waitForFunction(() => {
    const image = document.querySelector('.aui-composer-attachments img')
    return image?.complete && image.naturalWidth > 0
  })
  await page.getByRole('button', { name: 'Preview preview.png', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const bounds = await dialog.boundingBox()
  const viewport = page.viewportSize() ?? { width: 1440, height: 900 }
  assert.ok(bounds.width > viewport.width * 0.9)
  await page.getByRole('button', { name: 'Next image', exact: true }).click()
  await dialog.getByText('second.png', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Previous image', exact: true }).click()
  await dialog.getByText('preview.png', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Remove second.png', exact: true }).click()
  await page.getByRole('button', { name: 'Remove notes.txt', exact: true }).click()
  assert.equal(await attachments.count(), 1)
  await choose([file])
  await attachments.nth(1).waitFor({ timeout: 5000 })
  await page.screenshot({ path: path.join(output, 'verified.png') })
  assert.deepEqual(errors, [])
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true)
  console.log('PASS: built Electron app, actual file chooser after menu unmount, image preview decoded, file attached, removal and reattachment. Isolated profile; no messages sent.')
} finally {
  await app?.close()
}
