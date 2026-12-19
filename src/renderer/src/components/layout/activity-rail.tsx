import type { ComponentType } from 'react'
import { Inbox, Clock, FolderGit2, History, House, PanelLeft, Plug, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { cn } from '@/lib/utils'

interface RailItem {
  id: string
  label: string
  icon: ComponentType
  run(): void
  active?: boolean
}

export function ActivityRail() {
  const scheduledOpen = useChatData((s) => s.scheduledOpen)
  const cartableOpen = useChatData((s) => s.cartableOpen)
  const setScheduledOpen = useChatData((s) => s.setScheduledOpen)
  const sidebarOpen = useChatPrefs((s) => s.sidebarOpen)
  const toggleSidebar = useChatPrefs((s) => s.toggleSidebar)
  const openSettings = useChatData((s) => s.openSettings)
  const settingsOpen = useChatData((s) => s.settingsOpen)
  const section = useChatData((s) => s.settingsSection)

  const items: RailItem[] = [
    { id: 'cartable', label: 'Cartable', icon: Inbox, run: () => useChatData.getState().setCartableOpen(!cartableOpen), active: cartableOpen },
    { id: 'home', label: 'Home', icon: House, run: () => { setScheduledOpen(false); toggleSidebar(true) }, active: !settingsOpen && !scheduledOpen && !cartableOpen },
    { id: 'history', label: sidebarOpen ? 'Hide chats' : 'Show chats', icon: History, run: () => { setScheduledOpen(false); toggleSidebar() }, active: sidebarOpen && !settingsOpen && !cartableOpen },
    { id: 'projects', label: 'Projects', icon: FolderGit2, run: () => { setScheduledOpen(false); toggleSidebar(true) } },
    { id: 'automations', label: 'Scheduled', icon: Clock, run: () => setScheduledOpen(!scheduledOpen), active: scheduledOpen },
    { id: 'mcp', label: 'Apps', icon: Plug, run: () => openSettings('mcp'), active: settingsOpen && section === 'mcp' }
  ]

  return (
    <nav className="flex h-full w-12 shrink-0 flex-col items-center bg-sidebar-fill text-sidebar-foreground">
      <div className="drag flex h-10 w-full shrink-0 items-center justify-center">
        <Hint label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} side="right"><Button variant="ghost" size="icon-sm" className="no-drag" aria-label="Toggle chat sidebar" aria-pressed={sidebarOpen} onClick={() => toggleSidebar()}><PanelLeft /></Button></Hint>
      </div>
      <div className="flex flex-col items-center gap-1">
        {items.map(({ id, label, icon: Icon, run, active }) => (
          <Hint key={id} label={label} side="right">
            <Button variant="ghost" size="icon" aria-label={label} onClick={run} className={cn('relative', active && id !== 'home' && 'bg-accent text-foreground')}>
              {id === 'home' ? <img src="./app-logo.png" alt="" className="size-5 rounded object-contain" draggable={false} /> : <Icon />}
            </Button>
          </Hint>
        ))}
      </div>
      <div className="mt-auto flex flex-col items-center gap-1 pb-3">
        <Hint label="Settings" side="right">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Settings"
            onClick={() => openSettings('providers')}
            className={cn(settingsOpen && !['automations', 'mcp'].includes(section) && 'bg-accent text-foreground')}
          >
            <Settings />
          </Button>
        </Hint>
        <span className="mt-1 grid size-7 place-items-center rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 text-[11px] font-semibold text-white">
          Y
        </span>
      </div>
    </nav>
  )
}
