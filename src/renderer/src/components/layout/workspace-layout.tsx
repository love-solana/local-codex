import { useEffect, useState } from 'react'
import { SidebarHost } from './sidebar-host'
import { CartablePanel } from '@/features/cartable/cartable-panel'
import { ActivityRail } from './activity-rail'
import { SplitPane } from './split-pane'
import { ChatPanel } from '@/features/chat/chat-panel'
import { WorkspacePanel } from '@/features/workspace/workspace-panel'
import { useWorkspace } from '@/features/workspace/store'
import { AutomationsSection } from '@/features/settings/automations-section'
import { Button } from '@/components/ui/button'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { useOverlay } from '@/features/workspace/use-overlay'

export function WorkspaceLayout({ storageKey = 'layout:split', defaultRatio = 0.46 }: { storageKey?: string; defaultRatio?: number }) {
  const scheduledOpen = useChatData((s) => s.scheduledOpen)
  const cartableOpen = useChatData((s) => s.cartableOpen)
  useOverlay(scheduledOpen || cartableOpen)
  const [sidebarHost, setSidebarHost] = useState<HTMLDivElement | null>(null)
  const visible = useWorkspace((s) => s.visible)
  const fullView = useWorkspace((s) => s.fullView)
  const sidebarOpen = useChatPrefs((s) => s.sidebarOpen)
  const toggleSidebar = useChatPrefs((s) => s.toggleSidebar)
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 900px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 900px)')
    const update = () => setNarrow(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  useOverlay(narrow && sidebarOpen)
  return <SidebarHost.Provider value={sidebarHost}>
    <div className="flex h-full min-h-0 flex-col">
    <header aria-label="Window title bar" data-slot="window-titlebar" className="drag titlebar-inset-right h-8 shrink-0 bg-sidebar-fill text-sidebar-foreground" />
    <div className="relative flex min-h-0 min-w-0 flex-1" data-slot="workspace-layout">
      <ActivityRail />
      {scheduledOpen && <main className="min-w-0 flex-1 overflow-y-auto bg-panel"><div className="mx-auto max-w-6xl p-6 md:p-10"><div className="mb-6 flex items-center justify-between"><span className="text-xs font-medium tracking-widest text-muted-foreground uppercase">Your workspace / Scheduled</span><Button variant="ghost" onClick={() => useChatData.getState().setScheduledOpen(false)}>Back to chat</Button></div><AutomationsSection /></div></main>}
      {cartableOpen && <CartablePanel />}
      <div className={scheduledOpen || cartableOpen ? 'hidden' : 'contents'}>
      {narrow && sidebarOpen && <button aria-label="Dismiss chat sidebar" className="absolute inset-y-0 right-0 left-12 z-20 bg-black/40" onClick={() => toggleSidebar(false)} />}
      <div ref={setSidebarHost} className="z-30 shrink-0 max-[900px]:absolute max-[900px]:inset-y-0 max-[900px]:left-12 max-[900px]:shadow-2xl" data-slot="chat-sidebar-host" />
      <SplitPane storageKey={storageKey} defaultRatio={defaultRatio} rightHidden={!visible} leftHidden={visible && fullView} left={<ChatPanel />} right={<WorkspacePanel />} />
      </div>
    </div>
    </div>
  </SidebarHost.Provider>
}
