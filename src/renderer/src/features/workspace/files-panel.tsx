import { useEffect, useState } from 'react'
import { ArrowLeft, FileCode2, Folder, RefreshCw } from 'lucide-react'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import type { ProjectFile } from '@shared/ipc'

export function FilesPanel() {
  const projectId = useChatPrefs((s) => s.projectId)
  const project = useChatData((s) => s.projects.find((item) => item.id === projectId))
  const [directory, setDirectory] = useState('')
  const [entries, setEntries] = useState<ProjectFile[]>([])
  const [selected, setSelected] = useState<ProjectFile | null>(null)
  const [content, setContent] = useState('')
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => { setDirectory(''); setSelected(null); setContent(''); setEntries([]) }, [project?.path])
  useEffect(() => {
    let cancelled = false
    setError('')
    if (project) void window.desktop.files.list(project.path, directory).then((items) => { if (!cancelled) setEntries(items) }).catch((cause) => { if (!cancelled) setError(cause.message) })
    return () => { cancelled = true }
  }, [project, directory, refresh])
  useEffect(() => {
    let cancelled = false
    setContent(''); setError('')
    if (project && selected) void window.desktop.files.read(project.path, selected.path).then((text) => { if (!cancelled) setContent(text) }).catch((cause) => { if (!cancelled) setError(cause.message) })
    return () => { cancelled = true }
  }, [project, selected, refresh])
  if (!project) return <div className="grid flex-1 place-items-center p-6 text-sm text-muted-foreground">Select a project in chat to browse its files.</div>
  return <div className="flex min-h-0 flex-1 flex-col"><header className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs"><Folder className="size-4" /><span className="min-w-0 flex-1 truncate" title={project.path}>{project.name} / {directory}</span><button aria-label="Refresh files" className="rounded p-1.5 hover:bg-accent" onClick={() => setRefresh((value) => value + 1)}><RefreshCw className="size-3.5" /></button></header>
    {error && <p role="alert" className="px-3 py-2 text-xs text-destructive">{error}</p>}
    <div className="flex min-h-0 flex-1"><aside className="w-[35%] min-w-36 max-w-72 overflow-auto border-r p-1">{directory && <button onClick={() => setDirectory(directory.split('/').slice(0, -1).join('/'))} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-accent"><ArrowLeft className="size-3.5" />Parent folder</button>}{entries.map((entry) => <button key={entry.path} title={entry.path} onClick={() => entry.directory ? setDirectory(entry.path) : setSelected(entry)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent">{entry.directory ? <Folder className="size-3.5 shrink-0 text-muted-foreground" /> : <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" />}<span className="truncate">{entry.name}</span></button>)}</aside><div className="min-w-0 flex-1 overflow-auto">{selected ? <><div className="sticky top-0 border-b bg-panel px-3 py-2 text-xs">{selected.path} · Read only</div><pre className="p-3 font-mono text-xs leading-5">{content}</pre></> : <p className="p-6 text-xs text-muted-foreground">Choose a file to preview.</p>}</div></div>
  </div>
}
