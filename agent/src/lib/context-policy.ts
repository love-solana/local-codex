export type ContextDecision = 'full-history' | 'compact' | 'reuse-checkpoint'

/** Missing capacity is not evidence that a conversation is too large. */
export function contextDecision(tokens: number, capacity: number | undefined, rejected: boolean, hasCheckpoint: boolean, threshold?: number): ContextDecision {
  if (rejected) return 'compact'
  if (!capacity || !Number.isFinite(capacity) || capacity <= 0) return 'full-history'
  const limit = contextInputLimit(capacity, threshold)
  if (tokens <= limit) return 'full-history'
  return hasCheckpoint ? 'reuse-checkpoint' : 'compact'
}

export function contextInputLimit(capacity: number, threshold?: number) {
  return threshold === undefined
    ? Math.floor(capacity * 0.8) - Math.min(8192, Math.floor(capacity * 0.15))
    : Math.floor(capacity * threshold / 100)
}

export function providerContextPolicy(options: Record<string, unknown> | undefined, modelId: string) {
  const overrides = options?.compact_thresholds as Record<string, unknown> | undefined
  const raw = overrides && Object.hasOwn(overrides, modelId) ? overrides[modelId] : options?.compact_threshold
  return {
    threshold: typeof raw === 'number' && raw >= 25 && raw <= 95 ? raw : undefined,
    strategy: options?.compact_strategy === 'drop' || options?.compact_strategy === 'reset' ? options.compact_strategy : 'summarize'
  } as const
}
