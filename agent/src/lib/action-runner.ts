import { actionPlanSchema, validatePlan, resolveBindings, formatPlanResult } from './action-plan'
import { TOOL_DEFS, type ToolName, type ToolContext } from './tool-defs'
import { runTool } from './tool-impl'
import { callMcpTool } from './mcp'

export const supportedAction = (name: string): boolean => name === 'call_mcp_tool' || name === 'http_request' || Object.hasOwn(TOOL_DEFS, name)

function preview(value: unknown): unknown {
  const text = JSON.stringify(value) ?? 'null'
  return text.length > 20_000 ? { preview: text.slice(0,20_000), truncated: true } : value
}

/** No model, agent, provider resolution, or automatic step replay on this path. */
export async function executeActionPlan(
  raw: unknown,
  ctx: ToolContext,
  signal: AbortSignal,
  onProgress?: (details: { mode: 'ActionsRunOnly'; steps: { id: string; tool: string; status: string; output?: unknown; error?: string }[] }) => void
) {
  ctx = { ...ctx, abortSignal: signal }
  const plan = actionPlanSchema.parse(raw)
  validatePlan(plan, supportedAction)
  const results = new Map<string, unknown>()
  const steps: { id: string; tool: string; status: string; output?: unknown; error?: string }[] = []
  for (const step of plan.steps) {
    const entry: typeof steps[number] = { id: step.id, tool: step.tool, status: 'running' }
    steps.push(entry)
    onProgress?.({ mode: 'ActionsRunOnly', steps: steps.map(s => ({ ...s })) })
    try {
      signal.throwIfAborted()
      const args = resolveBindings(step.args, results) as Record<string, any>
      let result: unknown
      if (step.tool === 'call_mcp_tool') {
        if (typeof args.serverId !== 'string' || typeof args.name !== 'string' || !args.arguments || typeof args.arguments !== 'object' || Array.isArray(args.arguments)) throw new Error('MCP action needs serverId, name and arguments')
        result = await callMcpTool(args.serverId, args.name, args.arguments, signal)
      } else if (step.tool === 'http_request') {
        const response = await fetch(args.url, { method: args.method ?? 'GET', headers: args.headers, body: args.body === undefined ? undefined : typeof args.body === 'string' ? args.body : JSON.stringify(args.body), signal })
        const text = await response.text()
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0,500)}`)
        try { result = JSON.parse(text) } catch { result = text }
      } else {
        const def = TOOL_DEFS[step.tool as ToolName]
        if ('project' in def && def.project && !ctx.projectPath) throw new Error('This action needs a project folder')
        result = await runTool(step.tool as ToolName, def.inputSchema.parse(args), ctx)
      }
      if (typeof result === 'string') { try { result = JSON.parse(result) } catch { /* plain text */ } }
      if (result && typeof result === 'object' && ('error' in result && result.error || 'exitCode' in result && result.exitCode !== 0 || 'exit_code' in result && result.exit_code !== 0 || 'timedOut' in result && result.timedOut || 'timed_out' in result && result.timed_out)) throw new Error(JSON.stringify(result))
      results.set(step.id, result)
      entry.status = 'succeeded'; entry.output = preview(result)
      onProgress?.({ mode: 'ActionsRunOnly', steps: steps.map(s => ({ ...s })) })
      signal.throwIfAborted()
    } catch (error) {
      entry.status = 'failed'; entry.error = (error as Error).message
      return { ok: false, text: '', error: `Step ${step.id}: ${entry.error}`, details: { mode: 'ActionsRunOnly', steps } }
    }
  }
  try {
    const value = resolveBindings(plan.output.source, results)
    if (plan.output.format === 'table' && (!Array.isArray(value) || value.some(r => !r || typeof r !== 'object' || Array.isArray(r)))) throw new Error('Table output needs an array of records')
    return { ok: true, text: formatPlanResult(plan.output,value), details: { mode: 'ActionsRunOnly', steps, display: { ...plan.output, value: plan.output.format === 'table' && Array.isArray(value) ? value.slice(0,200) : preview(value), totalRows: Array.isArray(value) ? value.length : undefined } } }
  } catch (error) {
    return { ok: false, text: '', error: `Result formatting: ${(error as Error).message}`, details: { mode: 'ActionsRunOnly', steps } }
  }
}
