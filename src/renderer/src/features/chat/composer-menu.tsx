import { useEffect, useRef, useState } from 'react'
import { ComposerPrimitive, useAuiState } from '@assistant-ui/react'
import { Popover } from '@base-ui/react/popover'
import { ArrowLeft, Check, ChevronRight, Loader2, Paperclip, Plug, Plus, Search, Settings2, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { backendApi } from '@/lib/services'
import type { McpServer } from '@/lib/types'
import { useOverlay } from '@/features/workspace/use-overlay'
import { useChatData } from './chat-store'
import { EMPTY_MCP_SELECTION, useMcpSelection } from './mcp-store'

const row = 'flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs outline-none hover:bg-accent focus-visible:bg-accent'

export function ComposerMenu() {
  const attachmentButton = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'main' | 'mcp' | 'access'>('main')
  const [query, setQuery] = useState('')
  const [servers, setServers] = useState<McpServer[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const item = useAuiState((s) => s.threads.threadItems.find((t) => t.id === s.threads.mainThreadId))
  const chat = item?.remoteId ?? item?.id ?? 'draft'
  const selection = useMcpSelection((s) => s.chats[chat] ?? EMPTY_MCP_SELECTION)
  const update = useMcpSelection((s) => s.update)
  const openSettings = useChatData((s) => s.openSettings)
  useOverlay(open)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    setError(false)
    backendApi<McpServer[]>('/mcp-servers').then((list) => {
      if (!cancelled) setServers(list)
    }).catch(() => { if (!cancelled) setError(true) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [open])

  const selected = servers.filter((s) => s.enabled && selection.serverIds.includes(s.id)).length
  return (
    <>
      {/* Keep the picker owner mounted while the menu closes and the native dialog is open. */}
      <ComposerPrimitive.AddAttachment ref={attachmentButton} hidden aria-hidden="true" tabIndex={-1} />
      <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); if (!next) { setView('main'); setQuery('') } }}>
        <Popover.Trigger render={<Button type="button" variant="ghost" size="icon" aria-label="Add attachments and MCPs" className="size-7 shrink-0 rounded-full text-muted-foreground" />}><Plus className="size-4" /></Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner side="top" align="start" sideOffset={8} className="z-50">
            <Popover.Popup className="w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border bg-popover p-1 text-popover-foreground shadow-xl outline-none">
              <Popover.Title className="sr-only">Composer options</Popover.Title>
              {view === 'main' ? <>
                <button type="button" className={row} onClick={() => { attachmentButton.current?.click(); setOpen(false) }}><Paperclip className="size-4" /> Upload or add files</button>
                <button type="button" className={row} onClick={() => setView('mcp')}><Plug className="size-4" /><span>MCPs</span><span className="ml-auto text-muted-foreground">{selected || ''}</span><ChevronRight className="size-3.5" /></button>
              </> : <>
                <button type="button" className={row} onClick={() => setView(view === 'access' ? 'mcp' : 'main')}><ArrowLeft className="size-3.5" />{view === 'access' ? 'Tool access' : 'MCPs'}<span className="ml-auto text-[10px] text-muted-foreground">This chat</span></button>
                {view === 'mcp' ? <>
                  <label className="m-1 flex items-center gap-2 rounded-md border px-2"><Search className="size-3.5 text-muted-foreground" /><input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search MCPs" aria-label="Search MCPs" className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none" /></label>
                  <div className="max-h-[min(18rem,40vh)] overflow-y-auto p-1" aria-label="MCP servers">
                    {loading ? <p role="status" className="flex items-center gap-2 p-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Loading MCPs…</p> : error ? <p role="alert" className="p-2 text-xs text-destructive">Could not load MCPs. Reopen to retry.</p> : <>
                      {servers.filter((s) => s.name.toLowerCase().includes(query.toLowerCase())).map((server) => <div key={server.id} className="flex min-h-10 items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent">
                        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted text-[10px] uppercase text-muted-foreground">{server.name.slice(0, 1)}</span>
                        <div className="min-w-0 flex-1"><div className="truncate text-xs" title={server.name}>{server.name}</div>{!server.enabled && <div className="text-[10px] text-muted-foreground">Disabled in settings</div>}</div>
                        <Switch aria-label={`Use ${server.name} in this chat`} checked={server.enabled && selection.serverIds.includes(server.id)} disabled={!server.enabled} onCheckedChange={(checked) => update(chat, { serverIds: checked ? [...selection.serverIds, server.id] : selection.serverIds.filter((id) => id !== server.id) })} />
                      </div>)}
                      {!servers.length && <p className="p-2 text-xs text-muted-foreground">No MCP servers configured. Add one in Manage MCPs.</p>}
                      {servers.length > 0 && !servers.some((s) => s.name.toLowerCase().includes(query.toLowerCase())) && <p className="p-2 text-xs text-muted-foreground">No MCPs match your search.</p>}
                    </>}
                  </div>
                  <div className="my-1 border-t" />
                  <button type="button" className={row} onClick={() => setView('access')}><SlidersHorizontal className="size-4" /><span>Tool access</span><span className="ml-auto text-[10px] text-muted-foreground">{selection.loading === 'on-demand' ? 'When needed' : 'Preloaded'}</span><ChevronRight className="size-3.5" /></button>
                  <button type="button" className={row} onClick={() => { setOpen(false); setView('main'); setQuery(''); openSettings('mcp') }}><Settings2 className="size-4" />Manage MCPs</button>
                </> : <div role="group" aria-label="Tool loading mode">
                  {([{ value: 'on-demand', title: 'Load tools when needed', description: 'Load selected MCP tool definitions only when requested, saving context.' }, { value: 'preload', title: 'Tools already loaded', description: 'Include every selected MCP’s tools with each request. Uses more context.' }] as const).map((option) => <button key={option.value} type="button" aria-pressed={selection.loading === option.value} className={`${row} items-start`} onClick={() => update(chat, { loading: option.value })}>
                    <div className="flex-1"><div>{option.title}</div><p className="mt-1 text-[11px] leading-4 text-muted-foreground">{option.description}</p></div>{selection.loading === option.value && <Check className="mt-0.5 size-4 shrink-0 text-brand" />}
                  </button>)}
                </div>}
              </>}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  )
}
