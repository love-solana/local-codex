import { useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { AssistantChatTransport, useChatRuntime } from '@assistant-ui/ai-sdk'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { TooltipProvider } from '@/components/ui/tooltip'
import { recoveryFetch } from '@/features/chat/recovery'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { ComposerExtra } from '@/features/chat/composer-controls'
import '@/styles/globals.css'

const params = new URLSearchParams(location.search)
const providerId = params.get('providerId') ?? 'local'
const agentUrl = params.get('agentUrl') ?? location.origin
const token = params.get('token') ?? 'test'
window.desktop = { platform: 'win32' } as never
useChatPrefs.setState({ mode: params.get('mode') === 'agent' ? 'agent' : 'chat', model: { providerId, modelId: 'qwen3.8-flash-next-iq3_xxs' }, reasoningEfforts: {} })
useChatData.setState({ models: [{ providerId, providerName: 'Strata', kind: 'ollama', models: [{ id: 'qwen3.8-flash-next-iq3_xxs', name: 'Qwen', reasoningConfig: { mode: 'effort', efforts: ['low', 'medium', 'high'] } }] }] })
document.documentElement.classList.add('dark')
const components = { ComposerExtra }
const initialMessages = params.has('context') ? [
  { id: 'earlier-user', role: 'user' as const, parts: [{ type: 'text' as const, text: 'Continue building the GPU project. Preserve completed changes.' }] },
  { id: 'earlier-assistant', role: 'assistant' as const, parts: [{ type: 'text' as const, text: params.get('context') === 'large' ? 'Completed main.go and verified the backend. '.repeat(2400) : 'Completed main.go. The backend build passed. Continue frontend work. '.repeat(80) }] }
] : undefined
function Preview() {
  const transport = useMemo(() => new AssistantChatTransport({ api: `${agentUrl}/api/chat`, headers: { Authorization: `Bearer ${token}` }, fetch: recoveryFetch(agentUrl, token), body: () => ({ requestId: crypto.randomUUID(), threadId: params.get('threadId') ?? undefined, providerId, modelId: 'qwen3.8-flash-next-iq3_xxs', mode: useChatPrefs.getState().mode, autoApprove: true }) }), [])
  const runtime = useChatRuntime({ transport, messages: initialMessages })
  return <AssistantRuntimeProvider runtime={runtime}><TooltipProvider><div className="h-screen bg-background text-foreground"><Thread components={components} /></div></TooltipProvider></AssistantRuntimeProvider>
}
createRoot(document.getElementById('root')!).render(<Preview />)
