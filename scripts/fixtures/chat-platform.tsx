import { createRoot } from 'react-dom/client'
import { ChatPanel } from '@/features/chat/chat-panel'
import { WorkspacePanel } from '@/features/workspace/workspace-panel'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useServices } from '@/lib/services'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { useWorkspace } from '@/features/workspace/store'
import { SplitPane } from '@/components/layout/split-pane'
import '@/styles/globals.css'

// Real production ChatPanel/transport/composer, connected to isolated services.
// Only Electron's native window hooks are stubbed for the browser test.
const config = await (await fetch('/integration-config')).json()
window.desktop = { platform: 'win32', browser: { activate: async () => {} }, onShortcut: () => () => {} } as never
useServices.setState({ state: config.services })
useChatPrefs.setState({ projectId: config.project.id, mode: 'chat', autoApprove: true, sidebarOpen: false, model: { providerId: config.provider.id, modelId: 'mock-agent' } })
useChatData.setState({ projects: [config.project] })
useWorkspace.getState().openTool('changes')
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<TooltipProvider><div className="flex h-screen flex-col bg-background text-foreground"><header className="border-b px-4 py-2 text-xs text-muted-foreground">Integration test · production chat UI, real file tools and services, scripted model</header><div className="min-h-0 flex-1 overflow-hidden"><SplitPane storageKey="integration-split" defaultRatio={0.55} left={<ChatPanel />} right={<WorkspacePanel />} /></div></div></TooltipProvider>)
