import type { ComponentType } from 'react'
import { Bot, Clock, Plug, Server, SlidersHorizontal, Sparkles } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useChatData, type SettingsSection } from '@/features/chat/chat-store'
import { useOverlay } from '@/features/workspace/use-overlay'
import { useServiceRunning } from '@/lib/services'
import { cn } from '@/lib/utils'
import { AutomationsSection } from './automations-section'
import { GeneralSection } from './general-section'
import { McpSection } from './mcp-section'
import { ModelsSection } from './models-section'
import { ProvidersSection } from './providers-section'
import { ServicesSection } from './services-section'

const SECTIONS: { id: SettingsSection; label: string; icon: ComponentType<{ className?: string }>; needs: ('backend' | 'agent')[] }[] = [
  { id: 'providers', label: 'AI providers', icon: Sparkles, needs: ['backend', 'agent'] },
  { id: 'models', label: 'Default model', icon: Bot, needs: ['backend', 'agent'] },
  { id: 'mcp', label: 'MCP servers', icon: Plug, needs: ['backend', 'agent'] },
  { id: 'automations', label: 'Automations', icon: Clock, needs: ['backend'] },
  { id: 'general', label: 'General', icon: SlidersHorizontal, needs: ['backend'] },
  { id: 'services', label: 'Services', icon: Server, needs: [] }
]

export function SettingsDialog() {
  const open = useChatData((s) => s.settingsOpen)
  const section = useChatData((s) => s.settingsSection)
  const openSettings = useChatData((s) => s.openSettings)
  const closeSettings = useChatData((s) => s.closeSettings)
  const backendUp = useServiceRunning('backend')
  const agentUp = useServiceRunning('agent')
  useOverlay(open)

  const current = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0]
  const available = current.needs.every((n) => (n === 'backend' ? backendUp : agentUp))

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? openSettings() : closeSettings())}>
      <DialogContent className="flex h-[min(720px,calc(100vh-48px))] w-[min(1000px,calc(100vw-48px))] gap-0 overflow-hidden p-0">
        <nav className="flex w-52 shrink-0 flex-col gap-0.5 border-r bg-background/50 p-3">
          <DialogTitle className="px-2 pt-1 pb-3 text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">Settings</DialogTitle>
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => openSettings(id)}
              className={cn(
                'flex h-8 items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors',
                section === id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1 overflow-y-auto p-6">
          {!available ? (
            <p className="text-xs text-muted-foreground">This section needs the local services. Check the Services page.</p>
          ) : section === 'providers' ? (
            <ProvidersSection />
          ) : section === 'models' ? (
            <ModelsSection />
          ) : section === 'mcp' ? (
            <McpSection />
          ) : section === 'automations' ? (
            <AutomationsSection />
          ) : section === 'general' ? (
            <GeneralSection />
          ) : (
            <ServicesSection />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
