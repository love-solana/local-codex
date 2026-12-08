import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Eye, EyeOff, Send, Trash2, X } from 'lucide-react'
import type { AnnotationRect, BrowserPointTarget } from '@shared/browser-annotations'
import { useOverlay } from '@/features/workspace/use-overlay'
import { usePxp } from './pxp-store'
import { useWorkspace } from '@/features/workspace/store'

const boundsStyle = (rect: AnnotationRect) => ({ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` })
const point = (event: PointerEvent<HTMLDivElement>) => {
  const r = event.currentTarget.getBoundingClientRect()
  return { x: Math.min(1, Math.max(0, (event.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (event.clientY - r.top) / r.height)) }
}
export function PxpOverlay() {
  const { picking, chat, drafts, busy, error, save, stop } = usePxp()
  const [hover, setHover] = useState<BrowserPointTarget | null>(null)
  const [selected, setSelected] = useState<BrowserPointTarget | null>(null)
  const [drag, setDrag] = useState<AnnotationRect | null>(null)
  const [comment, setComment] = useState('')
  const [markers, setMarkers] = useState(true)
  const start = useRef<{ x: number; y: number } | null>(null)
  const sequence = useRef(0)
  const lastMove = useRef(0)
  useOverlay(Boolean(picking))
  useEffect(() => { ++sequence.current; start.current = null; setHover(null); setSelected(null); setDrag(null); setComment('') }, [picking])
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') { if (selected) { setSelected(null); setComment('') } else stop() } }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [stop, selected])
  useEffect(() => () => { usePxp.getState().stop() }, [])
  useEffect(() => {
    if (!picking) return
    return useWorkspace.subscribe((state) => {
      const tab = state.browser.tabs.find((tab) => tab.id === picking.tabId)
      if (state.activeId !== picking.tabId || !tab || tab.url !== picking.url || tab.loading) stop()
    })
  }, [picking, stop])
  if (!picking) return null
  const annotations = (drafts[chat] ?? []).filter((item) => item.tabId === picking.tabId && item.target.url === picking.url)
  const inspect = async (p: { x: number; y: number }) => window.desktop.browser.inspectPoint(picking.tabId, p.x, p.y, picking.url)
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (selected || busy) return
    const p = point(event)
    if (start.current) {
      setDrag({ x: Math.min(start.current.x, p.x), y: Math.min(start.current.y, p.y), width: Math.abs(start.current.x - p.x), height: Math.abs(start.current.y - p.y) })
      return
    }
    if (Date.now() - lastMove.current < 50) return
    lastMove.current = Date.now()
    const current = ++sequence.current
    void inspect(p).then((target) => { if (sequence.current === current) setHover(target) }).catch(() => {})
  }
  const select = async (event: PointerEvent<HTMLDivElement>) => {
    if (selected || busy || !start.current) return
    const p = point(event), origin = start.current
    start.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
    ++sequence.current
    try {
      const target = await inspect({ x: (p.x + origin.x) / 2, y: (p.y + origin.y) / 2 })
      const area = Math.abs(p.x - origin.x) > .01 || Math.abs(p.y - origin.y) > .01
      if (!target) { usePxp.setState({ error: 'The page changed. Close annotation mode and select it again.' }); return }
      setSelected(area ? { ...target, tag: 'area', text: 'Selected page area', selector: '', path: '', rect: { x: Math.min(origin.x, p.x), y: Math.min(origin.y, p.y), width: Math.abs(p.x - origin.x), height: Math.abs(p.y - origin.y) } } : target)
      setHover(null); setDrag(null)
    } catch { usePxp.setState({ error: 'Could not inspect that item. Try selecting another area.' }) }
  }
  const submit = async () => { await save(selected!, comment); if (!usePxp.getState().error) { setSelected(null); setComment('') } }
  const rect = selected?.rect ?? drag ?? hover?.rect
  return <div data-slot="pxp-overlay" className="absolute inset-0 z-10 overflow-hidden bg-background">
    <div data-slot="pxp-stage" className="absolute inset-0 touch-none select-none" style={{ cursor: selected ? 'default' : 'crosshair' }} onPointerMove={move} onPointerDown={(event) => { if (selected || busy || event.button !== 0) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); start.current = point(event) }} onPointerUp={(event) => { void select(event) }} onPointerCancel={() => { start.current = null; setDrag(null) }}>
      <img src={picking.image} alt="Page being annotated" draggable={false} className="pointer-events-none absolute inset-0 size-full" />
      {markers && annotations.map((item) => <div key={item.id} className="pointer-events-none absolute border-2 border-blue-500" style={boundsStyle(item.target.rect)}><span className="absolute -top-3 left-1 flex size-6 items-center justify-center rounded-full bg-blue-500 text-xs text-white">{item.number}</span></div>)}
      {rect && <div className="pointer-events-none absolute border-2 border-blue-500 bg-blue-500/10" style={boundsStyle(rect)} />}
    </div>
    {!selected && <div className="pointer-events-none absolute left-1/2 top-3 w-max max-w-[95%] -translate-x-1/2 rounded-full bg-background/95 px-3 py-1.5 text-center text-xs shadow">Click an item or drag an area · Esc to finish</div>}
    {selected && <form data-slot="pxp-comment-editor" className="absolute bottom-16 left-3 right-3 mx-auto max-w-sm rounded-xl border bg-popover p-3 text-popover-foreground shadow-xl" onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground"><span className="rounded border px-1.5 py-0.5 font-mono">{selected.tag}</span><span className="min-w-0 flex-1 truncate">{selected.text}</span><button type="button" aria-label="Cancel comment" onClick={() => { setSelected(null); setComment('') }}><X className="size-4" /></button></div>
      <textarea autoFocus aria-label="Comment on selected item" placeholder="What should the agent know or change?" value={comment} maxLength={5000} onChange={(event) => setComment(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (comment.trim() && !busy) void submit() } }} className="min-h-20 w-full resize-none rounded-md border bg-background p-2 text-sm outline-none focus:border-blue-500" />
      <div className="mt-2 flex items-center justify-between gap-2"><span className="text-[11px] text-muted-foreground">Ctrl+Enter to save</span><button disabled={!comment.trim() || busy} className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground disabled:opacity-40">{busy ? 'Saving…' : 'Save comment'}</button></div>
    </form>}
    {error && <p role="alert" className="absolute inset-x-3 top-12 rounded-lg border bg-background p-2 text-xs text-destructive">{error}</p>}
    <div data-slot="pxp-controls" className="absolute bottom-3 left-1/2 flex max-w-[96%] -translate-x-1/2 items-center gap-1 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-xl">
      <span className="whitespace-nowrap px-2 text-xs">Annotating · {(drafts[chat] ?? []).length}</span>
      <button type="button" aria-label={markers ? 'Hide markers' : 'Show markers'} className="rounded p-1.5 hover:bg-accent" onClick={() => setMarkers(!markers)}>{markers ? <Eye className="size-4" /> : <EyeOff className="size-4" />}</button>
      <button type="button" aria-label="Clear annotations" disabled={busy} className="rounded p-1.5 hover:bg-accent disabled:opacity-40" onClick={() => window.dispatchEvent(new Event('pxp-clear'))}><Trash2 className="size-4" /></button>
      <button type="button" disabled={busy || !(drafts[chat]?.length)} className="flex items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-xs text-primary-foreground disabled:opacity-40" onClick={() => window.dispatchEvent(new Event('pxp-send'))}><Send className="size-3" />Send</button>
      <button type="button" aria-label="Finish annotating" className="rounded p-1.5 hover:bg-accent" onClick={stop}><X className="size-4" /></button>
    </div>
  </div>
}
