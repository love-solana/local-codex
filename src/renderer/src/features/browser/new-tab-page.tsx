import { useState } from 'react'
import { Globe, Search } from 'lucide-react'
import { useWorkspace } from '@/features/workspace/store'
import { useWorkspaceProjectId } from '@/features/workspace/project-context'

const EMPTY_RECENTS: { url: string; title: string }[] = []

export function NewTabPage({ tabId }: { tabId: string }) {
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const projectId = useWorkspaceProjectId()
  const recents = useWorkspace((s) => s.projectId === projectId ? s.recentUrls : s.parked[projectId ?? '__no_project__']?.recentUrls ?? EMPTY_RECENTS)
  const navigate = (url: string) => { setError(''); void window.desktop.browser.navigate(tabId, url).catch((cause) => setError(cause.message)) }
  return <div className="min-h-0 flex-1 overflow-auto"><div className="mx-auto flex max-w-xl flex-col gap-7 px-7 pt-20">
    <form onSubmit={(event) => { event.preventDefault(); if (input.trim()) navigate(input) }} className="flex items-center gap-2 rounded-full border bg-muted/50 px-4 py-2.5"><Search className="size-4 text-muted-foreground" /><input aria-label="Browser search or URL" placeholder="Search or enter URL…" value={input} onChange={(event) => setInput(event.target.value)} className="min-w-0 flex-1 bg-transparent text-sm outline-none" /></form>
    <section><h2 className="mb-3 text-xs text-muted-foreground">Recents</h2>{recents.length ? recents.map((entry) => <button key={entry.url} onClick={() => navigate(entry.url)} title={entry.url} className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm hover:bg-accent"><Globe className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{entry.url.replace(/^https?:\/\//, '')}</span></button>) : <p className="text-xs text-muted-foreground">Pages you visit appear here.</p>}</section>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div></div>
}
