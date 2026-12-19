import { createRoot } from 'react-dom/client'
import { WorkspaceLayout } from '@/components/layout/workspace-layout'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useChatPrefs } from '@/features/chat/chat-store'
import { useServices } from '@/lib/services'
import '@/styles/globals.css'

const config = await (await fetch('/config')).json()
useServices.setState({ state: config })
useChatPrefs.getState().toggleSidebar(false)
window.desktop = {
  platform: 'win32',
  browser: { activate: async () => {}, capture: async () => null },
  onShortcut: () => () => {},
} as never
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<TooltipProvider><WorkspaceLayout /></TooltipProvider>)
