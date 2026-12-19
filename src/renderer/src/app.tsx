import { useEffect } from 'react'
import { WorkspaceLayout } from '@/components/layout/workspace-layout'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SettingsDialog } from '@/features/settings/settings-dialog'
import { activeBrowserTab, useWorkspace } from '@/features/workspace/store'
import { startServicesSync } from '@/lib/services'
import { useChatPrefs } from '@/features/chat/chat-store'

let booted = false

function useDesktopBindings(): void {
  useEffect(() => {
    const { browser, onShortcut } = window.desktop
    const store = useWorkspace.getState
    startServicesSync()
    void browser.activate(null, store().projectId)

    const offState = browser.onState((state) => store().applyBrowserState(state))
    browser.getState().then((state) => {
      store().applyBrowserState(state)
      if (!booted && state.tabs.length === 0) store().newTab(undefined, false)
      booted = true
    })

    const offShortcut = onShortcut((shortcut) => {
      const s = store()
      const tab = activeBrowserTab(s)
      switch (shortcut) {
        case 'new-tab':
          return s.newTab()
        case 'close-tab':
          return s.activeId && s.closeTab(s.activeId)
        case 'focus-address':
          return tab ? s.focusAddress() : s.newTab()
        case 'reload':
          return tab?.url && browser.reload(tab.id)
        case 'back':
          return tab && browser.back(tab.id)
        case 'forward':
          return tab && browser.forward(tab.id)
        case 'devtools':
          return tab?.url && browser.openDevTools(tab.id)
      }
    })

    return () => {
      offState()
      offShortcut()
    }
  }, [])
}

export function App() {
  useDesktopBindings()
  const theme = useChatPrefs((state) => state.theme)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
      document.documentElement.classList.toggle('dark', dark)
      void window.desktop.window.setTheme(dark ? 'dark' : 'light')
    }
    apply()
    if (theme !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  return (
    <TooltipProvider delay={400}>
      <WorkspaceLayout />
      <SettingsDialog />
    </TooltipProvider>
  )
}
