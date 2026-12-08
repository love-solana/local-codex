const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const { test, after } = require('node:test')
const ts = require('typescript')
const cache = new Map()
function load(relative) {
  const file = path.resolve(__dirname, '..', relative)
  if (cache.has(file)) return cache.get(file)
  const mod = { exports: {} }; cache.set(file, mod.exports)
  const native = createRequire(file)
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true } }).outputText
  new Function('require', 'module', 'exports', source)((id) => id.startsWith('.') ? load(path.relative(path.resolve(__dirname, '..'), path.resolve(path.dirname(file), id + '.ts'))) : native(id), mod, mod.exports)
  return mod.exports
}
const { compactingModel, safeCuts } = load('agent/src/lib/context-compaction.ts')
const { contextDecision } = load('agent/src/lib/context-policy.ts')
test('context decisions use the active capacity, including unknown limits and model switches', () => {
  assert.equal(contextDecision(90000, undefined, false, true), 'full-history')
  assert.equal(contextDecision(90000, 1048576, false, true), 'full-history')
  assert.equal(contextDecision(90000, 65536, false, false), 'compact')
  assert.equal(contextDecision(90000, 65536, false, true), 'reuse-checkpoint')
  assert.equal(contextDecision(90000, undefined, true, true), 'compact')
})
const { recoveringModel, recoveryState } = load('agent/src/lib/model-recovery.ts')
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ebb-context-tests-'))
after(() => fs.rmSync(directory, { recursive: true, force: true }))
const text = (role, value) => ({ role, content: role === 'system' ? value : [{ type: 'text', text: value }] })
const history = [text('system', 'Use project E:/gpu. Never repeat completed writes.'), text('user', 'Build the GPU project.'), text('assistant', 'Earlier details '.repeat(2000)), text('user', 'Continue from the current files.')]
const fake = (options = {}) => ({ specificationVersion: 'v4', provider: 'test', modelId: 'test', supportedUrls: {}, ...options })
const summary = 'User wants GPU project. Project E:/gpu. Completed write_file main.go (call-1), build succeeded; do not replay. Continue remaining frontend work.'
const summaryResponse = () => ({ stream: new ReadableStream({ start(controller) { controller.enqueue({ type: 'text-delta', id: 'summary', delta: summary }); controller.enqueue({ type: 'finish', finishReason: { unified: 'stop' }, usage: {} }); controller.close() } }) })
const options = (threadId) => ({ threadId, providerId: 'test', modelId: 'test', directory, contextWindow: 4096 })
const response = () => ({ stream: new ReadableStream({ start(controller) { for (const part of [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Continued safely.' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop' }, usage: {} }]) controller.enqueue(part); controller.close() } }) })
const consume = async (stream) => { const result = []; for await (const part of stream) result.push(part); return result }
test('a first-turn token estimate never blocks the request before the provider can validate it', async () => {
  let calls = 0
  const prompt = [text('system', 'Tool instructions '.repeat(1200)), text('user', 'What tools do you have?')]
  const model = compactingModel(fake({ doGenerate: async () => { calls++; return { content: [{ type: 'text', text: 'Available tools' }] } } }), options('first-turn'))
  await model.doGenerate({ prompt })
  assert.equal(calls, 1)
})

test('safe cuts never split a tool call and its result or discard a pending approval', () => {
  const prompt = [text('user', 'Edit once'), { role: 'assistant', content: [{ type: 'tool-call', toolCallId: '1', toolName: 'write_file', input: {} }] }, { role: 'tool', content: [{ type: 'tool-result', toolCallId: '1', toolName: 'write_file', output: { type: 'text', value: 'written' } }] }, text('assistant', 'Done')]
  assert.deepEqual(safeCuts(prompt), [1, 3, 4])
  assert.deepEqual(safeCuts(prompt.slice(0, 2)), [1])
})

test('proactive compaction persists a checkpoint, preserves instructions/latest user and leaves UI history unchanged', async () => {
  let summaries = 0; let received
  const before = JSON.stringify(history)
  const model = fake({ doGenerate: async (call) => { received = call; return { content: [{ type: 'text', text: 'ok' }] } } })
  const summaryModel = fake({ doStream: async (call) => { summaries++; assert.equal(call.tools, undefined); return summaryResponse() } })
  await compactingModel(model, { ...options('persist'), summaryModel }).doGenerate({ prompt: history })
  assert.equal(JSON.stringify(history), before)
  assert.deepEqual(received.prompt[0], history[0])
  assert.deepEqual(received.prompt.at(-1), history.at(-1))
  assert.match(JSON.stringify(received.prompt), /do not replay/)
  assert.ok(JSON.stringify(received.prompt).length < before.length / 2)
  const completed = summaries
  const extended = [...history, text('assistant', 'Completed frontend check.'), text('user', 'Now report status.')]
  await compactingModel(model, { ...options('persist'), summaryModel }).doGenerate({ prompt: extended })
  assert.equal(summaries, completed, 'Checkpoint is reused across new model instances and turns')
  assert.deepEqual(received.prompt.at(-1), extended.at(-1))
  await compactingModel(model, { ...options('persist'), contextWindow: 1048576, summaryModel }).doGenerate({ prompt: extended })
  assert.deepEqual(received.prompt, extended, 'Larger active capacity bypasses a saved checkpoint')
  await compactingModel(model, { ...options('persist'), modelId: 'different-large-model', contextWindow: 1048576, summaryModel }).doGenerate({ prompt: extended })
  assert.deepEqual(received.prompt, extended, 'Switching model preserves full history when it fits')
  await compactingModel(model, { ...options('persist'), contextWindow: undefined, summaryModel }).doGenerate({ prompt: extended })
  assert.deepEqual(received.prompt, extended, 'Failed model discovery must not impose a made-up capacity')
  await compactingModel(model, { ...options('persist'), summaryModel }).doGenerate({ prompt: [history[0], text('user', 'Different branch')] })
  assert.doesNotMatch(JSON.stringify(received.prompt), /Earlier conversation summary/)
})

for (const inStream of [false, true]) test(`context rejection ${inStream ? 'inside SSE' : 'at HTTP startup'} compacts and retries only the model call`, async () => {
  let calls = 0; let summaries = 0
  const model = fake({ doStream: async () => {
    if (++calls === 1) {
      const error = Object.assign(new Error('maximum context length exceeded'), { statusCode: 400 })
      if (!inStream) throw error
      return { stream: new ReadableStream({ start(controller) { controller.enqueue({ type: 'stream-start', warnings: [] }); controller.enqueue({ type: 'error', error }); controller.close() } }) }
    }
    return response()
  } })
  const wrapped = compactingModel(model, { ...options(`reject-${inStream}`), contextWindow: 100000, summaryModel: fake({ doStream: async () => { summaries++; return summaryResponse() } }) })
  const parts = await consume((await wrapped.doStream({ prompt: history })).stream)
  assert.equal(calls, 2)
  assert.ok(summaries > 0)
  assert.equal(parts.filter((part) => part.type === 'stream-start').length, 1)
  assert.equal(parts.filter((part) => part.type === 'error').length, 0)
})

test('summary cancellation aborts promptly without calling the main model or saving an incomplete checkpoint', async () => {
  const controller = new AbortController(); let mainCalls = 0
  const wrapped = compactingModel(fake({ doGenerate: async () => { mainCalls++; return {} } }), { ...options('cancel'), summaryModel: fake({ doStream: async () => { controller.abort(new DOMException('User stopped compaction', 'AbortError')); return new Promise(() => {}) } }) })
  await assert.rejects(wrapped.doGenerate({ prompt: history, abortSignal: controller.signal }), /User stopped/)
  assert.equal(mainCalls, 0)
})

test('a silent open stream waits beyond three minutes without retrying or claiming it is thinking', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0; let send
  const id = 'slow-prefill'
  const model = recoveringModel(fake({ doStream: async () => { calls++; return { stream: new ReadableStream({ start(controller) { send = controller } }) } } }), id)
  const result = await model.doStream({ prompt: [text('user', 'Long prompt')] })
  assert.equal(recoveryState(id).phase, 'waiting')
  const reader = result.stream.getReader()
  const reading = reader.read()
  t.mock.timers.tick(180000)
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.equal(calls, 1)
  assert.equal(recoveryState(id).phase, 'waiting')
  send.enqueue({ type: 'text-start', id: 't' })
  // Partial output is held until this model step succeeds, so it can recover safely.
  let delivered = false
  void reading.then(() => { delivered = true })
  await Promise.resolve()
  assert.equal(delivered, false)
  send.enqueue({ type: 'finish', finishReason: { unified: 'stop' }, usage: {} }); send.close()
  assert.equal((await reading).value.type, 'text-start')
  await reader.read(); await reader.read(); reader.releaseLock()
})
