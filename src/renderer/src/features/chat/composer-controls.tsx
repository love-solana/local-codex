import { useState, type ComponentType } from 'react'
import { useAui, useAuiState } from '@assistant-ui/react'
import { Bot, Check, ChevronDown, FolderOpen, FolderPlus, Hand, Laptop, MessageSquare, Settings2, ShieldCheck, Sparkles, SquareTerminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Hint } from '@/components/ui/tooltip'
import { useOverlay } from '@/features/workspace/use-overlay'
import { useServiceList } from '@/lib/services'
import { cn } from '@/lib/utils'
import { useChatData, useChatPrefs, type ChatMode } from './chat-store'

function useOverlayMenu(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  useOverlay(open)
  return [open, setOpen]
}

const MODES: { id: ChatMode; label: string; icon: ComponentType<{ className?: string }>; hint: string }[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare, hint: 'Chat — tool-loop assistant with browser, file editing, shell, Python and MCP tools' },
  { id: 'agent', label: 'Agent', icon: Bot, hint: 'Agent — durable workflow for longer tasks using the same project tools' }
]

function ModeToggle() {
  const mode = useChatPrefs((s) => s.mode)
  const setMode = useChatPrefs((s) => s.setMode)
  return (
    <div className="flex h-7 items-center rounded-md bg-muted p-0.5">
      {MODES.map(({ id, label, icon: Icon, hint }) => (
        <Hint key={id} label={hint}>
          <button
            type="button"
            aria-label={label}
            aria-pressed={mode === id}
            onClick={() => setMode(id)}
            className={cn(
              'flex h-6 items-center gap-1 rounded px-2 text-xs transition-colors',
              mode === id ? 'bg-accent text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Icon className="size-3.5" /> <span className="hidden @[520px]:inline">{label}</span>
          </button>
        </Hint>
      ))}
    </div>
  )
}

function ModelPicker() {
  const [open, setOpen] = useOverlayMenu()
  const groups = useChatData((s) => s.models)
  const loading = useChatData((s) => s.modelsLoading)
  const openSettings = useChatData((s) => s.openSettings)
  const model = useChatPrefs((s) => s.model)
  const setModel = useChatPrefs((s) => s.setModel)
  const empty = !groups.some((g) => g.models.length)

  if (empty && !loading) {
    return (
      <Button variant="ghost" size="sm" onClick={() => openSettings('providers')}>
        <Sparkles /> Add AI provider
      </Button>
    )
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="max-w-28 min-w-0 @[520px]:max-w-56" aria-label="Choose model" />}>
        <Sparkles /> <span className="min-w-0 truncate">{model?.modelId ?? (loading ? 'Loading models…' : 'Choose model')}</span>
        <ChevronDown className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="max-h-96 w-72 overflow-y-auto">
        {groups.map((g) => (
          <div key={g.providerId}>
            <DropdownMenuLabel className="flex items-center justify-between">
              {g.providerName}
              {g.error && <span className="truncate pl-2 text-destructive">{g.error}</span>}
            </DropdownMenuLabel>
            {g.models.map((m) => {
              const active = model?.providerId === g.providerId && model.modelId === m.id
              return (
                <DropdownMenuItem key={m.id} onClick={() => setModel({ providerId: g.providerId, modelId: m.id })}>
                  {active ? <Check /> : <span className="size-4" />}
                  <span className="truncate">{m.id}</span>
                  <span className="ml-auto flex gap-1 text-[10px] text-muted-foreground">
                    {m.tools && 'tools'}
                    {m.reasoning && ' · reasoning'}
                  </span>
                </DropdownMenuItem>
              )
            })}
          </div>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => openSettings('providers')}>
          <Settings2 /> Manage providers
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ApproveToggle() {
  const [open, setOpen] = useOverlayMenu()
  const autoApprove = useChatPrefs((s) => s.autoApprove)
  const setAutoApprove = useChatPrefs((s) => s.setAutoApprove)
  const label = autoApprove ? 'Approve for me' : 'Ask for approval'
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="sm" aria-label="Action approval settings" className="text-muted-foreground" />}>
        {autoApprove ? <ShieldCheck /> : <Hand />} <span className="hidden @[440px]:inline">{label}</span><ChevronDown className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-80 max-w-[calc(100vw-2rem)]">
        <DropdownMenuLabel>How should actions be approved?</DropdownMenuLabel>
        {[{ value: false, title: 'Ask for approval', description: 'Ask before file edits, commands, code execution, and scheduled tasks.', icon: Hand }, { value: true, title: 'Approve for me', description: 'Run actions without individual approval prompts.', icon: ShieldCheck }].map(({ value, title, description, icon: Icon }) => (
          <DropdownMenuItem key={title} aria-label={title} onClick={() => setAutoApprove(value)} className="h-auto items-start py-2">
            <Icon className="mt-0.5 shrink-0" /><div className="min-w-0 flex-1"><div>{title}</div><p className="mt-0.5 text-xs leading-4 text-muted-foreground">{description}</p></div>{autoApprove === value && <Check aria-label="Selected" className="mt-0.5 shrink-0" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function ComposerExtra() {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <ApproveToggle />
      <div className="ml-auto flex min-w-0 items-center gap-1">
        <ModeToggle />
        <ModelPicker />
      </div>
    </div>
  )
}

function Chip({ icon: Icon, children, onClick }: { icon: ComponentType<{ className?: string }>; children: React.ReactNode; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-6 max-w-56 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </button>
  )
}

export function useStartProjectChat() {
  const aui = useAui()
  const setProjectId = useChatPrefs((s) => s.setProjectId)
  return (projectId: string | null) => {
    setProjectId(projectId)
    aui.threads().switchToNewThread()
  }
}

export function useAddProject() {
  const addProject = useChatData((s) => s.addProject)
  const start = useStartProjectChat()
  return async () => {
    const folder = await window.desktop.pickFolder()
    if (!folder) return
    const project = await addProject(folder)
    start(project.id)
  }
}

function ProjectChip() {
  const [open, setOpen] = useOverlayMenu()
  const projects = useChatData((s) => s.projects)
  const projectId = useChatPrefs((s) => s.projectId)
  const start = useStartProjectChat()
  const addProject = useAddProject()
  const hasMessages = useAuiState((s) => s.thread.messages.length > 0)
  const current = projects.find((p) => p.id === projectId)

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger className="flex h-6 max-w-56 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
        <FolderOpen className="size-3.5 shrink-0" /><span className="truncate">{current?.name ?? 'No project'}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-64">
        <DropdownMenuLabel>{hasMessages ? 'Start a new chat in…' : 'Project'}</DropdownMenuLabel>
        <DropdownMenuItem onClick={() => start(null)}>
          {!projectId ? <Check /> : <span className="size-4" />} No project
        </DropdownMenuItem>
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} onClick={() => start(p.id)}>
            {p.id === projectId ? <Check /> : <span className="size-4" />}
            <span className="truncate">{p.name}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void addProject()}>
          <FolderPlus /> Add project folder…
        </DropdownMenuItem>
        {current && (
          <DropdownMenuItem onClick={() => void window.desktop.openPath(current.path)}>
            <FolderOpen /> Open in file explorer
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ServicesIndicator() {
  const services = useServiceList()
  const openSettings = useChatData((s) => s.openSettings)
  const down = services.filter((s) => s.state !== 'running')
  const label = down.length ? `${down.map((s) => s.label).join(', ')} ${down.some((s) => s.state === 'error') ? 'failed' : 'starting'}` : 'All services running'
  return (
    <Hint label={label}>
      <button type="button" onClick={() => openSettings('services')} className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
        <SquareTerminal className="size-3.5" /> {window.desktop.platform === 'win32' ? 'Windows' : window.desktop.platform}
        <span
          className={cn(
            'size-1.5 rounded-full',
            !down.length ? 'bg-emerald-400' : down.some((s) => s.state === 'error') ? 'bg-destructive' : 'bg-amber-400'
          )}
        />
      </button>
    </Hint>
  )
}

export function ComposerHeader() {
  return (
    <div className="flex items-center gap-1 px-1 pb-1.5">
      <ProjectChip />
      <Chip icon={Laptop}>Local</Chip>
      <ServicesIndicator />
    </div>
  )
}

export function Welcome() {
  const projects = useChatData((s) => s.projects)
  const projectId = useChatPrefs((s) => s.projectId)
  const mode = useChatPrefs((s) => s.mode)
  const project = projects.find((p) => p.id === projectId)
  return (
    <div className="mb-8 flex flex-col items-center gap-5 text-center">
      <span className="grid size-12 place-items-center rounded-2xl border bg-muted/60 shadow-inner">
        {mode === 'agent' ? <Bot className="size-5 text-muted-foreground" /> : <SquareTerminal className="size-5 text-muted-foreground" />}
      </span>
      <h1 className="text-xl font-medium tracking-tight text-balance">
        {project ? (
          <>
            What should we {mode === 'agent' ? 'build' : 'work on'} in{' '}
            <span className="underline decoration-muted-foreground/40 underline-offset-4">{project.name}</span>?
          </>
        ) : mode === 'agent' ? (
          'What should the agent do?'
        ) : (
          'What can I help with?'
        )}
      </h1>
      <p className="max-w-md text-xs text-muted-foreground">
        {mode === 'agent'
          ? 'Agent mode runs a durable workflow: it can drive the browser on the right, edit project files, run commands and use your MCP tools.'
          : 'Ask anything. The assistant can browse, edit project files, run PowerShell or CMD commands, and use Python or your MCP tools.'}
      </p>
    </div>
  )
}
