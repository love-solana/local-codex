import { useState } from 'react'
import { FileCode2, GitCompare, Loader2, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useChanges } from './changes-store'

export function ChangeCounts({ added, removed }: { added: number; removed: number }) {
  return <span className="inline-flex shrink-0 gap-1.5 font-mono text-xs tabular-nums"><span className="text-emerald-400">+{added}</span><span className="text-rose-400">−{removed}</span></span>
}

export function ChangesPanel() {
  const allEntries = useChanges((s) => s.entries)
  const projectPath = useChanges((s) => s.projectPath)
  const loading = useChanges((s) => s.loading)
  const error = useChanges((s) => s.error)
  const warning = useChanges((s) => s.warning)
  const projectId = useChanges((s) => s.projectId)
  const entries = allEntries.filter((entry) => entry.projectPath === projectPath)
  const selectedId = useChanges((s) => s.selectedId)
  const select = useChanges((s) => s.select)
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'diff' | 'file'>('diff')
  const selected = entries.find((e) => e.id === selectedId) ?? entries.at(-1)
  if (!selected) return <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">{loading ? <Loader2 className="size-6 animate-spin" /> : <GitCompare className="size-6" />}<p className="text-sm">{loading ? 'Loading project changes…' : error ? 'Could not load project changes' : projectId ? 'No changes since tracking started' : 'Select a project to track changes'}</p><p role={error ? 'alert' : undefined} className="max-w-sm text-xs">{error || (projectId ? 'File edits and changes made by commands appear here automatically. Git is optional.' : 'Or open an edited filename in the chat.')}</p>{warning && <p className="text-xs text-amber-500">{warning}</p>}</div>
  const visibleLines = view === 'file' ? selected.lines.filter((l) => l.type !== 'removed') : selected.lines
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-12 items-center gap-3 border-b px-4 text-xs">
        <FileCode2 className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1"><div className="truncate font-medium" title={`${selected.projectPath}/${selected.path}`}>{selected.path}</div><div className="truncate text-[10px] text-muted-foreground" title={selected.projectPath}>{selected.projectPath}</div></div>
        <ChangeCounts added={selected.added} removed={selected.removed} />
        <div className="flex rounded-md border p-0.5" aria-label="File view">
          {(['diff', 'file'] as const).map((mode) => <button key={mode} aria-pressed={view === mode} onClick={() => setView(mode)} className={cn('rounded px-2 py-1', view === mode ? 'bg-accent text-foreground' : 'text-muted-foreground')}>{mode === 'diff' ? 'Changes' : 'File'}</button>)}
        </div>
      </header>
      {(error || warning) && <p role="status" className="border-b px-4 py-2 text-xs text-amber-500">{error || warning}</p>}
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto" key={`${selected.id}-${view}`}>
          <div className="min-w-full w-max py-3 font-mono text-xs leading-6" role="region" aria-label={`${selected.path} ${view}`}>
            {visibleLines.map((line, index) => <div key={index} className={cn('flex min-w-full', view === 'diff' && (line.type === 'added' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-200' : line.type === 'removed' ? 'bg-rose-500/10 text-rose-700 dark:text-rose-200' : 'text-foreground/80'))}>
              {view === 'diff' && <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground/60">{line.oldLine}</span>}
              <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground/60">{line.newLine}</span>
              <span className="w-5 shrink-0 select-none text-center">{view === 'diff' ? line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' ' : ''}</span>
              <pre className="pr-6 whitespace-pre">{line.text || ' '}</pre>
              {line.noNewline && <span className="pr-3 text-[10px] text-muted-foreground">No final newline</span>}
            </div>)}
          </div>
          {selected.truncated && <p className="sticky bottom-0 border-t bg-panel p-3 text-xs text-muted-foreground">Preview truncated for this large file.</p>}
        </div>
        <aside className="flex w-48 shrink-0 flex-col border-s max-[850px]:w-36">
          <label className="m-2 flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-xs text-muted-foreground"><Search className="size-3 shrink-0" /><input aria-label="Filter changed files" placeholder="Filter files…" value={query} onChange={(e) => setQuery(e.target.value)} className="w-full min-w-0 bg-transparent outline-none" /></label>
          <p className="px-3 py-2 text-xs font-medium text-muted-foreground">File changes</p>
          <div className="min-h-0 overflow-y-auto px-1">
            {entries.filter((e) => `${e.projectPath}/${e.path}`.toLowerCase().includes(query.toLowerCase())).map((entry) => <button key={entry.id} onClick={() => select(entry.id)} title={`${entry.projectPath}/${entry.path}`} className={cn('mb-1 flex w-full flex-col gap-1 rounded-md px-2 py-2 text-start text-xs hover:bg-accent/50', entry.id === selected.id && 'bg-accent')}><span className="w-full truncate">{entry.path}</span><ChangeCounts added={entry.added} removed={entry.removed} /></button>)}
          </div>
        </aside>
      </div>
      <footer className="border-t px-4 py-2 text-[11px] text-muted-foreground">Saved file snapshot · {selected.operation === 'created' ? 'New file' : selected.operation === 'deleted' ? 'Deleted file' : 'Edited file'}{selected.createdAt && ` · ${new Date(selected.createdAt).toLocaleString()}`}<p className="mt-0.5 text-[10px]">Tracks UTF-8 text up to 1 MB per file. Generated folders, binary files and .env secrets are excluded. Git is optional.</p></footer>
    </div>
  )
}
