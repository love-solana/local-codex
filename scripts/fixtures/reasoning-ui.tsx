import { createRoot } from 'react-dom/client'
import { ReasoningPicker } from '@/features/chat/composer-controls'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import '@/styles/globals.css'

window.desktop = { platform: 'win32' } as never
useChatData.setState({ models: [{ providerId: 'test', providerName: 'Test', kind: 'openai-compatible', models: [
  { id: 'custom', name: 'Custom', reasoningConfig: { mode: 'effort', efforts: ['low', 'medium', 'high', 'max'] } },
  { id: 'plain', name: 'Plain', reasoning: false }
] }, { providerId: 'google', providerName: 'Google Gemini', kind: 'google', models: [{ id: 'gemini-3.5-flash', name: 'Gemini', reasoningConfig: { mode: 'effort', efforts: ['minimal', 'low', 'medium', 'high'] } }] }] })
useChatData.setState((state) => ({ models: [...state.models, { providerId: 'ollama', providerName: 'Local Ollama', kind: 'ollama', models: [{ id: 'qwen3.8-flash-next-iq3_xxs', name: 'Qwen local' }] }] }))
useChatPrefs.setState({ model: { providerId: 'test', modelId: 'custom' }, reasoningEfforts: {} })
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<div className="flex h-screen items-end justify-center bg-background p-16 text-foreground"><ReasoningPicker /><button onClick={() => useChatPrefs.getState().setModel({ providerId: 'test', modelId: 'plain' })}>Plain model</button><button onClick={() => useChatPrefs.getState().setModel({ providerId: 'test', modelId: 'custom' })}>Custom model</button></div>)
