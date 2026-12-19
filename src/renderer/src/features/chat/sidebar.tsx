import { useMemo, useState } from 'react'
import { showContextMenu, copyText } from '@/lib/context-menu'
import { useAui, useAuiState } from '@assistant-ui/react'
import type { AssistantState } from '@assistant-ui/react'
import {
  Archive,
  ArchiveRestore,
  Bot,
  ChevronRight,
  Clock,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  NotebookPen,
  Pencil,
  Search,
  SquarePen,
  Trash2,
  X
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Hint } from '@/components/ui/tooltip'
import { useOverlay } from '@/features/workspace/use-overlay'
import type { Project } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useChatData, useChatPrefs } from './chat-store'
import { useAddProject, useStartProjectChat } from './composer-controls'
import { ProjectInstructionsDialog } from './project-instructions-dialog'

type Item = AssistantState['threads']['threadItems'][number]

function relativeTime(date?: Date): string {
  if (!date) return ''
  const s = Math.max(0, (Date.now() - date.getTime()) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`
  return `${Math.floor(s / (86400 * 7))}w`
}

function ThreadRow({ item, showProject }: { item: Item; showProject: boolean }) {
  const aui = useAui()
  const mainId = useAuiState((s) => s.threads.mainThreadId)
  const projects = useChatData((s) => s.projects)
  const activity = useChatData((s) => s.threadActivity)
  const setProjectId = useChatPrefs((s) => s.setProjectId)
  const setMode = useChatPrefs((s) => s.setMode)
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(item.title ?? '')
  useOverlay(menuOpen)

  const projectId = (item.custom?.projectId as string | null | undefined) ?? null
  const mode = item.custom?.mode as 'chat' | 'agent' | undefined
  const project = projects.find((p) => p.id === projectId)
  const active = mainId === item.id

  const open = (): void => {
    // Selecting the already active chat should preserve its project and draft.
    if (active) return
    setProjectId(projectId)
    if (mode) setMode(mode)
    aui.threads().switchToThread(item.id)
  }

  const commitRename = (): void => {
    setRenaming(false)
    const title = draft.trim()
    if (title && title !== item.title) aui.threads().item({ id: item.id }).rename(title)
  }

  return (
    <div
      data-thread-id={item.remoteId ?? item.id}
      onContextMenu={(event) => showContextMenu(event, renaming ? [] : [
        { id: 'open-chat', label: 'Open chat', run: open },
        { id: 'copy-chat-title', label: 'Copy chat title', run: () => copyText(item.title || 'New chat') },
        { id: 'rename-chat', label: 'Rename chat', separator: true, run: () => { setDraft(item.title ?? ''); setRenaming(true) } },
        { id: 'archive-chat', label: 'Archive chat', run: () => aui.threads().item({ id: item.id }).archive() },
        { id: 'delete-chat', label: 'Delete chat', separator: true, run: () => aui.threads().item({ id: item.id }).delete() },
      ])}
      className={cn(
        'group flex h-7 items-center gap-1.5 rounded-md pr-1 pl-2 text-[13px] transition-colors',
        active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
      )}
    >
      {renaming ? (
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename()
            if (e.key === 'Escape') setRenaming(false)
          }}
          className="h-6 min-w-0 flex-1 rounded bg-background px-1.5 text-[13px] outline-none ring-1 ring-ring"
        />
      ) : (
        <button
          type="button"
          data-thread-link
          onClick={open}
          title={showProject && project ? `${item.title || 'New chat'} — ${project.name}` : (item.title ?? undefined)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {item.isRunning ? <Loader2 className="size-3 shrink-0 animate-spin" /> : mode === 'agent' ? <Bot className="size-3 shrink-0 opacity-60" /> : null}
          <span className="truncate">{item.title || 'New chat'}</span>
        </button>
      )}
      <span className="shrink-0 text-[11px] text-muted-foreground/70 group-hover:hidden">{relativeTime(new Date(Math.max(item.lastMessageAt?.getTime() ?? 0, activity[item.remoteId ?? item.id] ?? 0)))}</span>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" className="hidden shrink-0 group-hover:flex data-[popup-open]:flex" aria-label="Chat actions" />}>
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-40">
          <DropdownMenuItem
            onClick={() => {
              setDraft(item.title ?? '')
              setRenaming(true)
            }}
          >
            <Pencil /> Rename
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => aui.threads().item({ id: item.id }).archive()}>
            <Archive /> Archive
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onClick={() => aui.threads().item({ id: item.id }).delete()}>
            <Trash2 /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

function ProjectRow({ project, threads }: { project: Project; threads: Item[] }) {
  const { id, name, path } = project
  const [expanded, setExpanded] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const projectId = useChatPrefs((s) => s.projectId)
  const removeProject = useChatData((s) => s.removeProject)
  const start = useStartProjectChat()
  useOverlay(menuOpen)

  return (
    <div>
      <div
        onContextMenu={(event) => showContextMenu(event, [
          { id: 'new-project-chat', label: 'New chat in project', run: () => start(id) },
          { id: 'project-instructions', label: 'Project instructions…', run: () => setSettingsOpen(true) },
          { id: 'copy-project-path', label: 'Copy project path', separator: true, run: () => copyText(path) },
          { id: 'open-project-folder', label: 'Open project folder', run: async () => { const error = await window.desktop.openPath(path); if (error) throw new Error(error) } },
          { id: 'toggle-project-chats', label: expanded ? 'Collapse project chats' : 'Expand project chats', run: () => setExpanded(!expanded) },
          { id: 'remove-project', label: 'Remove project from list', separator: true, run: () => removeProject(id) },
        ])}
        className={cn(
          'group flex h-7 items-center gap-1 rounded-md pr-1 pl-1 text-[13px] transition-colors hover:bg-accent/50',
          projectId === id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
        )}
      >
        <button type="button" onClick={() => setExpanded((v) => !v)} className="grid size-5 shrink-0 place-items-center rounded hover:bg-accent" aria-label={expanded ? 'Collapse' : 'Expand'}>
          <ChevronRight className={cn('size-3.5 transition-transform', expanded && 'rotate-90')} />
        </button>
        <Hint label={path} side="right">
          <button type="button" onClick={() => start(id)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
            {projectId === id ? <FolderOpen className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0" />}
            <span className="truncate">{name}</span>
          </button>
        </Hint>
        <Hint label="New chat in project" side="right">
          <Button variant="ghost" size="icon-xs" className="hidden group-hover:flex" onClick={() => start(id)} aria-label="New chat in project">
            <SquarePen />
          </Button>
        </Hint>
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" className="hidden group-hover:flex data-[popup-open]:flex" aria-label="Project actions" />}>
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-44">
            <DropdownMenuItem onClick={() => setSettingsOpen(true)}>
              <NotebookPen /> Instructions…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void window.desktop.openPath(path)}>
              <FolderOpen /> Open in file explorer
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onClick={() => void removeProject(id)}>
              <X /> Remove from list
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {expanded && (
        <div className="ml-3 border-l pl-1.5">
          {threads.length ? threads.map((t) => <ThreadRow key={t.id} item={t} showProject={false} />) : <p className="px-2 py-1 text-[11px] text-muted-foreground">No chats yet</p>}
        </div>
      )}
      <ProjectInstructionsDialog project={project} open={settingsOpen} onOpenChange={setSettingsOpen} />
    </div>
  )
}

function ArchivedRow({ item }: { item: Item }) {
  const aui = useAui()
  return (
    <div className="group flex h-7 items-center gap-1.5 rounded-md pr-1 pl-2 text-[13px] text-muted-foreground hover:bg-accent/50">
      <span className="min-w-0 flex-1 truncate">{item.title || 'New chat'}</span>
      <Hint label="Restore" side="right">
        <Button variant="ghost" size="icon-xs" className="hidden group-hover:flex" onClick={() => aui.threads().item({ id: item.id }).unarchive()} aria-label="Restore chat">
          <ArchiveRestore />
        </Button>
      </Hint>
      <Hint label="Delete" side="right">
        <Button variant="ghost" size="icon-xs" className="hidden text-destructive group-hover:flex" onClick={() => aui.threads().item({ id: item.id }).delete()} aria-label="Delete chat">
          <Trash2 />
        </Button>
      </Hint>
    </div>
  )
}

function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex h-7 items-center justify-between px-2 pt-2 text-[11px] font-medium text-muted-foreground">
      <span>{children}</span>
      {action}
    </div>
  )
}

export function ChatSidebar() {
  const aui = useAui()
  const items = useAuiState((s) => s.threads.threadItems)
  const activity = useChatData((s) => s.threadActivity)
  const isLoading = useAuiState((s) => s.threads.isLoading)
  const projects = useChatData((s) => s.projects)
  const addProject = useAddProject()
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)

  const threads = useMemo(
    () =>
      items
        .filter((t) => t.status === 'regular' && t.remoteId)
        .slice()
        .sort((a, b) => Math.max(b.lastMessageAt?.getTime() ?? 0, activity[b.remoteId ?? b.id] ?? 0) - Math.max(a.lastMessageAt?.getTime() ?? 0, activity[a.remoteId ?? a.id] ?? 0)),
    [items, activity]
  )
  const filtered = query ? threads.filter((t) => (t.title ?? '').toLowerCase().includes(query.toLowerCase())) : threads
  const archived = useMemo(() => items.filter((t) => t.status === 'archived'), [items])
  const [showArchived, setShowArchived] = useState(false)

  return (
    <aside className="flex h-full w-60 shrink-0 flex-col bg-sidebar-fill text-sidebar-foreground">
      <div className="flex flex-col gap-0.5 p-2">
        <button
          type="button"
          data-thread-link
          onClick={() => aui.threads().switchToNewThread()}
          className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-foreground transition-colors hover:bg-accent"
        >
          <SquarePen className="size-4" /> New chat
        </button>
        <button
          type="button"
          onClick={() => setSearching((v) => !v)}
          className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <Search className="size-4" /> Search chats
        </button>
        {searching && (
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), setSearching(false))}
            placeholder="Filter by title"
            className="mx-1 h-7 rounded-md border bg-background px-2 text-xs outline-none focus:border-ring"
          />
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <SectionTitle
          action={
            <Hint label="Add project folder" side="right">
              <Button variant="ghost" size="icon-xs" onClick={() => void addProject()} aria-label="Add project folder">
                <FolderPlus />
              </Button>
            </Hint>
          }
        >
          Projects
        </SectionTitle>
        {projects.length === 0 && (
          <button type="button" onClick={() => void addProject()} className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground">
            Add a folder from disk to give the agent a workspace.
          </button>
        )}
        {projects.map((p) => (
          <ProjectRow key={p.id} project={p} threads={threads.filter((t) => t.custom?.projectId === p.id)} />
        ))}

        <SectionTitle action={isLoading ? <Loader2 className="size-3 animate-spin" /> : <Clock className="size-3" />}>Recents</SectionTitle>
        {filtered.length === 0 && !isLoading && <p className="px-2 py-1 text-xs text-muted-foreground">{query ? 'No matching chats' : 'No chats yet'}</p>}
        {filtered.map((t) => (
          <ThreadRow key={t.id} item={t} showProject />
        ))}

        {archived.length > 0 && (
          <>
            <button type="button" onClick={() => setShowArchived((v) => !v)} className="mt-2 flex h-7 w-full items-center gap-1 px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground">
              <ChevronRight className={cn('size-3 transition-transform', showArchived && 'rotate-90')} /> Archived ({archived.length})
            </button>
            {showArchived && archived.map((t) => <ArchivedRow key={t.id} item={t} />)}
          </>
        )}
      </div>
    </aside>
  )
}
