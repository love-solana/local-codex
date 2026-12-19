import { Folder, GitCompare, Globe, Inbox, LoaderCircle, Maximize2, Minimize2, MousePointer2, PanelRightClose, Plus, SquareTerminal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useWorkspace, type WorkspaceTab } from './store'
import { showContextMenu, copyText, type MenuAction } from '@/lib/context-menu'

const TOOL_META = {
  launcher: { title: 'New tab', icon: Plus },
  files: { title: 'Files', icon: Folder },
  terminal: { title: 'Terminal', icon: SquareTerminal },
  cartable: { title: 'Cartable', icon: Inbox },
  changes: { title: 'Changes', icon: GitCompare }
} as const

function TabLabel({ tab }: { tab: WorkspaceTab }) {
  const browserTab = useWorkspace((s) => s.browser.tabs.find((t) => t.id === tab.id))

  if (tab.kind !== 'browser') {
    const { title, icon: Icon } = TOOL_META[tab.kind]
    return (
      <>
        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate" title={tab.projectPath}>{tab.kind === 'terminal' && tab.projectName ? `Terminal · ${tab.projectName}` : title}</span>
      </>
    )
  }

  return (
    <>
      {browserTab?.activity?.phase === 'running' ? (
        <span title={`Agent: ${browserTab.activity.label}`} aria-label="Agent using browser"><MousePointer2 className="size-3.5 shrink-0 animate-pulse text-indigo-400 motion-reduce:animate-none" /></span>
      ) : browserTab?.loading ? (
        <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
      ) : browserTab?.favicon ? (
        <img src={browserTab.favicon} alt="" className="size-3.5 shrink-0 rounded-sm" />
      ) : (
        <Globe className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      <span className="truncate">{browserTab?.url ? browserTab.title || 'Browser' : 'Browser'}</span>
    </>
  )
}

export function TabStrip() {
  const tabs = useWorkspace((s) => s.tabs)
  const activeId = useWorkspace((s) => s.activeId)
  const activate = useWorkspace((s) => s.activate)
  const closeTab = useWorkspace((s) => s.closeTab)
  const newTab = useWorkspace((s) => s.newTab)
  const toggleVisible = useWorkspace((s) => s.toggleVisible)
  const fullView = useWorkspace((s) => s.fullView)
  const toggleFullView = useWorkspace((s) => s.toggleFullView)

  return (
    <div data-slot="workspace-tabs-header" className="flex h-10 shrink-0 items-center gap-1 bg-panel text-foreground pl-2">
      <div className="no-drag flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => {
          const active = tab.id === activeId
          return (
            <div
              key={tab.id}
              role="tab"
              onContextMenu={(event) => {
                const state = useWorkspace.getState()
                const browser = state.browser.tabs.find((item) => item.id === tab.id)
                const index = tabs.findIndex((item) => item.id === tab.id)
                const actions: MenuAction[] = [
                  { id: 'new-tab', label: 'New tab', run: () => newTab() },
                  { id: 'close-tab', label: 'Close tab', run: () => closeTab(tab.id) },
                  { id: 'close-other-tabs', label: 'Close other tabs', enabled: tabs.length > 1, run: () => { for (const other of tabs) if (other.id !== tab.id) closeTab(other.id) } },
                  { id: 'close-right-tabs', label: 'Close tabs to the right', enabled: index < tabs.length - 1, run: () => { for (const other of tabs.slice(index + 1)) closeTab(other.id) } },
                ]
                if (browser) actions.push(
                  { id: 'reload-tab', label: 'Reload tab', separator: true, run: () => window.desktop.browser.reload(tab.id) },
                  { id: 'duplicate-tab', label: 'Duplicate tab', run: () => state.openBrowser(browser.url || undefined) },
                  { id: 'copy-tab-url', label: 'Copy page address', enabled: Boolean(browser.url), run: () => copyText(browser.url) },
                )
                if (tab.projectPath) actions.push({ id: 'copy-project-path', label: 'Copy project path', separator: true, run: () => copyText(tab.projectPath!) })
                showContextMenu(event, actions)
              }}
              aria-selected={active}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  closeTab(tab.id)
                } else if (e.button === 0) activate(tab.id)
              }}
              className={cn(
                'group flex h-7 w-44 min-w-24 shrink items-center gap-2 rounded-md px-2 text-xs transition-colors',
                active ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
              )}
            >
              <TabLabel tab={tab} />
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Close tab"
                className={cn('ml-auto opacity-0 group-hover:opacity-100', active && 'opacity-70')}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => closeTab(tab.id)}
              >
                <X />
              </Button>
            </div>
          )
        })}
      </div>
      <Hint label="New tab" shortcut="Ctrl T" side="bottom">
        <Button variant="ghost" size="icon-sm" className="no-drag" aria-label="New tab" onClick={() => newTab()}>
          <Plus />
        </Button>
      </Hint>
      <div className="no-drag ml-auto flex shrink-0 items-center gap-1 pr-2">
        <Hint label={fullView ? 'Exit full view' : 'Enter full view'} side="bottom"><Button variant="ghost" size={fullView ? 'sm' : 'icon-sm'} aria-label={fullView ? 'Exit full view' : 'Enter full view'} aria-pressed={fullView} onClick={toggleFullView}>{fullView ? <Minimize2 /> : <Maximize2 />}{fullView && <span>Exit full view</span>}</Button></Hint>
        <Hint label="Hide workspace" side="bottom"><Button variant="ghost" size="icon-sm" aria-label="Hide workspace" onClick={() => toggleVisible(false)}><PanelRightClose /></Button></Hint>
      </div>
    </div>
  )
}
