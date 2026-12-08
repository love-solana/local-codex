import { useEffect } from 'react'
import { showContextMenu, copyText } from '@/lib/context-menu'
import { createPortal } from 'react-dom'
import { useSidebarHost } from '@/components/layout/sidebar-host'
import { useAui, useAuiState } from '@assistant-ui/react'
import { Loader2, PanelRightOpen, RotateCw, SquarePen, TriangleAlert } from 'lucide-react'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { useServiceList, useServiceRunning, useServices } from '@/lib/services'
import { useChatData, useChatPrefs } from './chat-store'
import { ComposerExtra, ComposerHeader, Welcome } from './composer-controls'
import { ChatRuntimeProvider } from './runtime'
import { ChatSidebar } from './sidebar'
import { toolUIs } from './tool-ui'
import { ProjectChangesSync } from '@/features/workspace/changes-sync'
import { useWorkspace } from '@/features/workspace/store'
import { ChatDirectionButton } from './message-direction'

const THREAD_COMPONENTS = { Welcome, ComposerExtra, ComposerHeader }

function ChatHeader() {
  const workspaceVisible = useWorkspace((s) => s.visible)
  const toggleWorkspace = useWorkspace((s) => s.toggleVisible)
  const aui = useAui()
  const title = useAuiState((s) => s.threads.threadItems.find((t) => t.id === s.threads.mainThreadId)?.title)
  return (
    <header className="flex h-10 shrink-0 items-center gap-1 border-b px-2" onContextMenu={(event) => showContextMenu(event, [
      { id: 'new-chat', label: 'New chat', run: () => aui.threads().switchToNewThread() },
      { id: 'copy-chat-title', label: 'Copy chat title', enabled: Boolean(title), run: () => copyText(title || '') },
      { id: 'toggle-workspace', label: workspaceVisible ? 'Hide workspace' : 'Show workspace', separator: true, run: () => toggleWorkspace(!workspaceVisible) },
    ])}>
      <span className="truncate px-1 text-[13px] font-medium">{title || 'Chat'}</span>
      <ChatDirectionButton className="ml-auto" />
      <Hint label="New chat" shortcut="Ctrl N" side="bottom">
        <Button variant="ghost" size="icon-sm" className="no-drag" onClick={() => aui.threads().switchToNewThread()} aria-label="New chat">
          <SquarePen />
        </Button>
      </Hint>
      {!workspaceVisible && <Hint label="Show workspace" side="bottom"><Button variant="ghost" size="icon-sm" className="no-drag" aria-label="Show workspace" onClick={() => toggleWorkspace(true)}><PanelRightOpen /></Button></Hint>}
    </header>
  )
}

function ChatEffects() {
  const aui = useAui()
  const pendingThreadId = useChatData((s) => s.pendingThreadId)
  const clearPendingThread = useChatData((s) => s.clearPendingThread)

  useEffect(() => {
    if (!pendingThreadId) return
    clearPendingThread()
    void aui
      .threads()
      .reload()
      .then(() => {
        const item = aui.threads().getState().threadItems.find((t) => t.remoteId === pendingThreadId)
        if (item) {
          const prefs = useChatPrefs.getState()
          prefs.setProjectId((item.custom?.projectId as string | null | undefined) ?? null)
          const mode = item.custom?.mode
          if (mode === 'chat' || mode === 'agent') prefs.setMode(mode)
          aui.threads().switchToThread(item.id)
        }
      })
  }, [aui, pendingThreadId, clearPendingThread])

  useEffect(
    () =>
      window.desktop.onShortcut((shortcut) => {
        if (shortcut === 'new-chat') {
          if (useWorkspace.getState().fullView) useWorkspace.getState().toggleFullView()
          aui.threads().switchToNewThread()
        }
      }),
    [aui]
  )

  return null
}

function ChatBody() {
  const sidebarHost = useSidebarHost()
  const sidebarOpen = useChatPrefs((s) => s.sidebarOpen)

  return (
    <div className="relative flex min-h-0 flex-1">
      <ChatEffects />
      {sidebarOpen && sidebarHost && createPortal(<div className="h-full" onClickCapture={(event) => {
        if (!(event.target as HTMLElement).closest('button[data-thread-link]')) return
        if (window.matchMedia('(max-width: 900px)').matches) useChatPrefs.getState().toggleSidebar(false)
        if (useWorkspace.getState().fullView) useWorkspace.getState().toggleFullView()
      }}><ChatSidebar /></div>, sidebarHost)}
      <div className="flex min-w-0 flex-1 flex-col">
        <ChatHeader />
        <div className="min-h-0 flex-1">
          <Thread components={THREAD_COMPONENTS} />
        </div>
      </div>
      {toolUIs}
    </div>
  )
}

function ServicesGate() {
  const services = useServiceList()
  const failed = services.some((s) => s.state === 'error')
  return (
    <div className="grid min-h-0 flex-1 place-items-center px-6">
      <div className="flex w-full max-w-sm flex-col gap-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          {failed ? <TriangleAlert className="size-4 text-destructive" /> : <Loader2 className="size-4 animate-spin text-muted-foreground" />}
          {failed ? 'A local service failed to start' : 'Starting local services…'}
        </div>
        <div className="divide-y rounded-lg border">
          {services.map((s) => (
            <div key={s.name} className="flex items-start gap-2 px-3 py-2 text-xs">
              <span
                className={
                  s.state === 'running' ? 'mt-1 size-1.5 shrink-0 rounded-full bg-emerald-400' : s.state === 'error' ? 'mt-1 size-1.5 shrink-0 rounded-full bg-destructive' : 'mt-1 size-1.5 shrink-0 rounded-full bg-amber-400'
                }
              />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{s.label}</div>
                {s.error && <div className="mt-0.5 break-words text-muted-foreground">{s.error}</div>}
              </div>
              {s.state === 'error' && (
                <Button variant="ghost" size="icon-xs" onClick={() => window.desktop.services.restart(s.name)} aria-label={`Restart ${s.label}`}>
                  <RotateCw />
                </Button>
              )}
            </div>
          ))}
        </div>
        {failed && (
          <p className="text-[11px] text-muted-foreground">
            Build the services with <code className="font-mono">npm run setup</code>, then restart them here or relaunch the app.
          </p>
        )}
      </div>
    </div>
  )
}

export function ChatPanel() {
  const state = useServices((s) => s.state)
  const backendUp = useServiceRunning('backend')
  const agentUp = useServiceRunning('agent')
  const loadProjects = useChatData((s) => s.loadProjects)
  const loadModels = useChatData((s) => s.loadModels)

  useEffect(() => {
    if (backendUp) loadProjects().catch(() => {})
  }, [backendUp, loadProjects])

  useEffect(() => {
    if (backendUp && agentUp) loadModels().catch(() => {})
  }, [backendUp, agentUp, loadModels])

  const ready = Boolean(state && backendUp && agentUp)

  return (
    <section className="flex h-full min-w-0 flex-col bg-panel">
      <ProjectChangesSync enabled={ready} />
      {ready && state ? (
        <ChatRuntimeProvider key={`${state.agentUrl}|${state.uiToken}`} agentUrl={state.agentUrl} token={state.uiToken}>
          <ChatBody />
        </ChatRuntimeProvider>
      ) : (
        <>
          <header className="drag flex h-10 shrink-0 items-center border-b px-4">
            <span className="text-[13px] font-medium">Chat</span>
          </header>
          <ServicesGate />
        </>
      )}
    </section>
  )
}
