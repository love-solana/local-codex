import { CartablePanel } from '@/features/cartable/cartable-panel'
import { BrowserPanel } from '@/features/browser/browser-panel'
import { useWorkspace } from './store'
import { TabStrip } from './tab-strip'
import { WorkspaceLauncher } from './launcher'
import { TerminalPanel } from './terminal-panel'
import { FilesPanel } from './files-panel'
import { ChangesPanel } from './changes-panel'
import { WorkspaceProject } from './project-context'
import { showContextMenu } from '@/lib/context-menu'

export function WorkspacePanel() {
  const state = useWorkspace()
  const active = state.tabs.find((tab) => tab.id === state.activeId)
  const tabs = [...state.tabs, ...Object.values(state.parked).flatMap((session) => session.tabs)]
  const sessions = [
    { projectId: state.projectId, activeId: state.activeId },
    ...Object.entries(state.parked).map(([key, session]) => ({ projectId: key === '__no_project__' ? null : key, activeId: session.activeId })),
  ]

  return (
    <section className="flex h-full min-w-0 flex-col bg-panel" data-project-id={state.projectId ?? ''} onContextMenu={(event) => showContextMenu(event, [
      { id: 'new-tab', label: 'New tab', run: () => state.newTab() },
      { id: 'open-browser', label: 'Open browser', run: () => state.openBrowser() },
      { id: 'open-files', label: 'Open files', run: () => state.openTool('files') },
      { id: 'open-terminal', label: 'Open terminal', run: () => state.openTool('terminal') },
      { id: 'open-cartable', label: 'Open Cartable', run: () => state.openTool('cartable') },
      { id: 'open-changes', label: 'Open changes', run: () => state.openTool('changes') },
      { id: 'full-view', label: state.fullView ? 'Exit full view' : 'Enter full view', separator: true, run: () => state.toggleFullView() },
      { id: 'hide-workspace', label: 'Hide workspace', run: () => state.toggleVisible(false) },
    ])}>
      <TabStrip />
      {sessions.filter((session) => !session.activeId).map((session) => <WorkspaceProject.Provider key={`empty:${session.projectId}`} value={session.projectId}>
        <div className={session.projectId === state.projectId ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}><WorkspaceLauncher /></div>
      </WorkspaceProject.Provider>)}
      {tabs.map((tab) => {
        const selected = active?.id === tab.id
        const browser = state.browser.tabs.find((item) => item.id === tab.id)
        return <WorkspaceProject.Provider key={tab.id} value={tab.projectId ?? null}>
          <div className={selected ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} data-workspace-tab={tab.id}>
            {tab.kind === 'launcher' ? <WorkspaceLauncher tabId={tab.id} />
              : tab.kind === 'terminal' ? <TerminalPanel tab={tab} active={selected} />
                : tab.kind === 'files' ? <FilesPanel />
                  : tab.kind === 'changes' ? <ChangesPanel active={selected} />
                    : tab.kind === 'cartable' ? (selected && <CartablePanel quick />)
                    : browser ? <BrowserPanel tab={browser} active={selected} /> : null}
          </div>
        </WorkspaceProject.Provider>
      })}
    </section>
  )
}
