import { createRoot } from 'react-dom/client'
import { ChatRuntimeProvider } from '@/features/chat/runtime'
import { ChatSidebar } from '@/features/chat/sidebar'
import { ComposerExtra, ComposerHeader } from '@/features/chat/composer-controls'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useServices } from '@/lib/services'
import '@/styles/globals.css'

window.desktop = { platform: 'win32', browser: { activate: async () => {} } } as never
useServices.setState({ state: { backendUrl: location.origin, agentUrl: location.origin, workerUrl: location.origin, uiToken: 'test', services: [] } })
useChatData.setState({ projects: [{ id: 'gpu', name: 'GPU project', path: 'E:/example/gpu', instructions: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }], models: [{ providerId: 'test', providerName: 'Test', kind: 'ollama', models: [{ id: 'qwen3', name: 'Qwen', reasoning: true }] }] })
useChatPrefs.setState({ model: { providerId: 'test', modelId: 'qwen3' } })
document.documentElement.classList.add('dark')
const components = { ComposerExtra, ComposerHeader }
createRoot(document.getElementById('root')!).render(<ChatRuntimeProvider agentUrl={location.origin} token="test"><TooltipProvider><div className="flex h-screen bg-background text-foreground"><ChatSidebar /><main className="min-w-0 flex-1"><Thread components={components} /></main></div></TooltipProvider></ChatRuntimeProvider>)
