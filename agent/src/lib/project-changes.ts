import { createHash, randomUUID } from 'node:crypto'
import { promises as fs, type Dirent } from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { fileChangeResult, type FileChangeResult, type ProjectChangesResponse } from '../../../src/shared/tool-results'
import { env } from '../env'
import type { ToolContext } from './tool-defs'

const IGNORED = new Set(['.git', 'node_modules', 'dist', 'out', 'build', 'target', '.next', '.output', '.nitro', '.venv', 'venv', '__pycache__', '.workflow-data', '.idea', '.vs'])
const BINARY = /\.(?:png|jpe?g|gif|webp|ico|mp[34]|mov|avi|pdf|zip|gz|7z|exe|dll|so|woff2?|ttf|sqlite(?:-wal|-shm)?|db|pyc)$/i
const FILE_LIMIT = 1_000_000
const SNAPSHOT_LIMIT = 32_000_000
const HISTORY_LIMIT = 12_000_000
interface SnapshotFile { text: string; mtime: number; size: number }
interface Journal {
  version: 1
  projectPath: string
  files: Record<string, SnapshotFile>
  entries: FileChangeResult[]
  cursor: number
}

/** Platform-owned snapshots: no git init, commits, or files inside the project. */
export class ProjectChangeTracker {
  private queues = new Map<string, Promise<unknown>>()
  constructor(private directory: string) {}

  async scan(ctx: ToolContext, after = 0, source = 'filesystem'): Promise<ProjectChangesResponse> {
    if (!ctx.projectPath) throw new Error('Select a project to track file changes.')
    const root = await fs.realpath(ctx.projectPath)
    const key = createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')
    const previous = this.queues.get(key) ?? Promise.resolve()
    const pending = previous.catch(() => {}).then(async () => {
      await fs.mkdir(this.directory, { recursive: true })
      const lockPath = path.join(this.directory, `${key}.lock`)
      for (let attempt = 0; ; attempt++) {
        try {
          const lock = await fs.open(lockPath, 'wx')
          const heartbeat = setInterval(() => { const now = new Date(); void lock.utimes(now, now).catch(() => {}) }, 5000)
          heartbeat.unref()
          try { return await this.scanLocked(root, key, ctx, after, source) }
          finally { clearInterval(heartbeat); await lock.close(); await fs.unlink(lockPath).catch(() => {}) }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          const stat = await fs.stat(lockPath).catch(() => null)
          if (stat && Date.now() - stat.mtimeMs > 60_000) await fs.unlink(lockPath).catch(() => {})
          if (attempt >= 200) throw new Error('Project change history is busy; retry shortly.')
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
      }
    })
    this.queues.set(key, pending)
    try { return await pending } finally { if (this.queues.get(key) === pending) this.queues.delete(key) }
  }

  private async scanLocked(root: string, key: string, ctx: ToolContext, after: number, source: string): Promise<ProjectChangesResponse> {
    await fs.mkdir(this.directory, { recursive: true })
    const journalPath = path.join(this.directory, `${key}.json`)
    let journal: Journal | undefined
    try {
      journal = JSON.parse(await fs.readFile(journalPath, 'utf8'))
      const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value
      if (journal?.version !== 1 || normalize(journal.projectPath) !== normalize(root) || !journal.files || !Array.isArray(journal.entries)) throw new Error('Invalid change history')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Cannot read saved change history: ${(error as Error).message}`)
    }
    const previousFiles = journal?.files ?? {}
    const files: Record<string, SnapshotFile> = Object.create(null)
    let bytes = 0
    let visited = 0
    let warning: string | undefined
    let complete = true
    const preserve = (rel: string) => { if (previousFiles[rel]) files[rel] = previousFiles[rel] }
    const walk = async (directory: string): Promise<void> => {
      let entries: Dirent[]
      try { entries = await fs.readdir(directory, { withFileTypes: true }) }
      catch (error) { if (directory === root) throw error; complete = false; warning = `Some folders could not be compared: ${(error as Error).message}`; return }
      for (const entry of entries) {
        if (++visited > 20_000) { complete = false; warning = 'Tracking scan limit reached; some files were not compared.'; return }
        const full = path.join(directory, entry.name)
        const rel = path.relative(root, full).split(path.sep).join('/')
        if (entry.isSymbolicLink() || IGNORED.has(entry.name)) continue
        if (entry.isDirectory()) { await walk(full); continue }
        if (!entry.isFile() || BINARY.test(entry.name) || (entry.name.startsWith('.env') && !/\.(?:example|sample|template)$/.test(entry.name))) continue
        try {
          const stat = await fs.stat(full)
          if (stat.size > FILE_LIMIT) { preserve(rel); continue }
          bytes += stat.size
          if (bytes > SNAPSHOT_LIMIT) { preserve(rel); warning = 'Tracking storage limit reached; some files were not compared.'; continue }
          const prev = previousFiles[rel]
          if (prev && prev.mtime === stat.mtimeMs && prev.size === stat.size) { files[rel] = prev; continue }
          const buffer = await fs.readFile(full)
          if (buffer.includes(0)) { preserve(rel); continue }
          const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
          files[rel] = { text, mtime: stat.mtimeMs, size: stat.size }
        } catch (error) {
          preserve(rel)
          // A file can disappear between enumeration and read; retry next scan.
          warning = `Some files could not be compared: ${(error as Error).message}`
        }
      }
    }
    await walk(root)
    if (!complete) for (const rel of Object.keys(previousFiles)) if (!files[rel]) preserve(rel)
    const firstScan = !journal
    journal ??= { version: 1, projectPath: root, files: {}, entries: [], cursor: 0 }
    let changed = firstScan
    if (!firstScan) {
      for (const rel of new Set([...Object.keys(previousFiles), ...Object.keys(files)])) {
        const before = previousFiles[rel]
        const next = files[rel]
        if (before?.text === next?.text) continue
        const change = fileChangeResult(rel, root, before?.text ?? '', next?.text ?? '', !before)
        if (!next) change.operation = 'deleted'
        Object.assign(change, { id: randomUUID(), sequence: ++journal.cursor, createdAt: new Date().toISOString(), source, threadId: ctx.threadId ?? null, turnId: ctx.turnId ?? null })
        journal.entries.push(change)
        changed = true
      }
    }
    if (Object.keys(files).length !== Object.keys(previousFiles).length || Object.entries(files).some(([rel, file]) => file.mtime !== previousFiles[rel]?.mtime || file.size !== previousFiles[rel]?.size)) changed = true
    journal.files = files
    if (changed) {
      let historyBytes = 0
      journal.entries = journal.entries.reverse().filter((entry, i) => { historyBytes += JSON.stringify(entry).length; return i < 200 && historyBytes <= HISTORY_LIMIT }).reverse()
      const temporary = `${journalPath}.${randomUUID()}.tmp`
      try {
        await fs.writeFile(temporary, JSON.stringify(journal), 'utf8')
        await fs.rename(temporary, journalPath)
      } finally { await fs.unlink(temporary).catch(() => {}) }
    }
    return { projectPath: root, entries: journal.entries.filter((entry) => (entry.sequence ?? 0) > after), cursor: journal.cursor, ...(warning ? { warning } : {}) }
  }
}

export const projectChanges = new ProjectChangeTracker(path.join(env.dataDir || path.join(homedir(), '.electron-browser-builtin'), 'project-changes'))
