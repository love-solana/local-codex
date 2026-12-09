import { z } from 'zod'

export const actionPlanSchema = z.object({
  steps: z.array(z.object({ id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/), tool: z.string().min(1), args: z.record(z.string(), z.unknown()) })).min(1).max(100),
  output: z.object({ format: z.enum(['text', 'json', 'table']), source: z.unknown(), title: z.string().max(200).optional() })
})
export type ActionPlan = z.infer<typeof actionPlanSchema>

/** Typed value binding, never interpolation/eval. Paths use JSON Pointer. */
export function resolveBindings(value: unknown, results: Map<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map(v => resolveBindings(v, results))
  if (!value || typeof value !== 'object') return value
  const obj = value as Record<string, unknown>
  if (Object.hasOwn(obj, '$from')) {
    const binding = obj.$from as { step?: string; path?: string }
    if (Object.keys(obj).length !== 1 || !binding || typeof binding.step !== 'string' || !results.has(binding.step)) throw new Error('Binding must reference a completed earlier step')
    let result = results.get(binding.step)
    const pointer = binding.path ?? ''
    if (typeof pointer !== 'string' || (pointer && !pointer.startsWith('/'))) throw new Error('Binding path must be a JSON Pointer')
    for (const key of pointer ? pointer.slice(1).split('/').map(k => k.replace(/~1/g, '/').replace(/~0/g, '~')) : []) {
      if (['__proto__', 'prototype', 'constructor'].includes(key) || result === null || typeof result !== 'object' || !Object.hasOwn(result, key)) throw new Error(`Missing binding path: ${pointer}`)
      result = (result as Record<string, unknown>)[key]
    }
    return result
  }
  return Object.fromEntries(Object.entries(obj).map(([k,v]) => [k,resolveBindings(v,results)]))
}

export function validatePlan(plan: ActionPlan, allowed: (tool: string) => boolean): void {
  const results = new Map<string, unknown>()
  function references(v: unknown): void {
    if (!v || typeof v !== 'object') return
    if ('$from' in v) {
      const b = (v as { $from: { step?: string; path?: string } }).$from
      if (!b || !results.has(b.step ?? '') || Object.keys(v).length !== 1 || (b.path !== undefined && (typeof b.path !== 'string' || (b.path !== '' && !b.path.startsWith('/'))))) throw new Error('Bindings must reference an earlier step and use a JSON Pointer')
    } else Object.values(v).forEach(references)
  }
  for (const step of plan.steps) {
    if (results.has(step.id)) throw new Error(`Duplicate step id: ${step.id}`)
    if (!allowed(step.tool) || step.tool === 'schedule_task') throw new Error(`Unsupported scheduled action: ${step.tool}`)
    references(step.args)
    // Snapshot refs expire. A fixed ref saved today cannot safely target tomorrow's DOM.
    for (const key of ['ref','containerRef']) if (typeof step.args[key] === 'string') throw new Error(`Step ${step.id}: saved browser refs expire; bind a fresh result or use browser_evaluate with a stable selector`)
    results.set(step.id, null)
  }
  references(plan.output.source)
  if (plan.output.source === undefined) throw new Error('Choose the result source before scheduling')
}

export function formatPlanResult(output: ActionPlan['output'], value: unknown): string {
  const text = output.format === 'text' && typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? 'null'
  return `${output.title ? `${output.title}\n` : ''}${text}`.slice(0, 100_000)
}
