const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createRequire } = require('node:module')
const { test } = require('node:test')
const ts = require('typescript')

// Load the source directly, without producing build files or starting services.
const cache = new Map()
function loadTs(relative) {
  const file = path.resolve(__dirname, '..', relative)
  if (cache.has(file)) return cache.get(file)
  const module = { exports: {} }
  cache.set(file, module.exports)
  const nativeRequire = createRequire(file)
  const requireSource = (specifier) => {
    if (file.endsWith('tool-impl.ts') && specifier === '../env') return { env: {} }
    if (file.endsWith('tool-impl.ts') && specifier === './backend') return { backend: () => { throw new Error('Unexpected backend request') } }
    if (specifier.startsWith('.')) {
      const source = path.resolve(path.dirname(file), specifier + '.ts')
      if (fs.existsSync(source)) return loadTs(path.relative(path.resolve(__dirname, '..'), source))
    }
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

test('shell is available in chat and agent with a project, and still requires approval', () => {
  for (const mode of ['chat', 'agent']) {
    assert.ok(toolNamesFor(mode, true).includes('run_command'))
    assert.ok(!toolNamesFor(mode, false).includes('run_command'))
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
    { type: 'tool-call', toolName: 'edit_file', args: { path: 'a.ts' }, result: { kind: 'file-change', added: 2, removed: 1 } },
    { type: 'tool-call', toolName: 'edit_file', args: { path: 'a.ts' }, result: { kind: 'file-change', added: 1, removed: 0 } },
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
