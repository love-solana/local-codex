import { FileTypeIcon } from '@/components/code/file-type-icon'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, GitCompare, Loader2, Files, RefreshCw, Search } from 'lucide-react'
import type { FileChangeResult, GitReviewInfo, ProjectChangesResponse, ReviewResponse } from '@shared/tool-results'
import { aggregateChanges, lastTurnChanges } from '@shared/review'
import { cn } from '@/lib/utils'
import { agentApi } from '@/lib/services'
import { useChanges } from './changes-store'
import { DiffView } from './diff-view'
import { ChangeTree } from './change-tree'
import { showContextMenu } from '@/lib/context-menu'
import { changeMenuActions } from './file-context-menu'

export function ChangeCounts({ added, removed }: { added: number; removed: number }) {
  return <span className="inline-flex shrink-0 gap-1.5 font-mono text-xs tabular-nums"><span className="text-[#1a7f37] dark:text-[#3fb950]">+{added}</span><span className="text-[#cf222e] dark:text-[#f85149]">−{removed}</span></span>
}

const SCOPES = [
  ['last-turn', 'Last Turn'], ['history', 'All tracked changes'], ['uncommitted', 'Uncommitted'], ['unstaged', 'Unstaged'], ['staged', 'Staged'], ['committed', 'Committed'], ['branch', 'Branch'],
] as const

export function ChangesPanel({ active = true }: { active?: boolean }) {
  const state = useChanges()
  const [query, setQuery] = useState('')
  const [treeVisible, setTreeVisible] = useState(true)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [refresh, setRefresh] = useState(0)
  const [commit, setCommit] = useState('')
  const [git, setGit] = useState<GitReviewInfo>({ available: false, commits: [] })
  const [remote, setRemote] = useState<ReviewResponse | null>(null)
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const refs = useRef(new Map<string, HTMLElement>())
  const gitScope = !['last-turn', 'history', 'snapshot'].includes(state.scope)

  useEffect(() => {
    setCommit(''); setGit({ available: false, commits: [] }); setRemote(null)
  }, [state.projectId])

  useEffect(() => {
    if (!active || !state.projectId) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      setBusy(true)
      try {
        const result = await agentApi<ReviewResponse>(`/api/projects/${encodeURIComponent(state.projectId!)}/review?scope=${state.scope === 'snapshot' ? 'last-turn' : state.scope}${commit ? `&commit=${encodeURIComponent(commit)}` : ''}`)
        if (!cancelled) { setGit(result.git); setRemote(result); setRemoteError(null) }
      } catch (error) { if (!cancelled) setRemoteError((error as Error).message) }
      finally { if (!cancelled) { setBusy(false); if (gitScope) timer = setTimeout(load, 5000) } }
    }
    void load()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [state.projectId, state.scope, commit, refresh, gitScope, active])

  const tracked = useMemo(() => state.entries.filter((entry) => entry.projectPath === state.projectPath), [state.entries, state.projectPath])
  const entries = useMemo(() => {
    if (gitScope) return remote?.entries ?? []
    if (state.scope === 'snapshot') return tracked.filter((entry) => entry.id === state.selectedId)
    return state.scope === 'last-turn' ? lastTurnChanges(tracked) : aggregateChanges(tracked)
  }, [gitScope, remote, state.scope, tracked, state.selectedId])
  const filtered = entries.filter((entry) => entry.path.toLowerCase().includes(query.toLowerCase()))
  const totals = entries.reduce((total, entry) => ({ added: total.added + entry.added, removed: total.removed + entry.removed }), { added: 0, removed: 0 })
  const allCollapsed = entries.length > 0 && entries.every((entry) => closed.has(entry.id ?? entry.path))
  const error = state.error || remoteError
  const warning = gitScope ? remote?.warning : state.warning
  const selectFile = (change: FileChangeResult) => {
    if (change.id) { state.select(change.id); setClosed((prev) => { const next = new Set(prev); next.delete(change.id!); return next }); refs.current.get(change.id)?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }
  }
  const refreshAll = async () => {
    setRefresh((value) => value + 1)
    if (!state.projectId) return
    try { const response = await agentApi<ProjectChangesResponse>(`/api/projects/${state.projectId}/changes`); state.receive(state.projectId, response) }
    catch (error) { state.fail(state.projectId, (error as Error).message) }
  }
  return <div onContextMenu={(event) => showContextMenu(event, [
    { id: 'refresh-changes', label: 'Refresh changes', run: refreshAll },
    { id: 'expand-diffs', label: 'Expand all diffs', enabled: entries.length > 0, run: () => setClosed(new Set()) },
    { id: 'collapse-diffs', label: 'Collapse all diffs', enabled: entries.length > 0, run: () => setClosed(new Set(entries.map((entry) => entry.id ?? entry.path))) },
    { id: 'toggle-change-tree', label: treeVisible ? 'Hide changed files' : 'Show changed files', run: () => setTreeVisible(!treeVisible) },
  ])} className="flex min-h-0 flex-1 flex-col">
    <header data-slot="changes-toolbar" className="flex min-h-12 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
      <select aria-label="Review scope" value={state.scope} onChange={(event) => { state.setScope(event.target.value as typeof state.scope); setRemote(null); setClosed(new Set()) }} className="max-w-40 rounded-full border bg-muted px-2 py-1.5 outline-none">
        {state.scope === 'snapshot' && <option value="snapshot">Selected edit</option>}
        {SCOPES.map(([value, label]) => <option key={value} value={value} disabled={!['last-turn', 'history'].includes(value) && !git.available}>{label}{!['last-turn', 'history'].includes(value) && !git.available ? ' · requires Git' : ''}</option>)}
      </select>
      <ChangeCounts {...totals} />
      {state.scope === 'committed' && <select aria-label="Commit" value={commit || git.commits[0]?.id || ''} onChange={(event) => setCommit(event.target.value)} className="max-w-44 rounded border bg-panel px-2 py-1">{git.commits.map((entry) => <option key={entry.id} value={entry.id}>{entry.id.slice(0, 7)} {entry.title}</option>)}</select>}
      <div className="ml-auto flex items-center gap-0.5 rounded-full bg-muted/50 px-1">
        <button title="Refresh changes" aria-label="Refresh changes" className="rounded p-1.5 hover:bg-accent" onClick={() => void refreshAll()}><RefreshCw className={cn('size-3.5', busy && 'animate-spin')} /></button>
        <button title={allCollapsed ? 'Expand all diffs' : 'Collapse all diffs'} aria-label={allCollapsed ? 'Expand all diffs' : 'Collapse all diffs'} disabled={!entries.length} className="rounded p-1.5 hover:bg-accent disabled:opacity-40" onClick={() => setClosed(allCollapsed ? new Set() : new Set(entries.map((entry) => entry.id ?? entry.path)))}>{allCollapsed ? <ChevronsUpDown className="size-3.5" /> : <ChevronsDownUp className="size-3.5" />}</button>
        <button title={treeVisible ? 'Hide changed files' : 'Show changed files'} aria-label={treeVisible ? 'Hide changed files' : 'Show changed files'} aria-pressed={treeVisible} className={cn("rounded p-1.5 hover:bg-accent", treeVisible && "text-sky-500 bg-accent")} onClick={() => setTreeVisible(!treeVisible)}><Files className="size-3.5" /></button>
      </div>
    </header>
    {(error || warning) && <div role="status" className="flex items-center gap-2 border-b px-3 py-2 text-xs text-amber-600 dark:text-amber-400"><span className="min-w-0 flex-1 break-words">{error || warning}</span><button className="underline" onClick={() => void refreshAll()}>Retry</button></div>}
    <div className="flex min-h-0 flex-1">
      <div className="min-w-0 flex-1 overflow-auto">
        {!filtered.length && <div className="flex h-full min-h-40 flex-col items-center justify-center gap-3 px-5 text-center text-muted-foreground">{state.loading || busy ? <Loader2 className="size-6 animate-spin" /> : <GitCompare className="size-6" />}<p className="text-sm">{state.loading || busy ? 'Loading project changes…' : error ? 'Could not load project changes' : query ? 'No matching files' : state.scope === 'last-turn' ? 'No changes in the last turn' : `No ${SCOPES.find(([value]) => value === state.scope)?.[1].toLowerCase() ?? 'file'} changes`}</p><p className="max-w-xs text-xs">{gitScope ? 'Choose another scope or refresh after making changes.' : 'File edits appear automatically. Git is optional for tracked changes.'}</p></div>}
        {filtered.map((entry) => {
          const key = entry.id ?? entry.path
          const isClosed = closed.has(key)
          return <section onContextMenu={(event) => showContextMenu(event, [...changeMenuActions(entry), { id: "toggle-diff", label: isClosed ? "Expand diff" : "Collapse diff", run: () => setClosed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next }) }])} key={key} ref={(element) => { if (element) refs.current.set(key, element); else refs.current.delete(key) }} className="scroll-mt-0 border-b">
            <button onClick={() => setClosed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next })} aria-expanded={!isClosed} aria-label={`Toggle diff for ${entry.path}`} className="sticky top-0 z-10 flex w-full items-center gap-2 border-b bg-panel px-3 py-2 text-start text-xs">{isClosed ? <ChevronRight className="size-3 shrink-0" /> : <ChevronDown className="size-3 shrink-0" />}<FileTypeIcon name={entry.path} /><span className="min-w-0 flex-1 truncate font-medium" title={`${entry.projectPath}/${entry.path}`}>{entry.path}</span><ChangeCounts added={entry.added} removed={entry.removed} /></button>
            {!isClosed && <DiffView change={entry} view="diff" />}
          </section>
        })}
      </div>
      {treeVisible && <aside className="flex w-[42%] min-w-40 max-w-80 shrink-0 flex-col border-s"><label className="m-2 flex items-center gap-1.5 rounded-full border px-2 py-1.5 text-xs text-muted-foreground"><Search className="size-3 shrink-0" /><input aria-label="Filter changed files" placeholder="Filter files…" value={query} onChange={(event) => setQuery(event.target.value)} className="w-full min-w-0 bg-transparent outline-none" /></label><p className="px-3 py-2 text-xs font-medium">Changed files</p><div className="min-h-0 overflow-y-auto px-1"><ChangeTree entries={filtered} selected={state.selectedId} onSelect={selectFile} /></div></aside>}
    </div>
    <footer className="truncate border-t px-3 py-1.5 text-[10px] text-muted-foreground" title={state.projectPath ?? undefined}>{git.available ? `${git.branch} · ` : ''}{gitScope ? 'Git comparison · read only' : 'Platform snapshots · Git optional'} · UTF-8 previews up to 1 MB</footer>
  </div>
}
