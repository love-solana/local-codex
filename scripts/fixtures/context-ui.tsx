import { createRoot } from 'react-dom/client'
import { AssistantRuntimeProvider, useLocalRuntime } from '@assistant-ui/react'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkspacePanel } from '@/features/workspace/workspace-panel'
import { installContextMenus } from '@/lib/context-menu'
import '@/styles/globals.css'

installContextMenus()
function Preview() {
  const runtime = useLocalRuntime({ async *run() { yield { content: [{ type: 'text', text: 'Test reply' }] } } }, { initialMessages: [
    { role: 'user', content: [{ type: 'text', text: 'Please inspect this project.' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Project inspected.\n\n```text\nContext menu code sample\n```' }] },
  ] })
  return <TooltipProvider><AssistantRuntimeProvider runtime={runtime}><div className="grid h-screen grid-cols-2 bg-background text-foreground"><Thread /><WorkspacePanel /></div></AssistantRuntimeProvider></TooltipProvider>
}
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<Preview />)
