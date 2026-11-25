import { BrowserPanel } from '@/features/browser/browser-panel'
import { useWorkspace } from './store'
import { TabStrip } from './tab-strip'
import { WorkspaceLauncher } from './launcher'
import { TerminalPanel } from './terminal-panel'
import { FilesPanel } from './files-panel'
import { ChangesPanel } from './changes-panel'
import { WorkspaceProject } from './project-context'

export function WorkspacePanel() {
  const state = useWorkspace()
  const active = state.tabs.find((tab) => tab.id === state.activeId)
  const tabs = [...state.tabs, ...Object.values(state.parked).flatMap((session) => session.tabs)]
  const sessions = [
    { projectId: state.projectId, activeId: state.activeId },
    ...Object.entries(state.parked).map(([key, session]) => ({ projectId: key === '__no_project__' ? null : key, activeId: session.activeId })),
  ]

  return (
    <section className="flex h-full min-w-0 flex-col bg-panel" data-project-id={state.projectId ?? ''}>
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
                    : browser ? <BrowserPanel tab={browser} active={selected} /> : null}
          </div>
        </WorkspaceProject.Provider>
      })}
    </section>
  )
}
