export interface ShellResult {
  kind: 'shell'
  shell: 'powershell' | 'cmd' | 'sh'
  command: string
  cwd: string
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  durationMs: number
  outputTruncated?: boolean
  error?: string
}

export interface DiffLine {
  type: 'context' | 'added' | 'removed'
  text: string
  oldLine?: number
  newLine?: number
  noNewline?: boolean
}

export interface FileChangeResult {
  kind: 'file-change'
  path: string
  projectPath: string
  operation: 'created' | 'edited' | 'deleted'
  added: number
  removed: number
  lines: DiffLine[]
  truncated: boolean
  id?: string
  sequence?: number
  createdAt?: string
  source?: string
  threadId?: string | null
  turnId?: string | null
}

export type ReviewScope = 'last-turn' | 'history' | 'uncommitted' | 'unstaged' | 'staged' | 'committed' | 'branch'
export interface GitReviewInfo {
  available: boolean
  branch?: string
  base?: string
  commits: { id: string; title: string }[]
  reason?: string
}
export interface ReviewResponse {
  entries: FileChangeResult[]
  git: GitReviewInfo
  warning?: string
}

export interface ProjectChangesResponse {
  projectPath: string
  entries: FileChangeResult[]
  cursor: number
  warning?: string
}

export function resultFileChanges(result: unknown): FileChangeResult[] {
  if (!result || typeof result !== 'object') return []
  const item = result as { kind?: string; changes?: unknown[] }
  const valid = (value: unknown): value is FileChangeResult => {
    if (!value || typeof value !== 'object') return false
    const change = value as FileChangeResult
    return change.kind === 'file-change' && typeof change.path === 'string' && typeof change.projectPath === 'string' && Array.isArray(change.lines) && typeof change.added === 'number' && typeof change.removed === 'number'
  }
  const changes = (Array.isArray(item.changes) ? item.changes : []).filter(valid)
  if (valid(result) && !changes.some((change) => change.id && change.id === result.id)) changes.unshift(result)
  return changes
}

// Bound the matrix for large rewrites. The fallback still produces a valid
// diff, replacing the changed region between the shared prefix and suffix.
export function diffLines(before: string, after: string): DiffLine[] {
  const split = (text: string) => text.replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? []
  const a = split(before)
  const b = split(after)
  const lines: DiffLine[] = []
  let oldLine = 1
  let newLine = 1
  const push = (type: DiffLine['type'], text: string) => {
    lines.push({ type, text: text.replace(/\n$/, ''), ...(!text.endsWith('\n') ? { noNewline: true } : {}), ...(type !== 'added' ? { oldLine: oldLine++ } : {}), ...(type !== 'removed' ? { newLine: newLine++ } : {}) })
  }
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) push('context', a[prefix++])
  let endA = a.length
  let endB = b.length
  while (endA > prefix && endB > prefix && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const n = endA - prefix
  const m = endB - prefix
  if ((n + 1) * (m + 1) <= 2_000_000) {
    const width = m + 1
    const matrix = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        matrix[i * width + j] = a[prefix + i] === b[prefix + j]
          ? matrix[(i + 1) * width + j + 1] + 1
          : Math.max(matrix[(i + 1) * width + j], matrix[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n || j < m) {
      if (i < n && j < m && a[prefix + i] === b[prefix + j]) { push('context', a[prefix + i++]); j++ }
      else if (i < n && (j === m || matrix[(i + 1) * width + j] >= matrix[i * width + j + 1])) push('removed', a[prefix + i++])
      else push('added', b[prefix + j++])
    }
  } else {
    for (let i = prefix; i < endA; i++) push('removed', a[i])
    for (let j = prefix; j < endB; j++) push('added', b[j])
  }
  for (let i = endA; i < a.length; i++) push('context', a[i])
  return lines
}

export function fileChangeResult(path: string, projectPath: string, before: string, after: string, created: boolean): FileChangeResult {
  const all = diffLines(before, after)
  const large = all.length > 4000 || all.reduce((total, line) => total + line.text.length, 0) > 160_000
  const relevant = new Set<number>()
  if (large) {
    all.forEach((line, index) => {
      if (line.type !== 'context') for (let i = Math.max(0, index - 3); i <= Math.min(all.length - 1, index + 3); i++) relevant.add(i)
    })
  }
  const preview = large && relevant.size ? all.filter((_, index) => relevant.has(index)) : all
  let chars = 0
  const lines: DiffLine[] = []
  for (const line of preview) {
    chars += line.text.length
    if (lines.length >= 4000 || chars > 160_000) break
    lines.push(line)
  }
  return {
    kind: 'file-change', path, projectPath, operation: created ? 'created' : 'edited',
    added: all.filter((l) => l.type === 'added').length,
    removed: all.filter((l) => l.type === 'removed').length,
    lines, truncated: lines.length < all.length,
  }
}
