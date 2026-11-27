import { withCompactionEvents } from './lib/context-events'
import { selectedEffort } from '../../src/shared/reasoning'
import { createModelCallToUIChunkTransform } from '@ai-sdk/workflow'
import {
  convertToModelMessages,
  createAgentUIStream,
  generateText,
  createUIMessageStreamResponse,
  readUIMessageStream,
  validateUIMessages,
  type UIMessage
} from 'ai'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { getRun, start } from 'workflow/api'
import { agentWorkflow } from '../workflows/agent'
import { env } from './env'
import { backend, BackendError, getProject, getProvider, getSettings, listProviders, type ProviderKind } from './lib/backend'
import { createChatAgent, desktopTools } from './lib/chat-agent'
import { buildInstructions } from './lib/instructions'
import { mcpStatus } from './lib/mcp'
import type { McpSelection } from './lib/mcp-selection'
import { registerModelResolver } from './lib/model-resolver'
import { createLanguageModel, listModels, modelCapabilities, resolveModel, type ModelInfo } from './lib/providers'
import type { ToolContext } from './lib/tool-defs'
import { projectChanges } from './lib/project-changes'
import { gitReviewInfo, readGitReview } from './lib/git-review'
import { aggregateChanges, lastTurnChanges } from '../../src/shared/review'
import type { ReviewScope } from '../../src/shared/tool-results'
import { chatErrorText, classifyChatError, finishFailure } from '../../src/shared/chat-errors'
import { recoveryState, updateRecovery } from './lib/model-recovery'
import { cancelModelRequest, cancelModelRun, modelRequestSignal, registerModelRun } from './lib/request-cancellation'
import { cancelOnDisconnect, guardWorkflowStream, heartbeatStream } from './lib/run-stream'
import { dataMessages, storeDataFile } from './lib/data-files'
import { isDataFile, validChatId } from '../../src/shared/data-files'

registerModelResolver()

/** Row shape assistant-ui's AI SDK history adapter reads back (`format` "ai-sdk/v6"). */
const MESSAGE_FORMAT = 'ai-sdk/v6'

type Variables = { role: 'ui' | 'internal' }
const app = new Hono<{ Variables: Variables }>()

app.use(
  '*',
  cors({
    origin: (origin) => origin || '*',
    allowHeaders: ['Authorization', 'Content-Type'],
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    exposeHeaders: ['x-workflow-run-id']
  })
)

app.onError((err, c) => {
  const status = err instanceof BackendError ? err.status : classifyChatError(err).status ?? 500
  console.error('[agent]', err)
  return c.json({ error: chatErrorText(err) }, status as 500)
})

app.get('/health', (c) => c.json({ ok: true, service: 'ebb-agent' }))

app.use('/api/*', async (c, next) => {
  const token = c.req.header('authorization')?.replace(/^Bearer /, '') ?? ''
  if (env.internalToken && token === env.internalToken) c.set('role', 'internal')
  else if (env.uiToken && token === env.uiToken) c.set('role', 'ui')
  else return c.json({ error: 'Missing or invalid token' }, 401)
  await next()
})

// ---------- models ----------

app.post('/api/threads/:id/files', async (c) => {
  const id = c.req.param('id')
  if (!validChatId(id) || !isDataFile(c.req.query('name') ?? '')) return c.json({ error: 'Invalid chat id or unsupported data file' }, 400)
  // Verify the thread exists before creating its dedicated upload folder.
  await backend(`/threads/${encodeURIComponent(id)}`)
  if (!c.req.raw.body) return c.json({ error: 'Missing file bytes' }, 400)
  const name = c.req.query('name') ?? ''
  return c.json(await storeDataFile(id, name, c.req.raw.body, c.req.raw.signal), 201)
})

const modelCache = new Map<string, { at: number; models: ModelInfo[] }>()

async function cachedModels(providerId: string, refresh = false): Promise<ModelInfo[]> {
  const hit = modelCache.get(providerId)
  if (!refresh && hit && Date.now() - hit.at < 5 * 60_000) return hit.models
  const models = await listModels(await getProvider(providerId))
  modelCache.set(providerId, { at: Date.now(), models })
  return models
}

app.get('/api/providers/:id/models', async (c) => {
  const models = await cachedModels(c.req.param('id'), c.req.query('refresh') === '1')
  return c.json(models)
})

app.post('/api/providers/test', async (c) => {
  const body = await c.req.json<{ providerId?: string; kind: ProviderKind; base_url?: string; api_key?: string }>()
  let apiKey = body.api_key
  if (!apiKey && body.providerId) apiKey = (await getProvider(body.providerId)).api_key
  try {
    const models = await listModels({ kind: body.kind, base_url: body.base_url ?? '', api_key: apiKey })
    return c.json({ ok: true, models })
  } catch (err) {
    return c.json({ ok: false, error: (err as Error).message, models: [] })
  }
})

/** Enabled providers with the models the user picked (or every model when none are picked). */
app.get('/api/models', async (c) => {
  const refresh = c.req.query('refresh') === '1'
  const providers = (await listProviders()).filter((p) => p.enabled)
  const groups = await Promise.all(
    providers.map(async (p) => {
      let models: ModelInfo[]
      let error: string | undefined
      try {
        const live = await cachedModels(p.id, refresh)
        models = p.models ? p.models.map((id) => live.find((m) => m.id === id) ?? { id, name: id }) : live
      } catch (err) {
        error = (err as Error).message
        const cached = modelCache.get(p.id)?.models ?? []
        models = p.models ? p.models.map((id) => cached.find((model) => model.id === id) ?? { id, name: id }) : cached
      }
      models = models.map((m) => modelCapabilities(p, m))
      return { providerId: p.id, providerName: p.name, kind: p.kind, models, error }
    })
  )
  return c.json(groups)
})

// ---------- chat ----------

// Project selection establishes a baseline. Polling also picks up writes from
// shell/Python/external editors, independently of mounted chat tool components.
app.get('/api/projects/:id/changes', async (c) => {
  const project = await getProject(c.req.param('id'))
  const after = Math.max(0, Number(c.req.query('after')) || 0)
  return c.json(await projectChanges.scan({ projectId: project.id, projectPath: project.path }, after))
})

app.get('/api/projects/:id/review', async (c) => {
  const project = await getProject(c.req.param('id'))
  const scope = c.req.query('scope') ?? 'last-turn'
  if (!['last-turn', 'history', 'uncommitted', 'unstaged', 'staged', 'committed', 'branch'].includes(scope)) return c.json({ error: 'Invalid review scope' }, 400)
  if (scope === 'history' || scope === 'last-turn') {
    const [tracked, git] = await Promise.all([projectChanges.scan({ projectPath: project.path }), gitReviewInfo(project.path)])
    return c.json({ entries: scope === 'last-turn' ? lastTurnChanges(tracked.entries) : aggregateChanges(tracked.entries), git, warning: tracked.warning })
  }
  return c.json(await readGitReview(project.path, scope as ReviewScope, c.req.query('commit')))
})

interface ChatBody {
  mcpSelection?: McpSelection
  id?: string
  messages: UIMessage[]
  threadId?: string
  mode?: 'chat' | 'agent'
  providerId?: string
  modelId?: string
  reasoningEffort?: string
  projectId?: string | null
  autoApprove?: boolean
  requestId?: string
  metadata?: { custom?: { manualRetry?: boolean } }
}

async function chatContext(body: ChatBody) {
  const [selection, project, settings] = await Promise.all([
    resolveModel(body.providerId, body.modelId),
    body.projectId ? getProject(body.projectId) : null,
    getSettings()
  ])
  const ctx: ToolContext = {
    projectId: project?.id ?? null,
    projectPath: project?.path ?? null,
    threadId: body.threadId ?? body.id ?? null,
    turnId: body.messages.findLast((message) => message.role === 'user')?.id ?? null,
    requestId: body.requestId?.slice(0, 100) ?? null,
    retryLimit: body.metadata?.custom?.manualRetry === true ? 0 : 5,
    providerId: selection.provider.id,
    modelId: selection.modelId
  }
  const instructions = (mode: 'chat' | 'agent', autoApprove: boolean, scheduled = false) =>
    buildInstructions({
      mode,
      autoApprove,
      scheduled,
      projectName: project?.name,
      projectPath: project?.path,
      projectInstructions: project?.instructions,
      customInstructions: typeof settings.custom_instructions === 'string' ? settings.custom_instructions : null
    })
  return { selection, project, ctx, instructions }
}

app.post('/api/chat', async (c) => {
  const startedAt = Date.now()
  const body = await c.req.json<ChatBody>()
  if (body.mcpSelection !== undefined && (!body.mcpSelection || !Array.isArray(body.mcpSelection.serverIds) || !body.mcpSelection.serverIds.every((id) => typeof id === 'string') || !['on-demand', 'preload'].includes(body.mcpSelection.loading))) return c.json({ error: 'Invalid MCP selection' }, 400)
  const chatId = body.threadId ?? body.id
  const messages = await validateUIMessages({ messages: chatId ? await dataMessages(body.messages, chatId) : body.messages })
  body.requestId ||= crypto.randomUUID()
  const signal = modelRequestSignal(body.requestId)
  const cancelled = () => {
    cancelModelRequest(body.requestId!)
    updateRecovery(body.requestId, { phase: 'cancelled', attempt: 0, maxRetries: 0 })
  }
  if (c.req.raw.signal.aborted) cancelled()
  else c.req.raw.signal.addEventListener('abort', cancelled, { once: true })
  const { selection, ctx, instructions } = await chatContext(body)
  signal.throwIfAborted()
  const info = (await cachedModels(selection.provider.id).catch(() => [])).find((m) => m.id === selection.modelId)
  const capabilities = modelCapabilities(selection.provider, info ?? { id: selection.modelId, name: selection.modelId })
  const config = capabilities.reasoningConfig
  const reasoningEffort = selectedEffort(config, body.reasoningEffort)
  if (body.reasoningEffort != null && !reasoningEffort) return c.json({ error: 'Unsupported reasoning effort for this model. Refresh models or choose provider default.' }, 400)
  const autoApprove = Boolean(body.autoApprove)
  const metadata = { providerId: selection.provider.id, modelId: selection.modelId, providerName: selection.provider.name, mode: body.mode ?? 'chat' }

  if (body.mode === 'agent') {
    const modelMessages = await convertToModelMessages(messages, { tools: desktopTools('agent', ctx) })
    const run = await start(agentWorkflow, [
      {
        messages: modelMessages,
        providerId: selection.provider.id,
        providerKind: selection.provider.kind,
        modelId: selection.modelId,
        contextWindow: info?.contextWindow,
        reasoningEffort,
        reasoningConfig: config,
        mcpSelection: body.mcpSelection,
        instructions: instructions('agent', autoApprove),
        ctx,
        autoApprove
      }
    ])
    registerModelRun(body.requestId, run.runId)
    const abortRun = () => { void run.cancel().catch(() => {}) }
    const stop = () => { cancelled() }
    if (signal.aborted) abortRun()
    else signal.addEventListener('abort', abortRun, { once: true })
    const dispose = () => { c.req.raw.signal.removeEventListener('abort', cancelled); signal.removeEventListener('abort', abortRun) }
    void run.returnValue.then(dispose, dispose)
    const response = createUIMessageStreamResponse({
      stream: withCompactionEvents(guardWorkflowStream(run.readable.pipeThrough(createModelCallToUIChunkTransform()), run.returnValue, (state) => updateRecovery(ctx.requestId, state)).pipeThrough(new TransformStream({
        transform(chunk, controller) {
          controller.enqueue(chunk.type === 'finish' ? { ...chunk, messageMetadata: { ...metadata, workedMs: Date.now() - startedAt } } : chunk)
        }
      })), body.requestId),
      headers: { 'x-workflow-run-id': run.runId }
    })
    return new Response(
      cancelOnDisconnect(heartbeatStream(response.body!), c.req.raw.signal, stop, () => c.req.raw.signal.removeEventListener('abort', cancelled)),
      { status: response.status, headers: response.headers }
    )
  }

  const agent = await createChatAgent({ selection, ctx, mcpSelection: body.mcpSelection, instructions: instructions('chat', autoApprove), autoApprove, reasoningEffort, reasoningConfig: config, contextWindow: info?.contextWindow })
  const stream = await createAgentUIStream({
    agent,
    uiMessages: messages,
    sendReasoning: true,
    abortSignal: signal,
    onError: (error) => { updateRecovery(ctx.requestId, { phase: 'failed', attempt: 0, maxRetries: ctx.retryLimit ?? 5, failure: classifyChatError(error) }); return chatErrorText(error) },
    messageMetadata: ({ part }) => {
      if (part.type === 'start') return metadata
      if (part.type === 'finish') return { ...metadata, workedMs: Date.now() - startedAt, usage: part.totalUsage }
      return undefined
    }
  })
  const response = createUIMessageStreamResponse({ stream: withCompactionEvents(stream, body.requestId) })
  return new Response(cancelOnDisconnect(heartbeatStream(response.body!), c.req.raw.signal, cancelled, () => c.req.raw.signal.removeEventListener('abort', cancelled)), { status: response.status, headers: response.headers })
})

app.get('/api/chat/recovery/:id', (c) => c.json(recoveryState(c.req.param('id')) ?? null))

/** Reconnect to a durable agent run's stream (resumable streaming). */
app.get('/api/chat/:runId/stream', async (c) => {
  const runId = c.req.param('runId')
  const startIndex = Number(c.req.query('startIndex') ?? '0')
  const run = getRun(runId)
  const response = createUIMessageStreamResponse({
    stream: guardWorkflowStream(run
      .getReadable({ startIndex: 0 })
      .pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex: Number.isSafeInteger(startIndex) && startIndex > 0 ? startIndex : 0 })), run.returnValue, () => {}),
    headers: { 'x-workflow-run-id': runId }
  })
  return new Response(cancelOnDisconnect(heartbeatStream(response.body!), c.req.raw.signal, () => {
    cancelModelRun(runId)
    void run.cancel().catch(() => {})
  }), { status: response.status, headers: response.headers })
})

app.post('/api/runs/:runId/cancel', async (c) => {
  cancelModelRun(c.req.param('runId'))
  await getRun(c.req.param('runId')).cancel()
  return c.json({ ok: true })
})

// ---------- titles ----------

app.post('/api/threads/:id/title', async (c) => {
  const id = c.req.param('id')
  const { messages = [], completed, providerId, modelId } = await c.req.json<{ messages?: UIMessage[]; completed?: boolean; providerId?: string; modelId?: string }>()
  const firstText = messages.find((message) => message.role === 'user')?.parts
    .flatMap((part) => part.type === 'text' ? [part.text] : [])
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  let title = firstText?.slice(0, 48).trimEnd() || 'New chat'
  const reply = messages.find((message) => message.role === 'assistant')?.parts
    .flatMap((part) => part.type === 'text' ? [part.text] : []).join(' ').trim().slice(0, 1500)
  if (completed === true && firstText && reply) {
    try {
      const selection = await resolveModel(providerId, modelId)
      const { text } = await generateText({
        model: createLanguageModel(selection.provider, selection.modelId),
        system: 'Write a short conversation title in 3–6 words. Return only the title.',
        prompt: JSON.stringify({ question: firstText.slice(0, 2000), reply }),
        maxOutputTokens: 64,
        maxRetries: 0,
        abortSignal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15000)])
      })
      const cleaned = text.trim().split('\n')[0].replace(/^["'“]+|["'”]+$/g, '').trim()
      if (cleaned) title = cleaned.slice(0, 80)
    } catch { /* Keep a short title if the provider cannot generate one. */ }
  }
  await backend(`/threads/${id}`, { method: 'PATCH', body: { title } }).catch(() => {})
  return c.json({ title })
})

// ---------- scheduled jobs ----------

app.post('/api/jobs/run', async (c) => {
  if (c.get('role') !== 'internal') return c.json({ error: 'Internal token required' }, 403)
  const body = await c.req.json<{ name: string; prompt: string; timeoutMs?: number; mode?: 'chat' | 'agent'; providerId?: string; modelId?: string; projectId?: string | null }>()
  const mode = body.mode === 'chat' ? 'chat' : 'agent'
  const timeoutMs = Number.isFinite(body.timeoutMs) ? Math.max(1000, Math.min(body.timeoutMs!, 30 * 60_000)) : 300_000
  const { selection, project, ctx, instructions } = await chatContext({ messages: [], providerId: body.providerId, modelId: body.modelId, projectId: body.projectId })

  const thread = await backend<{ id: string }>('/threads', {
    method: 'POST',
    body: { project_id: project?.id ?? null, title: `⏱ ${body.name}`, mode }
  })
  const userMessage: UIMessage = { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: body.prompt }] }
  await backend(`/threads/${thread.id}/messages`, {
    method: 'POST',
    body: { id: userMessage.id, parent_id: null, format: MESSAGE_FORMAT, content: { role: 'user', parts: userMessage.parts } }
  })

  try {
    if (mode === 'chat') {
      const agent = await createChatAgent({ selection, ctx: { ...ctx, threadId: thread.id, turnId: userMessage.id }, instructions: instructions('chat', true, true), autoApprove: true })
      const result = await agent.stream({ prompt: body.prompt, abortSignal: AbortSignal.timeout(timeoutMs) })
      let assistant: UIMessage | undefined
      for await (const message of readUIMessageStream({ stream: result.toUIMessageStream() })) assistant = message
      const failure = finishFailure(await result.finishReason)
      if (failure) throw failure
      if (assistant) await backend(`/threads/${thread.id}/messages`, {
        method: 'POST', body: { id: assistant.id || crypto.randomUUID(), parent_id: userMessage.id, format: MESSAGE_FORMAT, content: { role: 'assistant', parts: assistant.parts, metadata: { modelId: selection.modelId, providerName: selection.provider.name, mode } } }
      })
      return c.json({ text: await result.text, threadId: thread.id })
    }

    const run = await start(agentWorkflow, [
      {
        messages: [{ role: 'user', content: body.prompt }],
        providerId: selection.provider.id,
        providerKind: selection.provider.kind,
        modelId: selection.modelId,
        instructions: instructions('agent', true, true),
        ctx: { ...ctx, threadId: thread.id, turnId: userMessage.id },
        autoApprove: true
      }
    ])

    const deadline = setTimeout(() => { void run.cancel().catch(() => {}) }, timeoutMs)
    try {
      let assistant: UIMessage | undefined
      for await (const message of readUIMessageStream({ stream: run.readable.pipeThrough(createModelCallToUIChunkTransform()) })) {
        assistant = message
      }
      const result = await run.returnValue
      if (assistant) {
        await backend(`/threads/${thread.id}/messages`, {
          method: 'POST',
          body: {
            id: assistant.id || crypto.randomUUID(),
            parent_id: userMessage.id,
            format: MESSAGE_FORMAT,
            content: { role: 'assistant', parts: assistant.parts, metadata: { modelId: selection.modelId, providerName: selection.provider.name, mode: 'agent' } }
          }
        })
      }
      return c.json({ text: result.text, threadId: thread.id, runId: run.runId })
    } finally { clearTimeout(deadline) }
  } catch (error) {
    const message = chatErrorText(error)
    await backend(`/threads/${thread.id}/messages`, { method: 'POST', body: { id: crypto.randomUUID(), parent_id: userMessage.id, format: MESSAGE_FORMAT, content: { role: 'assistant', parts: [{ type: 'text', text: `Scheduled task failed: ${message}` }] } } }).catch(() => {})
    return c.json({ error: message, threadId: thread.id }, 500)
  }
})

// ---------- MCP ----------

app.get('/api/mcp/status', async (c) => c.json(await mcpStatus()))

export default app
