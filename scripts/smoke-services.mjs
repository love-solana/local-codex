// End-to-end smoke test for the backend services without Electron.
// Usage: GEMINI_API_KEY=... node scripts/smoke-services.mjs
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const exe = process.platform === 'win32' ? '.exe' : ''
const token = () => randomBytes(24).toString('hex')
const ui = token()
const internal = token()
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'ebb-smoke-'))

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

const [backendPort, workerPort, agentPort, mockPort] = [await freePort(), await freePort(), await freePort(), await freePort()]
const urls = {
  backend: `http://127.0.0.1:${backendPort}`,
  worker: `http://127.0.0.1:${workerPort}`,
  agent: `http://127.0.0.1:${agentPort}`
}
const sharedEnv = {
  ...process.env,
  EBB_DATA_DIR: dataDir,
  EBB_UI_TOKEN: ui,
  EBB_INTERNAL_TOKEN: internal,
  EBB_BACKEND_URL: urls.backend,
  EBB_WORKER_URL: urls.worker,
  EBB_AGENT_URL: urls.agent
}

const children = []
function run(name, cmd, args, extraEnv, cwd = root) {
  const child = spawn(cmd, args, { cwd, env: { ...sharedEnv, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write(`[${name}] ${d}`))
  child.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`))
  children.push(child)
  return child
}

run('mock-llm', process.execPath, [path.join(root, 'scripts/mock-llm.mjs')], { MOCK_LLM_PORT: String(mockPort) })
run('backend', path.join(root, 'backend/target/debug/ebb-backend' + exe), [], { EBB_PORT: String(backendPort), EBB_DB: path.join(dataDir, 'ebb.sqlite') })
run('worker', path.join(root, 'worker/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'), ['main.py'], { EBB_WORKER_PORT: String(workerPort) }, path.join(root, 'worker'))
run('agent', process.execPath, ['.output/server/index.mjs'], {
  PORT: String(agentPort),
  HOST: '127.0.0.1',
  WORKFLOW_LOCAL_DATA_DIR: path.join(dataDir, 'workflow-data'),
  WORKFLOW_LOCAL_BASE_URL: urls.agent
}, path.join(root, 'agent'))

const cleanup = () => children.forEach((c) => c.kill())
process.on('exit', cleanup)

async function waitFor(url) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function call(base, p, { method = 'GET', body, auth = ui } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { Authorization: `Bearer ${auth}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status}: ${text.slice(0, 500)}`)
  return res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text
}

function summarizeStream(sse) {
  const events = sse
    .split('\n')
    .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
    .map((l) => JSON.parse(l.slice(6)))
  const text = events.filter((e) => e.type === 'text-delta').map((e) => e.delta).join('')
  const tools = events.filter((e) => e.type === 'tool-input-available').map((e) => `${e.toolName}(${JSON.stringify(e.input).slice(0, 120)})`)
  const outputs = events.filter((e) => e.type === 'tool-output-available').map((e) => JSON.stringify(e.output).slice(0, 160))
  const errors = events.filter((e) => e.type === 'error' || e.type === 'tool-output-error').map((e) => e.errorText)
  return { text, tools, outputs, errors, types: [...new Set(events.map((e) => e.type))] }
}

const step = (label) => console.log(`\n=== ${label}`)

try {
  await Promise.all([waitFor(`${urls.backend}/health`), waitFor(`${urls.worker}/health`), waitFor(`${urls.agent}/health`)])
  step('services up')

  await waitFor(`http://127.0.0.1:${mockPort}/v1/models`)
  const providerInput = { name: 'Mock', kind: 'openai-compatible', base_url: `http://127.0.0.1:${mockPort}/v1` }
  const test = await call(urls.agent, '/api/providers/test', { method: 'POST', body: providerInput })
  console.log('test connection:', test.ok, test.models.map((m) => m.id), test.error ?? '')
  if (!test.ok) throw new Error('Provider test failed')
  const modelId = 'mock-agent'

  const provider = await call(urls.backend, '/providers', { method: 'POST', body: { ...providerInput, models: [modelId] } })
  const project = await call(urls.backend, '/projects', { method: 'POST', body: { path: root } })
  await call(urls.backend, '/settings', { method: 'PUT', body: { default_model: { provider_id: provider.id, model_id: modelId } } })

  step('GET /api/models')
  console.log(JSON.stringify(await call(urls.agent, '/api/models')))

  step('chat mode (ToolLoopAgent) with run_python')
  const chat = await call(urls.agent, '/api/chat', {
    method: 'POST',
    body: {
      mode: 'chat',
      autoApprove: true,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Compute it [[tool:run_python {"code":"print(2**100)"}]]' }] }]
    }
  })
  console.log(summarizeStream(chat))

  step('chat mode approval gate (autoApprove off)')
  const gated = await call(urls.agent, '/api/chat', {
    method: 'POST',
    body: {
      mode: 'chat',
      autoApprove: false,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Print seven [[tool:run_python {"code":"print(7)"}]]' }] }]
    }
  })
  console.log(summarizeStream(gated))

  step('agent mode (WorkflowAgent) with project files')
  const res = await fetch(`${urls.agent}/api/chat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ui}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'agent',
      autoApprove: true,
      projectId: project.id,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Product name? [[tool:search_files {"pattern":"productName","glob":"package.json"}]] [[tool:list_files {"depth":1}]]' }] }]
    })
  })
  console.log('status', res.status, 'run id', res.headers.get('x-workflow-run-id'))
  console.log(summarizeStream(await res.text()))

  step('cron agent job via backend -> agent /api/jobs/run')
  const job = await call(urls.backend, '/jobs', {
    method: 'POST',
    body: { name: 'Smoke job', schedule: '0 0 1 1 *', kind: 'agent', project_id: project.id, payload: { prompt: 'Scheduled check [[tool:run_python {"code":"print(\'scheduled run ok\')"}]]' } }
  })
  await call(urls.backend, `/jobs/${job.id}/run`, { method: 'POST' })
  let runs = []
  for (let i = 0; i < 120; i++) {
    runs = await call(urls.backend, `/jobs/${job.id}/runs`)
    if (runs[0] && runs[0].status !== 'running') break
    await new Promise((r) => setTimeout(r, 1000))
  }
  console.log(JSON.stringify(runs[0]))
  if (runs[0]?.thread_id) {
    const msgs = await call(urls.backend, `/threads/${runs[0].thread_id}/messages`)
    console.log('job thread messages:', msgs.map((m) => `${m.content.role}: ${JSON.stringify(m.content.parts).slice(0, 160)}`))
  }
  console.log('\nSMOKE DONE')
} catch (err) {
  console.error('\nSMOKE FAILED:', err.message)
  process.exitCode = 1
} finally {
  cleanup()
}
