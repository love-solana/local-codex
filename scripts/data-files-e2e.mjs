import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, readFile, readdir, writeFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { _electron } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'out/data-files-e2e', crypto.randomUUID())
await mkdir(output, { recursive: true })
const rows = 1_100_003
const expected = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [String(i), Math.floor(rows / 7) + (i < rows % 7 ? 1 : 0)]))
const bundled = path.join(root, 'worker/runtime/ebb-worker/ebb-worker.exe')
const fixtureCode = `from pathlib import Path
import numpy as np
import pandas as pd
import openpyxl
folder = Path(${JSON.stringify(output.replaceAll('\\', '/'))})
pd.DataFrame({'X': np.arange(${rows}) % 7}).to_csv(folder / 'large.csv', index=False)
wb = openpyxl.Workbook(write_only=True)
for start, stop in [(0, 600000), (600000, ${rows})]:
    ws = wb.create_sheet()
    ws.append(('X',))
    for i in range(start, stop): ws.append((i % 7,))
wb.save(folder / 'large.xlsx')
print('Created CSV and two-sheet XLSX with ${rows} data rows each')
`
await writeFile(path.join(output, 'fixture.py'), fixtureCode)
const noPythonEnv = { ...process.env }
for (const key of Object.keys(noPythonEnv)) if (key.toLowerCase() === 'path') delete noPythonEnv[key]
noPythonEnv.PATH = process.env.SystemRoot + '\\System32'
console.log('Creating million-row fixtures with the bundled worker (no system Python on PATH)…')
const generated = spawnSync(bundled, ['--execute-script', path.join(output, 'fixture.py')], { env: noPythonEnv, windowsHide: true, encoding: 'utf8', timeout: 180000 })
assert.equal(generated.status, 0, generated.stderr)
console.log(generated.stdout.trim())
const csvCode = `from collections import Counter
import json
counts = Counter()
for chunk in pd.read_csv(next(p for p in INPUT_FILES if p.suffix == '.csv'), chunksize=100000):
    counts.update({int(k): int(v) for k, v in chunk['X'].value_counts().items()})
summary = pd.DataFrame(sorted(counts.items()), columns=['X', 'count'])
summary.to_csv(OUTPUT_DIR / 'summary.csv', index=False)
summary.to_excel(OUTPUT_DIR / 'summary.xlsx', index=False)
print(json.dumps({'rows': sum(counts.values()), 'max': max(counts), 'counts': {str(k): v for k, v in sorted(counts.items())}}))`
const excelCode = `from collections import Counter
import json
counts = Counter()
wb = openpyxl.load_workbook(next(p for p in INPUT_FILES if p.suffix == '.xlsx'), read_only=True, data_only=True)
for ws in wb.worksheets:
    values = ws.iter_rows(values_only=True)
    next(values)
    counts.update(int(row[0]) for row in values)
wb.close()
summary = pd.DataFrame(sorted(counts.items()), columns=['X', 'count'])
summary.to_csv(OUTPUT_DIR / 'summary.csv', index=False)
summary.to_excel(OUTPUT_DIR / 'summary.xlsx', index=False)
print(json.dumps({'rows': sum(counts.values()), 'max': max(counts), 'counts': {str(k): v for k, v in sorted(counts.items())}}))`
const providerRequests = []
const toolResults = []
const mock = createServer(async (req, res) => {
  const json = (value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)) }
  if (req.url === '/v1/models') return json({ data: [{ id: 'data-test', context_length: 65536 }] })
  let body = ''; for await (const part of req) body += part
  const input = JSON.parse(body || '{}')
  providerRequests.push(input)
  const resultMessage = input.messages?.findLast((m) => m.role === 'tool')
  const hasTools = input.tools?.length
  res.setHeader('Content-Type', 'text/event-stream')
  const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ id: crypto.randomUUID(), object: 'chat.completion.chunk', model: input.model, created: 1, choices: [{ index: 0, delta, finish_reason }] })}\n\n`)
  emit({ role: 'assistant', content: '' })
  if (hasTools && !resultMessage) {
    const excel = JSON.stringify(input.messages).includes('ANALYZE_EXCEL')
    emit({ tool_calls: [{ index: 0, id: crypto.randomUUID(), type: 'function', function: { name: 'read_files_by_python', arguments: JSON.stringify({ code: excel ? excelCode : csvCode, timeoutSecs: 180 }) } }] })
    emit({}, 'tool_calls')
  } else {
    if (resultMessage) {
      const result = JSON.parse(typeof resultMessage.content === 'string' ? resultMessage.content : resultMessage.content[0].text)
      toolResults.push(result)
      emit({ content: 'Analyzed 1,100,003 rows. Maximum X: 6.' })
    } else emit({ content: 'Data analysis' })
    emit({}, 'stop')
  }
  res.end('data: [DONE]\n\n')
})
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
const modelUrl = `http://127.0.0.1:${mock.address().port}/v1`
let app, worker
let workerLogs = ''
const call = async (base, pathname, token, body, method = body === undefined ? 'GET' : 'POST') => {
  const response = await fetch(base + pathname, { method, headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await response.text()
  assert.ok(response.ok, `${response.status}: ${text.slice(0, 1000)}`)
  return JSON.parse(text)
}
try {
  // Exercise the frozen worker API and its subprocess code runner with no Python/uv on PATH.
  worker = spawn(bundled, [], { env: { ...noPythonEnv, EBB_WORKER_PORT: '0', EBB_INTERNAL_TOKEN: 'bundled-test', EBB_FILES_DIR: path.join(output, 'bundled-data') }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  worker.stdout.on('data', chunk => { workerLogs += chunk })
  worker.stderr.on('data', chunk => { workerLogs += chunk })
  for (let i = 0; i < 100 && !workerLogs.includes('EBB_WORKER_LISTENING'); i++) await new Promise(resolve => setTimeout(resolve, 100))
  const workerUrl = `http://127.0.0.1:${workerLogs.match(/EBB_WORKER_LISTENING (\d+)/)?.[1]}`
  const health = await call(workerUrl, '/health', '')
  assert.ok(Object.values(health.packages).every(Boolean), JSON.stringify(health))
  const analysis = await call(workerUrl, '/analyze', 'bundled-test', { chat_id: 'bundled-check', code: "print(pd.__version__, np.__version__, openpyxl.__version__); pd.DataFrame({'x': [1, 2]}).to_excel(OUTPUT_DIR / 'bundled.xlsx', index=False)" })
  assert.equal(analysis.exit_code, 0, analysis.stderr)
  assert.equal(analysis.files.length, 1)
  assert.equal((await fetch(workerUrl + '/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401)
  const invalid = await fetch(workerUrl + '/analyze', { method: 'POST', headers: { Authorization: 'Bearer bundled-test', 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: '../other-chat', code: 'print(1)' }) })
  assert.equal(invalid.status, 422)
  console.log('PASS: bundled worker and code execution with pandas/NumPy/openpyxl, no system Python; authentication and chat-path validation.')

  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
  app = await _electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [root, `--user-data-dir=${path.join(output, 'profile')}`], env, cwd: root })
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  let services
  for (let i = 0; i < 100; i++) {
    services = await page.evaluate(() => window.desktop.services.getState())
    if (services.services.length === 3 && services.services.every(s => s.state === 'running')) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.ok(services.services.every(s => s.state === 'running'), JSON.stringify(services))
  const provider = await call(services.backendUrl, '/providers', services.uiToken, { name: 'Data test', kind: 'openai-compatible', base_url: modelUrl, models: ['data-test'] })
  await page.evaluate(({ providerId }) => {
    localStorage.setItem('chat:prefs', JSON.stringify({ state: { mode: 'chat', model: { providerId, modelId: 'data-test' }, autoApprove: true, projectId: null, sidebarOpen: false, reasoningEfforts: {} }, version: 0 }))
  }, { providerId: provider.id })
  await page.reload()
  const downloadTarget = path.join(output, 'downloaded.csv')
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }) }, downloadTarget)
  const composer = page.getByPlaceholder('Ask anything, or tell the agent what to do')
  for (const mode of ['chat', 'agent']) for (const extension of ['csv', 'xlsx']) {
    await page.getByRole('button', { name: 'New chat', exact: true }).click()
    await page.getByRole('button', { name: mode === 'chat' ? 'Chat' : 'Agent', exact: true }).click()
    await page.getByRole('button', { name: 'Add attachments and MCPs' }).click()
    const chooserEvent = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Upload or add files' }).click()
    const chooser = await chooserEvent
    await page.getByRole('button', { name: 'Upload or add files' }).waitFor({ state: 'hidden' })
    await chooser.setFiles(path.join(output, `large.${extension}`))
    await page.getByRole('button', { name: `Remove large.${extension}`, exact: true }).waitFor()
    const before = toolResults.length
    await composer.fill(extension === 'csv' ? 'ANALYZE_CSV: count all rows and find maximum and frequencies in X; export results.' : 'ANALYZE_EXCEL: analyze all sheets, count all rows and find maximum and frequencies in X; export results.')
    await composer.press('Enter')
    await page.getByText('Analyzed 1,100,003 rows. Maximum X: 6.', { exact: true }).waitFor({ timeout: 180000 })
    await page.getByRole('button', { name: 'Send message', exact: true }).waitFor()
    assert.equal(toolResults.length, before + 1)
    const result = toolResults.at(-1)
    assert.equal(result.exit_code, 0, result.stderr)
    await page.getByRole('button', { name: 'Download summary.csv', exact: true }).waitFor()
    await page.getByRole('button', { name: 'Download summary.xlsx', exact: true }).waitFor()
    assert.deepEqual(JSON.parse(result.stdout.trim()), { rows, max: 6, counts: expected })
    await page.getByRole('button', { name: 'Download summary.csv', exact: true }).click()
    await page.getByText(/CSV · .* · Saved/).waitFor()
    assert.equal((await readFile(downloadTarget, 'utf8')).replaceAll('\r\n', '\n'), 'X,count\n' + Object.entries(expected).map(([key, value]) => `${key},${value}\n`).join(''))
    const threads = await call(services.backendUrl, '/threads', services.uiToken)
    const uploaded = await readdir(path.join(root, 'data/inputs', result.chatId))
    assert.equal(uploaded.length, 1)
    const savedMessages = await call(services.backendUrl, `/threads/${result.chatId}/messages`, services.uiToken)
    assert.ok(JSON.stringify(savedMessages).includes('ebb-file://'))
    assert.ok(JSON.stringify(savedMessages).length < 30000, 'Stored chat must not contain the complete million-row dataset')
    assert.ok(threads.some(t => t.id === result.chatId))
    await page.screenshot({ path: path.join(output, `${mode}-${extension}.png`) })
    console.log(`PASS: Electron ${mode}, ${extension}, ${rows.toLocaleString()} rows, exact aggregate, compact stored history, persistent input, CSV/XLSX export cards and native save.`)
  }
  for (const request of providerRequests) {
    const serialized = JSON.stringify(request)
    assert.ok(serialized.length < 120000, `Provider request grew to ${serialized.length}`)
    assert.ok(!serialized.includes('data:application') && !serialized.includes('ebb-file://'), 'Provider must receive verified references, not file data URLs')
  }
  assert.deepEqual(errors, [])
  const lastChat = toolResults.at(-1).chatId
  await page.evaluate(() => {
    const preferences = JSON.parse(localStorage.getItem('chat:prefs'))
    preferences.state.sidebarOpen = true
    localStorage.setItem('chat:prefs', JSON.stringify(preferences))
  })
  await page.reload()
  await page.locator(`aside [data-thread-id="${lastChat}"] [data-thread-link]`).click()
  await page.getByRole('button', { name: 'Download summary.xlsx', exact: true }).waitFor()
  const downloadedExcel = path.join(output, 'downloaded.xlsx')
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }) }, downloadedExcel)
  await page.getByRole('button', { name: 'Download summary.xlsx', exact: true }).click()
  await page.getByText(/XLSX · .* · Saved/).waitFor()
  assert.equal((await readFile(downloadedExcel)).subarray(0, 2).toString(), 'PK')
  console.log('PASS: download cards restored from stored chat after reload; native XLSX save works.')
  console.log(`PASS: full production Electron data workflow. Artifacts: ${output}`)
} catch (error) {
  console.error(workerLogs.slice(-2000))
  if (app) await (await app.firstWindow()).screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  console.error('Tool results:', JSON.stringify(toolResults).slice(-3000))
  throw error
} finally {
  await app?.close()
  worker?.kill()
  mock.closeAllConnections()
  await new Promise(resolve => mock.close(resolve))
}
