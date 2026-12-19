import { runShell } from './shell'
import { fileChangeResult } from '../../../src/shared/tool-results'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { env } from '../env'
import { backend } from './backend'
import type { ToolContext, ToolName } from './tool-defs'
import { projectChanges } from './project-changes'
import { actionPlanSchema, validatePlan } from './action-plan'
import { TOOL_DEFS } from './tool-defs'

const MAX_TEXT = 60_000
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', 'target', '.next', '.output', '.venv', '__pycache__', '.workflow-data', '.nitro'])

export interface ImageResult {
  kind: 'image'
  mediaType: string
  data: string
  description: string
}

function clip(text: string, max = MAX_TEXT): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…(truncated ${text.length - max} chars)`
}

async function bridge(action: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
  if (!env.bridgeUrl) throw new Error('The desktop browser is not available (bridge not configured).')
  const res = await fetch(`${env.bridgeUrl}/browser/${action}`, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${env.internalToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error ?? `Browser action ${action} failed (${res.status})`)
  return data
}

function projectRoot(ctx: ToolContext): string {
  if (!ctx.projectPath) throw new Error('No project folder is selected for this chat.')
  return path.resolve(ctx.projectPath)
}

function resolveInProject(ctx: ToolContext, rel = '.'): string {
  const root = projectRoot(ctx)
  const full = path.resolve(root, rel)
  const relative = path.relative(root, full)
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Path is outside the project: ${rel}`)
  return full
}

function toRel(ctx: ToolContext, full: string): string {
  return path.relative(projectRoot(ctx), full).split(path.sep).join('/') || '.'
}

async function listFiles(ctx: ToolContext, rel: string | undefined, depth: number): Promise<string> {
  const start = resolveInProject(ctx, rel)
  const lines: string[] = []
  const walk = async (dir: string, level: number): Promise<void> => {
    if (lines.length > 2000) return
    const entries = await fs.readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.isDirectory() && IGNORED_DIRS.has(e.name)) continue
      const full = path.join(dir, e.name)
      lines.push(`${'  '.repeat(level)}${e.name}${e.isDirectory() ? '/' : ''}`)
      if (e.isDirectory() && level + 1 < depth) await walk(full, level + 1)
    }
  }
  await walk(start, 0)
  return `${toRel(ctx, start)}/\n${lines.join('\n')}${lines.length > 2000 ? '\n…(truncated)' : ''}`
}

async function* walkFiles(dir: string): AsyncGenerator<string> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (!IGNORED_DIRS.has(e.name)) yield* walkFiles(full)
    } else if (e.isFile()) yield full
  }
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\?/g, '.')
  return new RegExp(`(^|/)${escaped.replace(/\u0000/g, '.*')}$`, 'i')
}

async function searchFiles(ctx: ToolContext, pattern: string, glob: string | undefined, max: number): Promise<string> {
  const re = new RegExp(pattern, 'i')
  const globRe = glob ? globToRegExp(glob) : null
  const root = projectRoot(ctx)
  const hits: string[] = []
  let scanned = 0
  for await (const file of walkFiles(root)) {
    const rel = toRel(ctx, file)
    if (globRe && !globRe.test(rel)) continue
    if (++scanned > 20_000) break
    const stat = await fs.stat(file).catch(() => null)
    if (!stat || stat.size > 1_000_000) continue
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    if (text.includes('\u0000')) continue
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 300)}`)
        if (hits.length >= max) return `${hits.join('\n')}\n…(more results omitted)`
      }
    }
  }
  return hits.length ? hits.join('\n') : 'No matches.'
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article|header|footer)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim()
}

export async function runTool(name: ToolName, input: any, ctx: ToolContext): Promise<unknown> {
  if (!ctx.projectPath || !['write_file', 'edit_file', 'run_command', 'run_python'].includes(name)) return executeTool(name, input, ctx)
  let cursor = 0
  let trackingWarning: string | undefined
  try { cursor = (await projectChanges.scan(ctx)).cursor }
  catch (error) { trackingWarning = `File change tracking unavailable: ${(error as Error).message}` }
  let output: unknown
  let failure: unknown
  try { output = await executeTool(name, input, ctx) }
  catch (error) { failure = error }
  let changes: Awaited<ReturnType<typeof projectChanges.scan>>['entries'] = []
  try { changes = (await projectChanges.scan(ctx, cursor, name)).entries }
  catch (error) { trackingWarning = `File change tracking unavailable: ${(error as Error).message}` }
  if (failure) throw failure
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const direct = output as { kind?: string; path?: string }
    const recorded = direct.kind === 'file-change' ? changes.findLast((change) => change.path === direct.path) : undefined
    return { ...output, ...recorded, changes, ...(trackingWarning ? { trackingWarning } : {}) }
  }
  return output
}

async function executeTool(name: ToolName, input: any, ctx: ToolContext): Promise<unknown> {
  ctx.abortSignal?.throwIfAborted()
  const browser = (action: string, body: Record<string, unknown>) => bridge(action, body, ctx.abortSignal)
  switch (name) {
    case 'cartable_list':
      return backend('/cartable/items?' + new URLSearchParams(input).toString())
    case 'cartable_get':
      return backend(`/cartable/items/${encodeURIComponent(input.id)}`)
    case 'cartable_save':
      return backend(input.id ? `/cartable/items/${encodeURIComponent(input.id)}` : '/cartable/items', { method: input.id ? 'PATCH' : 'POST', body: { item: input.item, expected_revision: input.expected_revision } })
    case 'browser_tabs':
      return browser('tabs', {})
    case 'browser_open':
      return browser('open', input)
    case 'browser_history':
      return browser('history', input)
    case 'browser_snapshot':
      return (await browser('snapshot', input)).text
    case 'browser_click':
      return browser('click', input)
    case 'browser_type':
      return browser('type', input)
    case 'browser_fill_form':
      return browser('fill', input)
    case 'browser_select':
      return browser('select', input)
    case 'browser_press_key':
      return browser('press', input)
    case 'browser_scroll':
      return browser('scroll', input)
    case 'browser_wait':
      return browser('wait', input)
    case 'browser_read_text':
      return (await browser('text', input)).text
    case 'browser_evaluate':
      return browser('evaluate', input)
    case 'browser_screenshot': {
      const shot = await browser('screenshot', input)
      return { kind: 'image', mediaType: shot.mediaType ?? 'image/jpeg', data: shot.data, description: `Screenshot of ${shot.url}` } satisfies ImageResult
    }
    case 'web_fetch': {
      const res = await fetch(input.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' },
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])])
      })
      const type = res.headers.get('content-type') ?? ''
      const body = await res.text()
      const text = type.includes('html') ? htmlToText(body) : body
      return `HTTP ${res.status} ${res.url}\n\n${clip(text, input.maxChars ?? 20_000)}`
    }
    case 'list_files':
      return listFiles(ctx, input.path, input.depth ?? 2)
    case 'read_file': {
      const full = resolveInProject(ctx, input.path)
      const lines = (await fs.readFile(full, 'utf8')).split(/\r?\n/)
      const start = (input.offset ?? 1) - 1
      const slice = lines.slice(start, start + (input.limit ?? 800))
      const body = slice.map((l, i) => `${String(start + i + 1).padStart(5)}| ${l}`).join('\n')
      return clip(`${toRel(ctx, full)} (${lines.length} lines)\n${body}`)
    }
    case 'search_files':
      return searchFiles(ctx, input.pattern, input.glob, input.maxResults ?? 100)
    case 'write_file': {
      const full = resolveInProject(ctx, input.path)
      const before = await fs.readFile(full, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      await fs.mkdir(path.dirname(full), { recursive: true })
      await fs.writeFile(full, input.content, 'utf8')
      return fileChangeResult(toRel(ctx, full), projectRoot(ctx), before ?? '', input.content, before === null)
    }
    case 'edit_file': {
      const full = resolveInProject(ctx, input.path)
      const text = await fs.readFile(full, 'utf8')
      const count = text.split(input.oldText).length - 1
      if (count === 0) throw new Error('oldText was not found in the file.')
      if (count > 1 && !input.replaceAll) throw new Error(`oldText matches ${count} places; make it unique or set replaceAll.`)
      const next = input.replaceAll ? text.split(input.oldText).join(input.newText) : text.replace(input.oldText, () => input.newText)
      await fs.writeFile(full, next, 'utf8')
      return fileChangeResult(toRel(ctx, full), projectRoot(ctx), text, next, false)
    }
    case 'run_command':
      return runShell(input.command, resolveInProject(ctx, input.cwd), input.timeoutSecs ?? 120, input.shell, ctx.abortSignal)
    case 'read_files_by_python': {
      if (!env.workerUrl) throw new Error('The Python worker is not running.')
      if (!ctx.threadId) throw new Error('A chat is required for uploaded file analysis.')
      const res = await fetch(`${env.workerUrl}/analyze`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.internalToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: ctx.threadId, code: input.code, timeout: input.timeoutSecs ?? 180 }),
        signal: AbortSignal.any([AbortSignal.timeout(((input.timeoutSecs ?? 180) + 15) * 1000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])])
      })
      if (!res.ok) throw new Error(`Python analysis error ${res.status}: ${(await res.text()).slice(0, 1000)}`)
      return res.json()
    }
    case 'run_python': {
      if (!env.workerUrl) throw new Error('The Python worker is not running.')
      const res = await fetch(`${env.workerUrl}/exec`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.internalToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: input.code, cwd: ctx.projectPath ?? null, timeout: input.timeoutSecs ?? 120 }),
        signal: ctx.abortSignal
      })
      if (!res.ok) throw new Error(`Python worker error ${res.status}`)
      return res.json()
    }
    case 'schedule_task': {
      const actions = input.mode === 'ActionsRunOnly'
      if (actions) validatePlan(actionPlanSchema.parse(input.plan), name => name === 'http_request' || name === 'call_mcp_tool' || Object.hasOwn(TOOL_DEFS,name))
      else if (!input.prompt?.trim()) throw new Error('AIAgent schedules require a prompt')
      const job = await backend<{ id: string; next_run_at: string | null }>('/jobs', {
        method: 'POST',
        body: {
          name: input.name,
          idempotency_key: ctx.threadId && ctx.turnId ? JSON.stringify([ctx.threadId, ctx.turnId, input.name, input.schedule]) : undefined,
          schedule: input.schedule,
          kind: actions ? 'actions' : 'workflow',
          origin_thread_id: ctx.threadId ?? undefined,
          timezone: input.timezone ?? 'local',
          project_id: ctx.projectId ?? null,
          payload: actions ? input.plan : { prompt: input.prompt, execution: 'workflow', provider_id: ctx.providerId, model_id: ctx.modelId }
        }
      })
      return { created: true, jobId: job.id, nextRun: job.next_run_at }
    }
  }
}
