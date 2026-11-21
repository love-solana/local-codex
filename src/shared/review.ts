import { fileChangeResult, type FileChangeResult } from './tool-results'

export function snapshotText(change: FileChangeResult, side: 'before' | 'after') {
  return change.lines.filter((line) => line.type !== (side === 'before' ? 'added' : 'removed')).map((line) => line.text + (line.noNewline ? '' : '\n')).join('')
}

export function aggregateChanges(entries: readonly FileChangeResult[]): FileChangeResult[] {
  const groups = new Map<string, FileChangeResult[]>()
  for (const entry of entries) {
    const key = `${entry.projectPath}/${entry.path}`
    const group = groups.get(key) ?? []
    group.push(entry)
    groups.set(key, group)
  }
  return [...groups.values()].flatMap((group) => {
    const first = group[0]
    const last = group.at(-1)!
    if (group.length === 1) return [first]
    // A truncated snapshot cannot reconstruct omitted source; show the latest
    // snapshot honestly instead of synthesizing an incorrect combined diff.
    if (group.some((change) => change.truncated)) return [{ ...last, truncated: true }]
    const before = snapshotText(first, 'before')
    const after = snapshotText(last, 'after')
    if (before === after && first.operation !== 'created' && last.operation !== 'deleted') return []
    if (first.operation === 'created' && last.operation === 'deleted') return []
    return [{ ...last, ...fileChangeResult(first.path, first.projectPath, before, after, first.operation === 'created'), id: last.id, operation: last.operation === 'deleted' ? 'deleted' : first.operation === 'created' ? 'created' : 'edited' }]
  })
}

export function lastTurnChanges(entries: readonly FileChangeResult[]) {
  const latest = entries.findLast((entry) => entry.turnId)
  if (latest?.turnId) return aggregateChanges(entries.filter((entry) => entry.turnId === latest.turnId && entry.threadId === latest.threadId))
  // Older records lack turn IDs. Keep their snapshot label and do not pretend
  // unrelated historical edits came from the same turn.
  return entries.length ? [entries.at(-1)!] : []
}
