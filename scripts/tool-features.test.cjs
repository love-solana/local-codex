const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const { execFileSync } = require('node:child_process')
const { test, after } = require('node:test')
const ts = require('typescript')
const journalDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ebb-journal-tests-'))
after(() => fs.rmSync(journalDirectory, { recursive: true, force: true }))

// Load the source directly, without producing build files or starting services.
const cache = new Map()
function loadTs(relative) {
  const file = path.resolve(__dirname, '..', relative)
  if (cache.has(file)) return cache.get(file)
  const module = { exports: {} }
  cache.set(file, module.exports)
  const nativeRequire = createRequire(file)
  const requireSource = (specifier) => {
    if (specifier === '../env') return { env: { dataDir: journalDirectory } }
    if (file.endsWith('tool-impl.ts') && specifier === './backend') return { backend: () => { throw new Error('Unexpected backend request') } }
    if (specifier.startsWith('.')) {
      const source = path.resolve(path.dirname(file), specifier + '.ts')
      if (fs.existsSync(source)) return loadTs(path.relative(path.resolve(__dirname, '..'), source))
    }
    if (specifier.startsWith('@shared/')) return loadTs('src/shared/' + specifier.slice('@shared/'.length) + '.ts')
    return nativeRequire(specifier)
  }
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023, esModuleInterop: true } }).outputText
  new Function('require', 'module', 'exports', js)(requireSource, module, module.exports)
  return module.exports
}
const { diffLines, fileChangeResult } = loadTs('src/shared/tool-results.ts')
const { runShell } = loadTs('agent/src/lib/shell.ts')
const { toolNamesFor, TOOL_DEFS } = loadTs('agent/src/lib/tool-defs.ts')
const { runTool } = loadTs('agent/src/lib/tool-impl.ts')
const { summarizeToolActivities } = loadTs('src/renderer/src/features/chat/tool-summary.ts')
const { ProjectChangeTracker } = loadTs('agent/src/lib/project-changes.ts')
const { readGitReview } = loadTs('agent/src/lib/git-review.ts')
const { aggregateChanges, lastTurnChanges } = loadTs('src/shared/review.ts')
const { recoveringModel, recoveryState } = loadTs('agent/src/lib/model-recovery.ts')
const { classifyChatError } = loadTs('src/shared/chat-errors.ts')

test('an actions-only deadline cancels a running shell process tree', async () => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 100)
  try {
    const result = await runShell(process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30', journalDirectory, 60, undefined, controller.signal)
    assert.equal(result.timedOut, true)
    assert.ok(result.durationMs < 5000)
  } finally { clearTimeout(timer) }
})

test('shell is available in chat and agent with a project, and still requires approval', () => {
  for (const mode of ['chat', 'agent']) {
    assert.ok(toolNamesFor(mode, true).includes('run_command'))
    assert.ok(!toolNamesFor(mode, false).includes('run_command'))
    for (const name of ['write_file', 'edit_file']) {
      assert.ok(toolNamesFor(mode, true).includes(name))
      assert.ok(!toolNamesFor(mode, false).includes(name))
      assert.equal(TOOL_DEFS[name].risky, true)
    }
  }
  assert.equal(TOOL_DEFS.run_command.risky, true)
  assert.equal(TOOL_DEFS.run_command.inputSchema.parse({ command: 'cargo run', shell: 'cmd', cwd: 'src' }).shell, 'cmd')
})

test('line diffs reconstruct both snapshots and preserve line numbers', () => {
  const cases = [
    ['', 'one\ntwo\n'], ['a\nb\nc\n', 'a\nB\nc\n'], ['a\nb', 'b\na'], ['same', 'same'],
    ['one\r\ntwo\r\n', 'one\r\nthree\r\n'], ['a\nb', ''], ['a\n\nb', 'a\nx\n\nb'],
    [Array.from({ length: 1500 }, (_, i) => 'old' + i).join('\n'), Array.from({ length: 1500 }, (_, i) => 'new' + i).join('\n')],
  ]
  const normalized = (s) => s.replace(/\r\n/g, '\n').replace(/\n$/, '')
  for (const [before, after] of cases) {
    const lines = diffLines(before, after)
    assert.equal(lines.filter((l) => l.type !== 'added').map((l) => l.text).join('\n'), normalized(before))
    assert.equal(lines.filter((l) => l.type !== 'removed').map((l) => l.text).join('\n'), normalized(after))
    assert.deepEqual(lines.filter((l) => l.oldLine).map((l) => l.oldLine), Array.from({ length: lines.filter((l) => l.oldLine).length }, (_, i) => i + 1))
  }
})

test('file tools return real before/after changes, and reject out-of-project paths', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ebb-tools-'))
  const ctx = { projectPath: root }
  try {
    const created = await runTool('write_file', { path: 'nested/test.txt', content: 'alpha\nbeta\n' }, ctx)
    assert.equal(created.operation, 'created')
    assert.equal(created.added, 2)
    const edited = await runTool('edit_file', { path: 'nested/test.txt', oldText: 'beta', newText: 'gamma\ndelta' }, ctx)
    assert.equal(edited.added, 2)
    assert.equal(edited.removed, 1)
    assert.equal(fs.readFileSync(path.join(root, 'nested/test.txt'), 'utf8'), 'alpha\ngamma\ndelta\n')
    const overwritten = await runTool('write_file', { path: 'nested/test.txt', content: 'changed\n' }, ctx)
    assert.equal(overwritten.operation, 'edited')
    assert.equal(overwritten.removed, 3)
    await assert.rejects(runTool('run_command', { command: 'echo forbidden', cwd: '..' }, ctx), /outside the project/)
    await assert.rejects(runTool('edit_file', { path: 'nested/test.txt', oldText: 'missing', newText: 'oops' }, ctx), /not found/)
    assert.equal(fs.readFileSync(path.join(root, 'nested/test.txt'), 'utf8'), 'changed\n')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('large previews are bounded while counts include the full change', () => {
  const result = fileChangeResult('large.txt', 'project', '', 'line\n'.repeat(5000), true)
  assert.equal(result.added, 5000)
  assert.equal(result.lines.length, 4000)
  assert.equal(result.truncated, true)
  const before = 'unchanged\n'.repeat(6000)
  const lateEdit = fileChangeResult('late.txt', 'project', before, before + 'added at end\n', false)
  assert.ok(lateEdit.lines.some((line) => line.type === 'added' && line.text === 'added at end'))
  assert.equal(lateEdit.added, 1)
  const newlineEdit = fileChangeResult('newline.txt', 'project', 'line', 'line\n', false)
  assert.equal(newlineEdit.added, 1)
  assert.equal(newlineEdit.removed, 1)
})

test('activity summaries count unique files and include actual change totals and failures', () => {
  const result = summarizeToolActivities([
    { type: 'tool-call', toolName: 'edit_file', args: { path: 'a.ts' }, result: { kind: 'file-change', path: 'a.ts', projectPath: 'project', lines: [], added: 2, removed: 1 } },
    { type: 'tool-call', toolName: 'edit_file', args: { path: 'a.ts' }, result: { kind: 'file-change', path: 'a.ts', projectPath: 'project', lines: [], added: 1, removed: 0 } },
    { type: 'tool-call', toolName: 'run_command', result: { exitCode: 1 } },
  ], false)
  assert.equal(result.label, 'Edited 1 file, ran 1 command')
  assert.equal(result.added, 3)
  assert.equal(result.removed, 1)
  assert.equal(result.failed, 1)
  const cancelled = summarizeToolActivities([{ type: 'tool-call', toolName: 'run_command', status: { type: 'incomplete', reason: 'cancelled' } }], false)
  assert.equal(cancelled.failed, 0)
  assert.equal(cancelled.cancelled, 1)
})

test('native shells capture output, working directory and nonzero exit codes', async () => {
  const shell = process.platform === 'win32' ? 'powershell' : 'sh'
  const success = await runShell(process.platform === 'win32' ? 'Write-Output "hello from shell"; (Get-Location).Path' : 'echo "hello from shell"; pwd', process.cwd(), 10, shell)
  assert.equal(success.exitCode, 0, success.error || success.stderr)
  assert.match(success.stdout, /hello from shell/)
  assert.equal(success.cwd, process.cwd())
  const failure = await runShell('exit 7', process.cwd(), 10, shell)
  assert.equal(failure.exitCode, 7)
  if (process.platform === 'win32') {
    const cmd = await runShell('echo "hello cmd" & exit /b 3', process.cwd(), 10, 'cmd')
    assert.match(cmd.stdout, /hello cmd/)
    assert.equal(cmd.exitCode, 3)
    const missing = await runShell('ThisCommandDoesNotExist_EBB', process.cwd(), 10, 'powershell')
    assert.notEqual(missing.exitCode, 0)
    const unicode = await runShell('Write-Output "سلام"', process.cwd(), 10, 'powershell')
    assert.match(unicode.stdout, /سلام/)
  }
})

test('shell timeouts terminate the process tree and report a timeout', async () => {
  const result = await runShell(process.platform === 'win32' ? 'Start-Sleep -Seconds 20' : 'sleep 20', process.cwd(), 0.2)
  assert.equal(result.timedOut, true)
  assert.notEqual(result.exitCode, 0)
})

test('platform history tracks real filesystem edits and deletions without Git and survives a new tracker', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ebb-project-tracking-'))
  const root = path.join(base, 'project')
  const storage = path.join(base, 'history')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(root, 'existing.txt'), 'before\n')
  const ctx = { projectPath: root, threadId: 'test-thread' }
  try {
    const tracker = new ProjectChangeTracker(storage)
    assert.equal((await tracker.scan(ctx)).entries.length, 0)
    fs.writeFileSync(path.join(root, 'existing.txt'), 'after\n')
    fs.writeFileSync(path.join(root, 'created.py'), 'print("created")\n')
    fs.mkdirSync(path.join(root, 'node_modules'))
    fs.writeFileSync(path.join(root, 'node_modules', 'generated.js'), 'ignore')
    fs.writeFileSync(path.join(root, '.env'), 'TOKEN=ignore')
    const update = await tracker.scan(ctx, 0, 'run_python')
    assert.equal(update.entries.length, 2)
    assert.equal(update.entries.find((e) => e.path === 'created.py').operation, 'created')
    assert.equal(update.entries.find((e) => e.path === 'existing.txt').removed, 1)
    assert.ok(update.entries.every((e) => e.source === 'run_python' && e.threadId === 'test-thread'))
    assert.equal(fs.existsSync(path.join(root, '.git')), false)
    const restored = await new ProjectChangeTracker(storage).scan(ctx)
    assert.deepEqual(restored.entries, update.entries)
    fs.unlinkSync(path.join(root, 'created.py'))
    const deleted = await tracker.scan(ctx, update.cursor)
    assert.equal(deleted.entries.length, 1)
    assert.equal(deleted.entries[0].operation, 'deleted')
    assert.equal(deleted.entries[0].removed, 1)
    assert.equal((await tracker.scan(ctx, deleted.cursor)).entries.length, 0)
    const parallel = await Promise.all([new ProjectChangeTracker(storage).scan(ctx), new ProjectChangeTracker(storage).scan(ctx)])
    assert.equal(parallel[0].cursor, parallel[1].cursor)
    const other = path.join(base, 'other-project')
    fs.mkdirSync(other)
    assert.equal((await tracker.scan({ projectPath: other })).entries.length, 0)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('real shell writes attach saved change records to their output', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ebb-shell-writing-'))
  try {
    const result = await runTool('run_command', { command: process.platform === 'win32' ? "Set-Content -LiteralPath 'new.rs' -Value 'fn main() {}'" : "printf 'fn main() {}\\n' > new.rs" }, { projectPath: root })
    assert.equal(result.exitCode, 0)
    assert.equal(result.changes.length, 1)
    assert.equal(result.changes[0].path, 'new.rs')
    assert.ok(result.changes[0].id)
    assert.equal(result.changes[0].source, 'run_command')
    assert.equal(fs.existsSync(path.join(root, '.git')), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('review combines repeated edits in a turn while preserving first-before and final-after', () => {
  const changes = [
    { ...fileChangeResult('src/a.ts', 'root', 'one\n', 'two\n', false), id: '1', turnId: 'turn1' },
    { ...fileChangeResult('src/a.ts', 'root', 'two\n', 'three\n', false), id: '2', turnId: 'turn1' },
  ]
  const result = lastTurnChanges(changes)
  assert.equal(result.length, 1)
  assert.equal(result[0].added, 1)
  assert.equal(result[0].removed, 1)
  assert.equal(result[0].lines.find((line) => line.type === 'added').text, 'three')
  assert.equal(result[0].lines.find((line) => line.type === 'removed').text, 'one')
  assert.equal(aggregateChanges([...changes, { ...fileChangeResult('src/a.ts', 'root', 'three\n', 'one\n', false), id: '3' }]).length, 0)
})

test('Git review reads staged, unstaged, untracked, committed and branch changes without modifying Git state', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ebb-git-review-'))
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { windowsHide: true, encoding: 'utf8' }).trim()
  try {
    git('init', '-q'); git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid')
    fs.mkdirSync(path.join(root, 'src'))
    fs.writeFileSync(path.join(root, 'src/a file.ts'), 'initial\n')
    git('add', '.'); git('commit', '-qm', 'initial')
    const first = git('rev-parse', 'HEAD')
    const committed = await readGitReview(root, 'committed', first)
    assert.equal(committed.entries[0].operation, 'created')
    fs.writeFileSync(path.join(root, 'src/a file.ts'), 'staged\n')
    git('add', '.')
    fs.writeFileSync(path.join(root, 'src/a file.ts'), 'unstaged\n')
    fs.writeFileSync(path.join(root, 'new.py'), 'untracked\n')
    const statusBefore = git('status', '--porcelain')
    const staged = await readGitReview(root, 'staged')
    assert.equal(staged.entries[0].lines.find((line) => line.type === 'added').text, 'staged')
    const unstaged = await readGitReview(root, 'unstaged')
    assert.equal(unstaged.entries[0].lines.find((line) => line.type === 'removed').text, 'staged')
    assert.equal(unstaged.entries.length, 1)
    const uncommitted = await readGitReview(root, 'uncommitted')
    assert.equal(uncommitted.entries.length, 2)
    assert.equal(uncommitted.entries.find((entry) => entry.path === 'new.py').operation, 'created')
    assert.equal((await readGitReview(path.join(root, 'src'), 'unstaged')).entries[0].path, 'a file.ts')
    assert.equal(git('status', '--porcelain'), statusBefore)
    git('update-ref', 'refs/remotes/origin/main', first); git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
    git('add', '.'); git('commit', '-qm', 'second')
    assert.equal((await readGitReview(root, 'branch')).entries.length, 2)
    assert.match((await readGitReview(root, 'committed', '--bad-ref')).warning, /Select an existing/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

const fakeModel = (overrides) => ({ specificationVersion: 'v4', provider: 'test', modelId: 'test', supportedUrls: {}, ...overrides })
const consume = async (stream) => { const output = []; const reader = stream.getReader(); for (;;) { const item = await reader.read(); if (item.done) return output; output.push(item.value) } }
test('model recovery continues past five failures and does not retry authentication', async () => {
  let calls = 0
  const transient = Object.assign(new Error('Service unavailable'), { statusCode: 503 })
  const model = recoveringModel(fakeModel({ doGenerate: async () => { if (++calls < 3) throw transient; return { content: [] } } }), 'recovery-success', { delays: [0, 0, 0, 0, 0] })
  await model.doGenerate({})
  assert.equal(calls, 3)
  assert.equal(recoveryState('recovery-success').phase, 'working')
  calls = 0
  const persistent = recoveringModel(fakeModel({ doGenerate: async () => { if (++calls <= 8) throw transient; return { content: [] } } }), 'recovery-persistent', { delays: Array(10).fill(0) })
  await persistent.doGenerate({})
  assert.equal(calls, 9)
  assert.equal(recoveryState('recovery-persistent').attempt, 8)
  assert.equal(recoveryState('recovery-persistent').maxRetries, -1)
  calls = 0
  const auth = recoveringModel(fakeModel({ doGenerate: async () => { calls++; throw Object.assign(new Error('Invalid key'), { statusCode: 401 }) } }), 'recovery-auth')
  await assert.rejects(auth.doGenerate({}), /Invalid key/)
  assert.equal(calls, 1)
  calls = 0
  const manual = recoveringModel(fakeModel({ doGenerate: async () => { calls++; throw transient } }), 'manual-retry', { maxRetries: 0 })
  await assert.rejects(manual.doGenerate({}), /unavailable/)
  assert.equal(calls, 1)
  assert.equal(recoveryState('manual-retry').maxRetries, 0)
})
test('stream recovery discards failed partial steps without exposing duplicate tool calls', async () => {
  let calls = 0
  const error = Object.assign(new Error('Provider error'), { statusCode: 503 })
  const model = recoveringModel(fakeModel({ doStream: async () => ({ stream: new ReadableStream({ start(controller) { calls++; if (calls === 1) controller.enqueue({ type: 'error', error }); else controller.enqueue({ type: 'finish', finishReason: 'stop', usage: {} }); controller.close() } }) }) }), 'stream-retry', { delays: [0] })
  await consume((await model.doStream({})).stream)
  assert.equal(calls, 2)
  calls = 0
  const partial = recoveringModel(fakeModel({ doStream: async () => ({ stream: new ReadableStream({ start(controller) { calls++; controller.enqueue({ type: 'text-delta', delta: 'progress', id: 'text' }); if (calls === 1) controller.enqueue({ type: 'error', error }); else controller.enqueue({ type: 'finish', finishReason: 'stop', usage: {} }); controller.close() } }) }) }), 'stream-partial', { delays: [0] })
  const chunks = await consume((await partial.doStream({})).stream)
  assert.equal(calls, 2)
  assert.equal(chunks.filter((chunk) => chunk.type === 'text-delta').length, 1)
  assert.equal(classifyChatError({ statusCode: 429, message: 'insufficient_quota' }).retryable, false)
  assert.equal(classifyChatError({ statusCode: 400, message: 'context length exceeded' }).category, 'context')
  assert.ok(!classifyChatError(new Error('Bearer sk-secret-token')).message.includes('sk-secret'))
})

test('model timeouts and cancellation stop cleanly and preserve the retry limit', async () => {
  const timeoutModel = fakeModel({ doGenerate: async (params) => new Promise((_, reject) => params.abortSignal.addEventListener('abort', () => reject(params.abortSignal.reason), { once: true })) })
  const model = recoveringModel(timeoutModel, 'timeout-check', { timeoutMs: 5, maxRetries: 5, delays: [0, 0, 0, 0, 0] })
  await assert.rejects(model.doGenerate({}), /timeout/i)
  assert.equal(recoveryState('timeout-check').failure.category, 'timeout')
  assert.equal(recoveryState('timeout-check').attempt, 5)
  const controller = new AbortController()
  const pending = recoveringModel(timeoutModel, 'cancel-check', { timeoutMs: 2000 }).doGenerate({ abortSignal: controller.signal })
  controller.abort(new DOMException('Cancelled', 'AbortError'))
  await assert.rejects(pending, /Cancelled/)
  assert.equal(recoveryState('cancel-check').phase, 'cancelled')
})


const { transitionRecovery, RECOVERY_TRANSITIONS } = loadTs('src/shared/chat-errors.ts')
const { createRecoveryFetch } = loadTs('src/renderer/src/features/chat/recovery-transport.ts')
const { guardWorkflowStream, heartbeatStream } = loadTs('agent/src/lib/run-stream.ts')
const eventBytes = (...chunks) => chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')
const answerChunks = [{ type: 'text-delta', id: 'answer', delta: 'Ready' }, { type: 'finish', finishReason: 'stop' }]
const never = () => new Promise(() => {})
const chatRequest = (requestId = 'matrix-request', signal) => ({ method: 'POST', body: JSON.stringify({ requestId, messages: [{ id: 'matrix-user', role: 'user' }] }), signal })

// Failure matrix: each row must produce a bounded terminal state and one POST.
const transportMatrix = [
  ['normal answer', () => new Response(eventBytes(...answerChunks)), 'complete'],
  ['truncated stream', () => new Response(eventBytes(answerChunks[0])), 'failed', 'protocol'],
  ['empty EOF', () => new Response(''), 'failed', 'protocol'],
  ['empty finish', () => new Response(eventBytes(answerChunks[1])), 'failed', 'protocol'],
  ['output limit', () => new Response(eventBytes(answerChunks[0], { type: 'finish', finishReason: 'length' })), 'failed', 'limit'],
  ['content filter', () => new Response(eventBytes({ type: 'finish', finishReason: 'content-filter' })), 'failed', 'permission'],
  ['SSE provider error', () => new Response(eventBytes({ type: 'error', errorText: JSON.stringify({ category: 'context', title: 'Context full', message: 'context length exceeded', action: 'Start a new chat', retryable: false }) })), 'failed', 'context'],
  ['invalid SSE JSON', () => new Response('data: {broken}\n\n'), 'failed', 'protocol'],
  ['missing response body', () => new Response(null), 'failed', 'protocol'],
  ['HTTP authentication', () => new Response(JSON.stringify({ error: 'Invalid API key' }), { status: 401 }), 'failed', 'authentication'],
  ['HTTP context rejection', () => new Response('context length exceeded', { status: 400 }), 'failed', 'context'],
  ['HTTP invalid history', () => new Response('Tool call must have a corresponding tool response', { status: 400 }), 'failed', 'history'],
  ['HTTP provider failure', () => new Response('Service unavailable', { status: 503 }), 'failed', 'provider'],
  ['headers hang ignoring abort', never, 'failed', 'timeout'],
  ['body hangs ignoring abort', () => new Response(new ReadableStream({ pull: never, cancel: never })), 'failed', 'timeout'],
  ['broken reader', () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('connection terminated')) } })), 'failed', 'network'],
]
for (const [name, respond, phase, category] of transportMatrix) test(`transport matrix: ${name}`, { timeout: 2000 }, async () => {
  const records = []
  let posts = 0
  const transport = createRecoveryFetch('http://agent', 'test-token', {
    put: (_id, state) => records.push(state), headerTimeoutMs: 20, idleTimeoutMs: 20, runTimeoutMs: 1000, pollMs: 5,
    fetch: async (url, init) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      if (url.endsWith('/health')) return new Response('ok')
      if (url.includes('/recovery/')) return new Response('null')
      posts++; return respond()
    },
  })
  try { await (await transport('http://agent/api/chat', chatRequest())).text(); assert.equal(phase, 'complete') }
  catch (error) { assert.equal(phase, 'failed', error.message) }
  assert.equal(records.at(-1).phase, phase)
  if (category) assert.equal(records.at(-1).failure.category, category)
  assert.ok(posts >= 1)
  assert.equal(records.at(-1).requestId, 'matrix-request')
})

test('recovery automaton: terminal states are immutable, only a new request resets them', () => {
  for (const phase of ['complete', 'failed', 'cancelled']) {
    const previous = { phase, attempt: 2, maxRetries: 5, requestId: 'old' }
    for (const next of Object.keys(RECOVERY_TRANSITIONS)) assert.equal(transitionRecovery(previous, { ...previous, phase: next }), previous)
    assert.equal(transitionRecovery(previous, { ...previous, requestId: 'new', phase: 'connecting' }).phase, 'connecting')
  }
})

test('health reconnect continues beyond five failures', { timeout: 2000 }, async () => {
  const records = []
  let health = 0, posts = 0
  const transport = createRecoveryFetch('http://agent', '', { put: (_id, state) => records.push(state), retryDelays: Array(10).fill(0), headerTimeoutMs: 10, fetch: async (url, init) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    if (url.endsWith('/health')) { if (++health <= 8) throw new Error('network offline'); return new Response('ok') }
    if (url.includes('/recovery/')) return new Response('null')
    posts++; return new Response(eventBytes(...answerChunks))
  } })
  await (await transport('http://agent/api/chat', chatRequest())).text()
  assert.equal(health, 9); assert.equal(posts, 1)
  assert.equal(records.at(-1).phase, 'complete')
})

test('a failed workflow status interrupts a hanging response and stale polls cannot revive it', { timeout: 2000 }, async () => {
  const records = []
  const transport = createRecoveryFetch('http://agent', '', { put: (_id, state) => records.push(state), idleTimeoutMs: 500, pollMs: 2, fetch: async (url, init) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    if (url.endsWith('/health')) return new Response('ok')
    if (url.includes('/recovery/')) return new Response(JSON.stringify({ phase: 'failed', attempt: 5, maxRetries: 5, failure: { category: 'context', title: 'Context full', message: 'context length exceeded', action: 'Start a new chat', retryable: false } }))
    return new Response(new ReadableStream({ pull: never }))
  } })
  await assert.rejects(async () => (await transport('http://agent/api/chat', chatRequest())).text(), /context length/)
  assert.equal(records.at(-1).phase, 'failed'); assert.equal(records.at(-1).failure.category, 'context')
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(records.at(-1).phase, 'failed')
})

test('user cancellation ends a hanging stream promptly without relabeling it as failure', { timeout: 2000 }, async () => {
  const records = []
  const controller = new AbortController()
  const transport = createRecoveryFetch('http://agent', '', { put: (_id, state) => records.push(state), fetch: async (url, init) => init?.method === 'DELETE' ? new Response(null, { status: 204 }) : url.endsWith('/health') ? new Response('ok') : url.includes('/recovery/') ? new Response('null') : new Response(new ReadableStream({ pull: never, cancel: never })) })
  const response = await transport('http://agent/api/chat', chatRequest('cancel-request', controller.signal))
  const reading = response.text()
  controller.abort(new DOMException('User cancelled', 'AbortError'))
  await assert.rejects(reading, /cancelled/)
  assert.equal(records.at(-1).phase, 'cancelled')
})

test('hard model deadlines work even when providers and reader cancellation ignore abort', { timeout: 2000 }, async () => {
  const generate = recoveringModel(fakeModel({ doGenerate: never }), 'uncooperative-generate', { timeoutMs: 10, maxRetries: 0 })
  await assert.rejects(generate.doGenerate({}), /timeout/i)
  const streaming = recoveringModel(fakeModel({ doStream: async () => ({ stream: new ReadableStream({ pull: never, cancel: never }) }) }), 'uncooperative-stream', { timeoutMs: 10, maxRetries: 0 })
  await assert.rejects(consume((await streaming.doStream({})).stream), /timeout/i)
  assert.equal(recoveryState('uncooperative-stream').phase, 'failed')
})

test('workflow failure wins over an apparent finish event and preserves the original error cause', { timeout: 2000 }, async () => {
  let rejectRun
  const completion = new Promise((_, reject) => { rejectRun = reject })
  const states = []
  const source = new ReadableStream({ start(controller) { controller.enqueue({ type: 'start' }); controller.enqueue({ type: 'finish' }); controller.close() } })
  const reading = consume(guardWorkflowStream(source, completion, (state) => states.push(state)))
  rejectRun(Object.assign(new Error('Workflow run failed'), { cause: new Error('context length exceeded') }))
  const chunks = await reading
  assert.ok(chunks.some((chunk) => chunk.type === 'error' && chunk.errorText.includes('context')))
  assert.equal(chunks.some((chunk) => chunk.type === 'finish'), false)
  assert.equal(states.at(-1).phase, 'failed')
})

test('completed workflows with a stuck output stream fail with a bounded drain timeout', { timeout: 2000 }, async () => {
  const states = []
  const chunks = await consume(guardWorkflowStream(new ReadableStream({ pull: never, cancel: never }), Promise.resolve(), (state) => states.push(state), 10))
  assert.ok(chunks.some((chunk) => chunk.type === 'error'))
  assert.equal(states.at(-1).failure.category, 'protocol')
})

test('heartbeats allow long tools without masking a connection that stops sending bytes', { timeout: 2000 }, async () => {
  const records = []
  const source = new ReadableStream({ start(controller) { setTimeout(() => { controller.enqueue(new TextEncoder().encode(eventBytes(...answerChunks))); controller.close() }, 50) } })
  const transport = createRecoveryFetch('http://agent', '', { put: (_id, state) => records.push(state), idleTimeoutMs: 20, headerTimeoutMs: 20, fetch: async (url, init) => init?.method === 'DELETE' ? new Response(null, { status: 204 }) : url.endsWith('/health') ? new Response('ok') : url.includes('/recovery/') ? new Response('null') : new Response(heartbeatStream(source, 5)) })
  const result = await (await transport('http://agent/api/chat', chatRequest())).text()
  assert.ok(result.includes('agent-alive'))
  assert.equal(records.at(-1).phase, 'complete')
})


test('a finish marker followed by endless heartbeats reaches a terminal error', { timeout: 2000 }, async () => {
  const states = []
  const source = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(eventBytes(...answerChunks))) }, cancel: never })
  const transport = createRecoveryFetch('http://agent', '', { put: (_id, state) => states.push(state), finishTimeoutMs: 15, idleTimeoutMs: 200, fetch: async (url, init) => init?.method === 'DELETE' ? new Response(null, { status: 204 }) : url.endsWith('/health') ? new Response('ok') : url.includes('/recovery/') ? new Response('null') : new Response(heartbeatStream(source, 5)) })
  await assert.rejects(async () => (await transport('http://agent/api/chat', chatRequest())).text(), /timeout/)
  assert.equal(states.at(-1).phase, 'failed')
})

test('a broken HTTP stream reports its saved provider cause, not a generic network error', { timeout: 2000 }, async () => {
  const states = []
  let polls = 0
  const transport = createRecoveryFetch('http://agent', '', { put: (_id, state) => states.push(state), pollMs: 1000, fetch: async (url, init) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    if (url.endsWith('/health')) return new Response('ok')
    if (url.includes('/recovery/')) return new Response(JSON.stringify(++polls === 1 ? null : { phase: 'failed', attempt: 5, maxRetries: 5, failure: classifyChatError(new Error('context length exceeded')) }))
    return new Response(new ReadableStream({ start(controller) { controller.error(new Error('network error')) } }))
  } })
  await assert.rejects(async () => (await transport('http://agent/api/chat', chatRequest())).text(), /context/)
  assert.equal(states.at(-1).failure.category, 'context')
  assert.equal(states.at(-1).attempt, 5)
})

const { recoveryDelay } = loadTs('src/shared/chat-errors.ts')
const { startRequestStream, requestStream } = loadTs('agent/src/lib/request-stream.ts')
test('retry waits increase beyond five attempts and honor Retry-After', () => {
  assert.deepEqual(Array.from({ length: 11 }, (_, i) => recoveryDelay(i)), [1000, 2000, 4000, 8000, 16000, 30000, 60000, 120000, 240000, 300000, 300000])
  assert.equal(recoveryDelay(0, '90'), 90000)
  assert.equal(classifyChatError(new Error('Cannot connect to API: other side closed')).retryable, true)
})
test('Stop cancels a long model retry wait immediately', async () => {
  const controller = new AbortController()
  let calls = 0
  const model = recoveringModel(fakeModel({ doGenerate: async () => { calls++; throw new Error('network offline') } }), 'stop-backoff')
  const pending = model.doGenerate({ abortSignal: controller.signal })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(recoveryState('stop-backoff').phase, 'retrying')
  controller.abort(new Error('User stopped'))
  await assert.rejects(pending, /User stopped/)
  assert.equal(calls, 1)
  assert.equal(recoveryState('stop-backoff').phase, 'cancelled')
})
test('request session survives reader disconnect and duplicate POSTs start work once', async () => {
  let runs = 0, upstream
  const begin = () => { runs++; return Promise.resolve(new Response(new ReadableStream({ start(controller) { upstream = controller } }))) }
  const response = await startRequestStream('session-dedup', begin)
  const reader = response.body.getReader()
  upstream.enqueue(new TextEncoder().encode('first'))
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'first')
  await reader.cancel()
  upstream.enqueue(new TextEncoder().encode('second')); upstream.close()
  const resumed = await requestStream('session-dedup', 5)
  assert.equal(await resumed.text(), 'second')
  assert.equal(await (await startRequestStream('session-dedup', begin)).text(), 'firstsecond')
  assert.equal(runs, 1)
})
test('transport resumes exact bytes after a broken connection without duplicate POSTs', async () => {
  const bytes = new TextEncoder().encode(eventBytes(...answerChunks))
  const split = 17 // Interrupt inside a JSON event, preserving the parser buffer.
  let posts = 0, reads = 0, resumes = 0
  const states = []
  const transport = createRecoveryFetch('http://agent', '', { put: (_, state) => states.push(state), retryDelays: [0], fetch: async (url, init) => {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
    if (url.endsWith('/health')) return new Response('ok')
    if (url.includes('/recovery/')) return new Response('null')
    if (url.includes('/requests/')) {
      resumes++
      assert.match(url, /offset=17$/)
      return new Response(bytes.slice(split), { headers: { 'x-chat-resumable': 'true' } })
    }
    posts++
    return new Response(new ReadableStream({ pull(controller) { if (++reads === 1) controller.enqueue(bytes.slice(0, split)); else controller.error(new Error('network disconnected')) } }), { headers: { 'x-chat-resumable': 'true' } })
  } })
  assert.equal(await (await transport('http://agent/api/chat', chatRequest('resume-request'))).text(), new TextDecoder().decode(bytes))
  assert.equal(posts, 1); assert.equal(resumes, 1)
  assert.equal(states.at(-1).phase, 'complete')
})

test('failed model steps expose no tool calls and successful calls appear once', async () => {
  let calls = 0
  const model = recoveringModel(fakeModel({ doStream: async () => ({ stream: new ReadableStream({ start(controller) {
    calls++
    controller.enqueue({ type: 'tool-call', toolCallId: 'call', toolName: 'shell', input: '{}' })
    if (calls <= 7) { controller.enqueue({ type: 'error', error: new Error('other side closed') }); controller.close() }
    else { controller.enqueue({ type: 'finish', finishReason: 'tool-calls', usage: {} }); controller.close() }
  } }) }) }), 'tool-step-recovery', { delays: Array(8).fill(0) })
  const chunks = await consume((await model.doStream({})).stream)
  assert.equal(calls, 8)
  assert.equal(chunks.filter((chunk) => chunk.type === 'tool-call').length, 1)
})

test('unknown and interrupted provider finish reasons recover as connection interruptions', () => {
  const { finishFailure } = loadTs('src/shared/chat-errors.ts')
  for (const reason of ['unknown', 'interrupted']) assert.equal(classifyChatError(finishFailure({ unified: reason })).retryable, true)
})

test('Stop intent survives a disconnected cancellation endpoint', async () => {
  let stops = 0
  const controller = new AbortController()
  const transport = createRecoveryFetch('http://agent', '', { put() {}, retryDelays: [0], fetch: async (url, init) => {
    if (init?.method === 'DELETE') { if (++stops === 1) throw new Error('network offline'); return new Response(null, { status: 204 }) }
    if (url.endsWith('/health')) return new Response('ok')
    if (url.includes('/recovery/')) return new Response('null')
    return new Response(new ReadableStream({ pull: never, cancel: never }))
  } })
  const response = await transport('http://agent/api/chat', chatRequest('cancel-offline', controller.signal))
  const reading = response.text()
  controller.abort(new Error('User stopped'))
  await assert.rejects(reading, /User stopped/)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(stops, 2)
})

test('browser reading schemas expose targeted tail reads and reject mixed cursor captures', () => {
  for (const name of ['browser_snapshot', 'browser_read_text']) {
    assert.equal(TOOL_DEFS[name].inputSchema.parse({ ref: 'e12', position: 'end' }).position, 'end')
    assert.equal(TOOL_DEFS[name].inputSchema.parse({ cursor: 'capture:500' }).cursor, 'capture:500')
    assert.throws(() => TOOL_DEFS[name].inputSchema.parse({ cursor: 'capture:500', position: 'end' }))
  }
  assert.equal(TOOL_DEFS.browser_read_text.inputSchema.parse({ query: 'Relevant phrase', occurrence: 'last' }).occurrence, 'last')
  assert.equal(TOOL_DEFS.browser_scroll.inputSchema.parse({ containerRef: 'e12', position: 'end' }).containerRef, 'e12')
  assert.throws(() => TOOL_DEFS.browser_scroll.inputSchema.parse({ ref: 'e12', containerRef: 'e13' }))
})

test('completed browser reads report facts without instructing repeated verification', () => {
  const { formatBrowserReading } = loadTs('src/shared/browser-reading.ts')
  const page = { title: 'Example', url: 'https://example.test', captureId: 'capture', capturedAt: '2026-01-01T00:00:00Z', scope: 'viewport', start: 0, end: 1, total: 1, hasMore: false, stale: false, lines: ['Current visible information'] }
  const complete = formatBrowserReading('tab', page, 'snapshot')
  assert.match(complete, /hasMore: false/)
  assert.doesNotMatch(complete, /does not prove|latest|Never infer|before answering|read again|Next page:/)
  const changed = formatBrowserReading('tab', { ...page, stale: true }, 'snapshot')
  assert.match(changed, /page changed after/)
  assert.doesNotMatch(changed, /Start a fresh read|before answering/)
  const partial = formatBrowserReading('tab', { ...page, total: 2, hasMore: true, nextCursor: 'capture:1' }, 'snapshot')
  assert.match(partial, /Next page: browser_snapshot/)
})

test('Cartable tools are available in ordinary chat and scheduled agent mode without a project', () => {
  for (const mode of ['chat', 'agent']) {
    const names = toolNamesFor(mode, false)
    for (const name of ['cartable_list', 'cartable_get', 'cartable_save']) assert.ok(names.includes(name), `${mode}: ${name}`)
  }
  assert.equal(TOOL_DEFS.cartable_save.inputSchema.safeParse({ item: { title: 'Follow up', kind: 'task', domainState: 'not_started' } }).success, true)
  assert.equal(TOOL_DEFS.cartable_save.inputSchema.safeParse({ id: 'item', expected_revision: 2, item: { domainState: 'delivered' } }).success, true)
})
