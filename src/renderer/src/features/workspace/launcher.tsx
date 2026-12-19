import { useState } from 'react'
import { Folder, GitCompare, Globe, Inbox, Search, SquareTerminal } from 'lucide-react'
import { useWorkspace, type ToolKind } from './store'

export function WorkspaceLauncher({ tabId }: { tabId?: string }) {
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const openBrowser = useWorkspace((s) => s.openBrowser)
  const openTool = useWorkspace((s) => s.openTool)
  const [busy, setBusy] = useState(false)
  const browse = async () => {
    setBusy(true); setError('')
    try { await openBrowser(input.trim() || undefined, tabId) } catch (cause) { setError((cause as Error).message) } finally { setBusy(false) }
  }
  return <div className="@container min-h-0 flex-1 overflow-auto" data-slot="workspace-launcher"><div className="mx-auto flex w-full max-w-2xl flex-col gap-7 px-7 pt-[min(20vh,160px)] pb-8">
    <form onSubmit={(event) => { event.preventDefault(); void browse() }} className="flex items-center gap-3 rounded-full border bg-muted px-4 py-3"><Search className="size-4 text-muted-foreground" /><input aria-label="Search or enter URL" placeholder="Search or enter a URL" className="min-w-0 flex-1 bg-transparent text-sm outline-none" value={input} onChange={(event) => setInput(event.target.value)} disabled={busy} /></form>
    <div><h2 className="mb-3 text-xs text-muted-foreground">Open</h2><div className="grid grid-cols-2 gap-2 @min-[450px]:grid-cols-3 @min-[620px]:grid-cols-5">
      {[{ kind: 'browser', label: 'Browser', icon: Globe }, { kind: 'files', label: 'Files', icon: Folder }, { kind: 'changes', label: 'Changes', icon: GitCompare }, { kind: 'terminal', label: 'Terminal', icon: SquareTerminal }, { kind: 'cartable', label: 'Cartable', icon: Inbox }].map(({ kind, label, icon: Icon }) => <button key={kind} disabled={busy} onClick={() => kind === 'browser' ? void browse() : openTool(kind as ToolKind, tabId)} className="flex h-24 flex-col items-start justify-center gap-3 rounded-xl border border-transparent bg-muted px-5 text-sm transition-colors hover:border-border hover:bg-accent disabled:opacity-50"><Icon className="size-4 text-muted-foreground" />{label}</button>)}
    </div></div>
    {error && <p role="alert" className="text-sm text-destructive">Could not open browser: {error}</p>}
  </div></div>
}
