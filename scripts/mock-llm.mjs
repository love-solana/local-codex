// Scripted OpenAI-compatible chat server for offline testing of the agent stack.
// A user message containing [[tool:NAME {"json":"args"}]] makes the model call that tool;
// after a tool result it answers with a summary of the result. Otherwise it echoes.
import http from 'node:http'

const MODELS = ['mock-agent', 'mock-agent-2']
const failures = new Map()
const requests = []

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'user') continue
    if (typeof m.content === 'string') return m.content
    return (m.content ?? []).map((p) => p.text ?? '').join(' ')
  }
  return ''
}

function plan(messages) {
  if (/Write a short title/i.test(lastUserText(messages))) return { text: 'Mock Conversation Title' }
  const last = messages.at(-1)
  if (last?.role === 'tool') {
    const toolMessages = []
    for (let i = messages.length - 1; i >= 0 && messages[i].role === 'tool'; i--) toolMessages.unshift(messages[i])
    const results = toolMessages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join(' | ')
    const text = lastUserText(messages)
    const calls = [...text.matchAll(/\[\[tool:([\w-]+)\s*(\{.*?\})?\]\]/g)]
    const done = messages.filter((m) => m.role === 'tool').length
    if (done < calls.length) return { tool: calls[done] }
    return { text: process.env.MOCK_LLM_READABLE_RESULTS ? 'The tool finished. You can review saved file edits in the Changes pane.' : `Tool result: ${results.slice(0, 400)}` }
  }
  const text = lastUserText(messages)
  const call = text.match(/\[\[tool:([\w-]+)\s*(\{.*?\})?\]\]/)
  if (call) return { tool: call }
  return { text: `Echo: ${text.slice(0, 200)}` }
}

function chunk(res, model, delta, finish = null) {
  res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/test/requests') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(requests)) }
  if (req.method === 'GET' && req.url === '/test/stats') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(Object.fromEntries(failures))) }
  if (req.method === 'GET' && req.url.endsWith('/models')) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ object: 'list', data: MODELS.map((id) => ({ id, object: 'model', owned_by: 'mock' })) }))
  }
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    res.statusCode = 404
    return res.end('{}')
  }
  let raw = ''
  for await (const c of req) raw += c
  const body = JSON.parse(raw)
  requests.push(body); if (requests.length > 100) requests.shift()
  const text = lastUserText(body.messages)
  const forced = text.match(/\[\[fail:(\d+):(\d+)\]\]/) ?? (body.messages.at(-1)?.role === 'tool' ? text.match(/\[\[fail-after-tool:(\d+):(\d+)\]\]/) : null)
  if (forced) {
    const count = (failures.get(text) ?? 0) + 1
    failures.set(text, count)
    if (count <= Number(forced[2])) { res.statusCode = Number(forced[1]); res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ error: { message: `Scripted provider failure HTTP ${forced[1]}` } })) }
  }
  if (text.includes('[[empty]]') || text.includes('[[truncate]]') || text.includes('[[output-limit]]')) {
    res.setHeader('Content-Type', 'text/event-stream')
    chunk(res, body.model, { role: 'assistant', content: '' })
    if (!text.includes('[[empty]]')) chunk(res, body.model, { content: 'Partial progress before the interruption.' })
    if (!text.includes('[[truncate]]')) chunk(res, body.model, {}, text.includes('[[output-limit]]') ? 'length' : 'stop')
    return res.end('data: [DONE]\n\n')
  }
  const decision = plan(body.messages)
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  const toolCall = decision.tool && {
    id: `call_${Math.random().toString(36).slice(2, 10)}`,
    type: 'function',
    function: { name: decision.tool[1], arguments: decision.tool[2] ?? '{}' }
  }

  if (!body.stream) {
    res.setHeader('Content-Type', 'application/json')
    return res.end(
      JSON.stringify({
        id: 'mock',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model,
        choices: [
          {
            index: 0,
            message: toolCall ? { role: 'assistant', content: null, tool_calls: [toolCall] } : { role: 'assistant', content: decision.text },
            finish_reason: toolCall ? 'tool_calls' : 'stop'
          }
        ],
        usage
      })
    )
  }

  res.setHeader('Content-Type', 'text/event-stream')
  chunk(res, body.model, { role: 'assistant', content: '' })
  if (toolCall) {
    chunk(res, body.model, { tool_calls: [{ index: 0, ...toolCall }] })
    chunk(res, body.model, {}, 'tool_calls')
  } else {
    for (const word of decision.text.match(/\S+\s*/g) ?? []) chunk(res, body.model, { content: word })
    chunk(res, body.model, {}, 'stop')
  }
  res.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', model: body.model, choices: [], usage })}\n\n`)
  res.end('data: [DONE]\n\n')
})

const port = Number(process.env.MOCK_LLM_PORT ?? 0)
server.listen(port, '127.0.0.1', () => {
  console.log(`MOCK_LLM_LISTENING ${server.address().port}`)
})
