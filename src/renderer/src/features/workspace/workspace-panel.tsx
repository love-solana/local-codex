import { BrowserPanel } from '@/features/browser/browser-panel'
import { useActiveBrowserTab, useWorkspace } from './store'
import { TabStrip } from './tab-strip'
import { WorkspaceLauncher } from './launcher'
import { TerminalPanel } from './terminal-panel'
import { FilesPanel } from './files-panel'
import { ChangesPanel } from './changes-panel'

export function WorkspacePanel() {
  const tabs = useWorkspace((s) => s.tabs)
  const active = useWorkspace((s) => s.tabs.find((t) => t.id === s.activeId))
  const browserTab = useActiveBrowserTab()

  return (
    <section className="flex h-full min-w-0 flex-col bg-panel">
      <TabStrip />
      {!active || active.kind === 'launcher' ? (
        <WorkspaceLauncher key={active?.id ?? 'empty'} tabId={active?.id} />
      ) : active.kind === 'browser' ? (
        browserTab && <BrowserPanel tab={browserTab} />
      ) : active.kind === 'changes' ? (
        <ChangesPanel />
      ) : active.kind === 'files' ? <FilesPanel /> : null}
      {tabs.filter((tab) => tab.kind === 'terminal').map((tab) => <div key={tab.id} className={active?.id === tab.id ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}><TerminalPanel tab={tab} active={active?.id === tab.id} /></div>)}
    </section>
  )
}
