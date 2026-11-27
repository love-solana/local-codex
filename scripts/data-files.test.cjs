const assert = require('node:assert/strict')
const { test, after } = require('node:test')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'ebb-data-files-'))
after(() => fs.rmSync(storage, { recursive: true, force: true }))
const cache = new Map()
function load(file) {
  const full = path.resolve(root, file)
  if (cache.has(full)) return cache.get(full)
  const module = { exports: {} }
  const native = createRequire(full)
  const js = ts.transpileModule(fs.readFileSync(full, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true } }).outputText
  new Function('require', 'module', 'exports', js)((id) => {
    if (id === '../env') return { env: { filesDir: storage } }
    if (id.startsWith('.')) return load(path.relative(root, path.resolve(path.dirname(full), id + '.ts')))
    return native(id)
  }, module, module.exports)
  cache.set(full, module.exports)
  return module.exports
}
const data = load('agent/src/lib/data-files.ts')
const { generatedFilePath, writableFilesRoot } = load('src/main/chat-files.ts')

test('data uploads are persisted by chat and references stay small and verified', async () => {
  const contents = 'X\n' + '1\n'.repeat(1100003)
  const file = await data.storeDataFile('chat-one', 'large.csv', new Blob([contents]).stream())
  assert.equal(file.size, Buffer.byteLength(contents))
  const source = [{ id: 'u', role: 'user', parts: [{ type: 'file', filename: 'large.csv', mediaType: 'text/csv', url: file.url }] }]
  const model = await data.dataMessages(source, 'chat-one')
  assert.ok(JSON.stringify(model).length < 500)
  assert.equal(model[0].parts[0].type, 'text')
  assert.match(model[0].parts[0].text, /read_files_by_python/)
  assert.equal(source[0].parts[0].url, file.url, 'Preserve user message attachments in history')
  await assert.rejects(data.dataMessages(source, 'chat-two'), /another chat/)
  await assert.rejects(data.inputFile('chat-one', '../secrets.csv'), /Invalid/)
  await assert.rejects(data.chatFolder('inputs', '../other'), /Invalid/)
})
test('legacy inline CSV attachments migrate without repeatedly creating files', async () => {
  const message = [{ id: 'old', role: 'user', parts: [{ type: 'file', filename: 'old.csv', mediaType: 'text/csv', url: 'data:text/csv;base64,' + Buffer.from('x\n7\n').toString('base64') }] }]
  const first = await data.dataMessages(message, 'legacy-chat')
  const second = await data.dataMessages(message, 'legacy-chat')
  assert.deepEqual(first, second)
  const files = await fsp.readdir(path.join(storage, 'inputs/legacy-chat'))
  assert.equal(files.length, 1)
  assert.equal(await fsp.readFile(path.join(storage, 'inputs/legacy-chat', files[0]), 'utf8'), 'x\n7\n')
  assert.ok(!JSON.stringify(first).includes('base64'))
})
test('broken upload streams leave no partial file', async () => {
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2])); controller.error(new Error('Upload disconnected')) } })
  await assert.rejects(data.storeDataFile('cancelled-chat', 'data.csv', stream), /disconnected/)
  assert.deepEqual(await fsp.readdir(path.join(storage, 'inputs/cancelled-chat')), [])
})
test('native download resolves only this chat output; storage falls back from invalid install folder', async () => {
  await fsp.mkdir(path.join(storage, 'outputs/chat-one/run-a'), { recursive: true })
  const generated = path.join(storage, 'outputs/chat-one/run-a/report.csv')
  await fsp.writeFile(generated, 'x\n7\n')
  assert.equal(await generatedFilePath(storage, 'chat-one', 'run-a/report.csv'), await fsp.realpath(generated))
  for (const name of ['../../secrets.csv', '../chat-two/report.csv', 'C:/secret.csv', 'run-a\\report.csv']) await assert.rejects(generatedFilePath(storage, 'chat-one', name), /Invalid/)
  const blocked = path.join(storage, 'blocked')
  await fsp.writeFile(blocked, 'not a directory')
  const fallback = path.join(storage, 'fallback')
  assert.equal(await writableFilesRoot(blocked, fallback), fallback)
})
