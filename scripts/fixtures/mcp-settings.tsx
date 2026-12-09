import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { McpSection } from '@/features/settings/mcp-section'
import { useServices } from '@/lib/services'
import '@/styles/globals.css'
useServices.setState({state:{uiToken:'test',backendUrl:location.origin,agentUrl:location.origin,workerUrl:location.origin,services:[]}})
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<TooltipProvider><main className="mx-auto max-w-3xl p-6"><McpSection/></main></TooltipProvider>)
