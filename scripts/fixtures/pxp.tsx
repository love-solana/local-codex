import { createRoot } from 'react-dom/client'
import { ChatRuntimeProvider } from '@/features/chat/runtime'
import { ComposerExtra, ComposerHeader } from '@/features/chat/composer-controls'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkspacePanel } from '@/features/workspace/workspace-panel'
import { useServices } from '@/lib/services'
import { useWorkspace } from '@/features/workspace/store'
import '@/styles/globals.css'

useServices.setState({ state: { backendUrl: location.origin, agentUrl: location.origin, workerUrl: location.origin, uiToken: 'test', services: [] } })
useChatData.setState({ projects: [], models: [{ providerId: 'test', providerName: 'Test', kind: 'ollama', models: [{ id: 'qwen3', name: 'Qwen', reasoning: true }] }] })
useChatPrefs.setState({ projectId: null, sidebarOpen: false, model: { providerId: 'test', modelId: 'qwen3' } })
window.desktop.browser.onState((state) => useWorkspace.getState().applyBrowserState(state))
useWorkspace.getState().applyBrowserState(await window.desktop.browser.getState())
document.documentElement.classList.add('dark')
const components = { ComposerExtra, ComposerHeader }
createRoot(document.getElementById('root')!).render(<ChatRuntimeProvider agentUrl={location.origin} token="test"><TooltipProvider><div className="grid h-screen grid-cols-2 bg-background text-foreground"><Thread components={components} /><WorkspacePanel /></div></TooltipProvider></ChatRuntimeProvider>)
