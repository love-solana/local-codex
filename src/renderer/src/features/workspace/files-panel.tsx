import { SourceCode } from '@/components/code/source-code'
import { FileTypeIcon } from '@/components/code/file-type-icon'
import { useEffect, useState } from 'react'
import { ArrowLeft, Folder, RefreshCw } from 'lucide-react'
import { useWorkspaceProject } from './project-context'
import type { ProjectFile } from '@shared/ipc'
import { showContextMenu, copyText, type MenuAction } from '@/lib/context-menu'
import { fileMenuActions } from './file-context-menu'

export function FilesPanel() {
  const project = useWorkspaceProject()
  const [directory, setDirectory] = useState('')
  const [entries, setEntries] = useState<ProjectFile[]>([])
  const [selected, setSelected] = useState<ProjectFile | null>(null)
  const [content, setContent] = useState('')
  const [contentReady, setContentReady] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const menu = (entry: ProjectFile | null): MenuAction[] => !project ? [] : [
    ...(entry ? [{ id: 'preview-file', label: entry.directory ? 'Open folder' : 'Preview file', run: () => entry.directory ? setDirectory(entry.path) : setSelected(entry) }] : []),
    ...fileMenuActions(project.path, entry?.path ?? directory),
    ...(entry && !entry.directory && selected?.path === entry.path ? [{ id: 'copy-file-content', label: 'Copy file contents', enabled: contentReady && !error, run: () => copyText(content) }] : []),
    { id: 'refresh-files', label: 'Refresh files', separator: true, run: () => setRefresh((value) => value + 1) },
    { id: 'parent-folder', label: 'Go to parent folder', enabled: Boolean(directory), run: () => setDirectory(directory.split('/').slice(0, -1).join('/')) },
  ]
  useEffect(() => { setDirectory(''); setSelected(null); setContent(''); setEntries([]) }, [project?.path])
  useEffect(() => {
    let cancelled = false
    setError('')
    if (project) void window.desktop.files.list(project.path, directory).then((items) => { if (!cancelled) setEntries(items) }).catch((cause) => { if (!cancelled) setError(cause.message) })
    return () => { cancelled = true }
  }, [project, directory, refresh])
  useEffect(() => {
    let cancelled = false
    setContent(''); setError(''); setContentReady(false)
    if (project && selected) void window.desktop.files.read(project.path, selected.path).then((text) => { if (!cancelled) { setContent(text); setContentReady(true) } }).catch((cause) => { if (!cancelled) setError(cause.message) })
    return () => { cancelled = true }
  }, [project, selected, refresh])
  if (!project) return <div className="grid flex-1 place-items-center p-6 text-sm text-muted-foreground">Select a project in chat to browse its files.</div>
  return <div onContextMenu={(event) => showContextMenu(event, menu(selected))} className="flex min-h-0 flex-1 flex-col"><header className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs"><Folder className="size-4" /><span className="min-w-0 flex-1 truncate" title={project.path}>{project.name} / {directory}</span><button aria-label="Refresh files" className="rounded p-1.5 hover:bg-accent" onClick={() => setRefresh((value) => value + 1)}><RefreshCw className="size-3.5" /></button></header>
    {error && <p role="alert" className="px-3 py-2 text-xs text-destructive">{error}</p>}
    <div className="flex min-h-0 flex-1"><aside className="w-[35%] min-w-36 max-w-72 overflow-auto border-r p-1">{directory && <button onClick={() => setDirectory(directory.split('/').slice(0, -1).join('/'))} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-accent"><ArrowLeft className="size-3.5" />Parent folder</button>}{entries.map((entry) => <button onContextMenu={(event) => showContextMenu(event, menu(entry))} key={entry.path} title={entry.path} onClick={() => entry.directory ? setDirectory(entry.path) : setSelected(entry)} aria-pressed={selected?.path === entry.path} className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-accent ${selected?.path === entry.path ? "bg-accent" : ""}`}>{entry.directory ? <Folder className="size-3.5 shrink-0 text-muted-foreground" /> : <FileTypeIcon name={entry.name} />}<span className="truncate">{entry.name}</span></button>)}</aside><div className="min-w-0 flex-1 overflow-auto">{selected ? <><div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-panel px-3 py-2 text-xs"><FileTypeIcon name={selected.name} /><span className="truncate">{selected.path}</span><span className="ml-auto shrink-0 text-muted-foreground">Read only</span></div><SourceCode code={content} language={selected.path} lineNumbers className="min-h-full py-3 pr-4" /></> : <p className="p-6 text-xs text-muted-foreground">Choose a file to preview.</p>}</div></div>
  </div>
}
