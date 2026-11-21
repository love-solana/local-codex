import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileChangeResult, type GitReviewInfo, type ReviewResponse, type ReviewScope } from '../../../src/shared/tool-results'

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => execFile('git', ['--no-optional-locks', '-C', cwd, ...args], { windowsHide: true, timeout: 15_000, maxBuffer: 4_000_000, encoding: 'utf8' }, (error, stdout, stderr) => error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout)))
}
const optional = async (cwd: string, args: string[]) => git(cwd, args).catch(() => '')

export async function gitReviewInfo(root: string): Promise<GitReviewInfo> {
  if (!(await optional(root, ['rev-parse', '--show-toplevel'])).trim()) return { available: false, commits: [], reason: 'This project is not in a Git repository, or Git is unavailable.' }
  const branch = (await optional(root, ['symbolic-ref', '--short', 'HEAD'])).trim() || 'Detached HEAD'
  const log = await optional(root, ['log', '-20', '--format=%H%x09%s'])
  const upstream = (await optional(root, ['rev-parse', '--verify', '@{upstream}'])).trim() || (await optional(root, ['rev-parse', '--verify', 'refs/remotes/origin/HEAD'])).trim()
  const base = upstream ? (await optional(root, ['merge-base', 'HEAD', upstream])).trim() : undefined
  return { available: true, branch, base, commits: log.trim().split('\n').filter(Boolean).map((line) => ({ id: line.split('\t')[0], title: line.slice(line.indexOf('\t') + 1) })) }
}

export async function readGitReview(root: string, scope: ReviewScope, commit?: string): Promise<ReviewResponse> {
  root = await fs.realpath(root)
  const info = await gitReviewInfo(root)
  if (!info.available) return { entries: [], git: info, warning: info.reason }
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).trim()
  const head = (await optional(root, ['rev-parse', '--verify', 'HEAD'])).trim()
  let beforeRef: string | undefined
  let afterRef: string | undefined
  let working = false
  if (scope === 'committed') {
    // Never pass user-provided revision expressions or flags to git show.
    const chosen = commit || head
    if (!/^[0-9a-f]{40,64}$/i.test(chosen)) return { entries: [], git: info, warning: 'Select an existing commit to review.' }
    afterRef = (await git(root, ['rev-parse', '--verify', `${chosen}^{commit}`])).trim()
    beforeRef = (await optional(root, ['rev-parse', '--verify', `${afterRef}^`])).trim() || undefined
  } else if (scope === 'branch') {
    if (!info.base) return { entries: [], git: info, warning: 'No upstream or remote default branch is configured. Use Committed to review a specific commit.' }
    beforeRef = info.base; afterRef = head
  } else if (scope === 'staged') { beforeRef = head || undefined; afterRef = ':' }
  else if (scope === 'unstaged') { beforeRef = ':'; working = true }
  else { beforeRef = head || undefined; working = true }
  const repoPath = (relative: string) => path.relative(top, path.resolve(root, relative)).split(path.sep).join('/')
  const names = new Set<string>()
  let output: string
  if (scope === 'staged') output = await git(root, ['diff', '--cached', '--name-only', '-z', '--no-renames', '--relative', '--', '.'])
  else if (scope === 'unstaged') output = await git(root, ['diff', '--name-only', '-z', '--no-renames', '--relative', '--', '.'])
  else if (working && head) output = await git(root, ['diff', head, '--name-only', '-z', '--no-renames', '--relative', '--', '.'])
  else if (afterRef && beforeRef) output = await git(root, ['diff', beforeRef, afterRef, '--name-only', '-z', '--no-renames', '--relative', '--', '.'])
  else if (afterRef && afterRef !== ':') output = await git(root, ['ls-tree', '-r', '--name-only', '-z', afterRef, '--', '.'])
  else output = ''
  for (const name of output.split('\0').filter(Boolean)) names.add(name)
  if (working && scope !== 'unstaged') for (const name of (await git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.'])).split('\0').filter(Boolean)) names.add(name)
  const entries: ReviewResponse['entries'] = []
  let skipped = 0
  for (const name of [...names].slice(0, 200)) {
    const full = path.resolve(root, name)
    const rel = path.relative(root, full)
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue
    // Do not follow worktree symlinks while previewing a selected project.
    const safeWorkingFile = async () => {
      const stat = await fs.lstat(full).catch(() => null)
      if (!stat) return undefined
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1_000_000) throw new Error('Unsupported preview')
      return fs.readFile(full, 'utf8')
    }
    const readRef = async (ref: string | undefined) => ref ? git(root, ['show', ref === ':' ? `:${repoPath(name)}` : `${ref}:${repoPath(name)}`]).catch(async (error) => {
      const exists = await optional(root, ['ls-tree', ref === ':' ? 'HEAD' : ref, '--', repoPath(name)])
      if (!exists.trim()) return undefined
      // A missing index entry represents a staged deletion.
      if (ref === ':' && !(await optional(root, ['ls-files', '--stage', '--', name])).trim()) return undefined
      throw error
    }) : undefined
    try {
      const before = await readRef(beforeRef)
      const after = working ? await safeWorkingFile() : await readRef(afterRef)
      if (before?.includes('\0') || after?.includes('\0') || (before?.length ?? 0) > 1_000_000 || (after?.length ?? 0) > 1_000_000) { skipped++; continue }
      const entry = fileChangeResult(name, root, before ?? '', after ?? '', before === undefined)
      if (after === undefined) entry.operation = 'deleted'
      if (!entry.added && !entry.removed && before === after) continue
      entry.id = `git:${scope}:${afterRef || 'worktree'}:${name}`
      entry.source = 'git'
      entries.push(entry)
    } catch { skipped++ }
  }
  return { entries, git: info, ...(skipped || names.size > 200 ? { warning: 'Some binary, oversized or unavailable files were omitted from this preview.' } : {}) }
}
