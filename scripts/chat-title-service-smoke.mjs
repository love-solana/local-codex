import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const data = await mkdtemp(path.join(tmpdir(), 'ebb-title-test-'))
const saved = new Map(), calls = []
let base, child
const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  const json = (value) => res.end(JSON.stringify(value))
  let text = ''; for await (const part of req) text += part
  const body = text ? JSON.parse(text) : {}
  if (req.url.startsWith('/internal/providers/')) {
    const google = req.url.endsWith('/google')
    return json({ id: google ? 'google' : 'local', kind: google ? 'google' : 'ollama', base_url: google ? base + '/google/v1beta' : process.env.EBB_TITLE_LOCAL_BASE || base + '/v1', enabled: true, options: {} })
  }
  if (req.url.startsWith('/threads/') && req.method === 'PATCH') { saved.set(req.url, body.title); return json({ id: req.url.split('/').at(-1), ...body }) }
  if (req.url === '/v1/chat/completions') {
    calls.push(body)
    // Reproduce thinking-only Qwen output when the old 64-token budget is used.
    return json({ id: 'title', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: body.max_tokens > 64 ? 'Friendly Greeting and Assistance' : '', reasoning_content: 'Thinking about the greeting.' }, finish_reason: body.max_tokens > 64 ? 'stop' : 'length' }], usage: { prompt_tokens: 70, completion_tokens: 100, total_tokens: 170 } })
  }
  if (req.url.startsWith('/google/v1beta/models/')) {
    calls.push(body)
    return json({ candidates: [{ content: { role: 'model', parts: [{ text: 'Friendly Greeting and Assistance' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 } })
  }
  res.statusCode = 404; json({ error: 'Unknown test route' })
})
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
  const reserve = createServer()
  await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve))
  const port = reserve.address().port
  await new Promise((resolve) => reserve.close(resolve))
  const agent = `http://127.0.0.1:${port}`
  const logs = []
  child = spawn(process.execPath, [process.env.EBB_TEST_AGENT_ENTRY || path.join(root, 'agent/.output/server/index.mjs')], { cwd: data, windowsHide: true, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), EBB_BACKEND_URL: base, EBB_UI_TOKEN: 'title-test-ui', EBB_INTERNAL_TOKEN: 'title-test-internal', EBB_DATA_DIR: data, WORKFLOW_LOCAL_DATA_DIR: path.join(data, 'workflow'), WORKFLOW_LOCAL_BASE_URL: agent }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.on('data', (text) => logs.push(String(text)))
  for (let n = 0; ; n++) {
    try { if ((await fetch(agent + '/health')).ok) break } catch {}
    if (n > 100) throw new Error('Test agent did not start: ' + logs.join('').slice(-1000))
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  for (const [providerId, modelId] of [['local', 'qwen3.8-flash-next-iq3_xxs'], ['google', 'gemini-3.5-flash-lite']]) {
    const res = await fetch(agent + `/api/threads/title-${providerId}/title`, { method: 'POST', headers: { Authorization: 'Bearer title-test-ui', 'Content-Type': 'application/json' }, body: JSON.stringify({ completed: true, providerId, modelId, messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }, { role: 'assistant', parts: [{ type: 'text', text: 'Hi! How can I help you today?' }] }] }), signal: AbortSignal.timeout(70000) })
    assert.equal(res.status, 200)
    const result = await res.json()
    assert.notEqual(result.title, 'hi')
    assert.notEqual(result.title, 'New chat')
    assert.ok(result.title.trim().split(/\s+/).length >= 2, result.title)
    assert.equal(saved.get(`/threads/title-${providerId}`), result.title)
    console.log(`PASS ${providerId}: generated and saved title: ${result.title}`)
  }
  if (!process.env.EBB_TITLE_LOCAL_BASE) {
    assert.equal(calls[0].model, 'qwen3.8-flash-next-iq3_xxs')
    assert.equal(calls[0].reasoning_effort, 'low')
    assert.equal(calls[0].max_tokens, 512)
  }
} finally {
  if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited }
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await rm(data, { recursive: true, force: true })
}
