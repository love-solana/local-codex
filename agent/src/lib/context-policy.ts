export type ContextDecision = 'full-history' | 'compact' | 'reuse-checkpoint'

/** Missing capacity is not evidence that a conversation is too large. */
export function contextDecision(tokens: number, capacity: number | undefined, rejected: boolean, hasCheckpoint: boolean): ContextDecision {
  if (rejected) return 'compact'
  if (!capacity || !Number.isFinite(capacity) || capacity <= 0) return 'full-history'
  const limit = Math.floor(capacity * 0.8) - Math.min(8192, Math.floor(capacity * 0.15))
  if (tokens <= limit) return 'full-history'
  return hasCheckpoint ? 'reuse-checkpoint' : 'compact'
}
