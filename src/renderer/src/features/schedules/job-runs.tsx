import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { RunResult } from './run-result'
import { backendApi } from '@/lib/services'
import type { JobRun } from '@/lib/types'

type Cursor = { before: string; before_id: string }
type Page = { items: JobRun[]; total: number; nextCursor: Cursor | null }
const Status = ({ value }: { value: string }) => value === 'running' ? <Loader2 className="size-3.5 shrink-0 animate-spin text-amber-400" /> : value === 'succeeded' ? <CircleCheck className="size-3.5 shrink-0 text-emerald-400" /> : <CircleAlert className="size-3.5 shrink-0 text-destructive" />
/** Keyset pages stay bounded even after years of minute-by-minute runs. */
export function JobRuns({ jobId, refreshKey, pageSize = 5, taskName }: { jobId: string; refreshKey: number; pageSize?: number; taskName?: string }) {
  const [page,setPage] = useState<Page | null>(null)
  const [cursors,setCursors] = useState<(Cursor | null)[]>([null])
  const [error,setError] = useState<string | null>(null)
  const [selected,setSelected] = useState<string | null>(null)
  const [result,setResult] = useState<JobRun | null>(null)
  const [detailError,setDetailError] = useState<string | null>(null)
  const cursor = cursors.at(-1)
  useEffect(() => { setCursors([null]); setSelected(null) },[jobId,refreshKey])
  useEffect(() => {
    let alive=true
    const load = () => backendApi<Page>(`/jobs/${jobId}/history?limit=${pageSize}${cursor ? `&${new URLSearchParams(cursor)}` : ''}`).then(p => { if(alive){setPage(p);setError(null)} }).catch(e => {if(alive)setError(e.message)})
    void load(); const timer=setInterval(() => void load(),5000)
    return () => {alive=false;clearInterval(timer)}
  },[jobId,cursor,pageSize,refreshKey])
  useEffect(() => {
    if(!selected) return
    let alive=true; setResult(null);setDetailError(null)
    const load=()=>backendApi<JobRun>(`/jobs/${jobId}/runs/${selected}`).then(r=>{if(alive){setResult(r);setDetailError(null);if(r.status !== 'running')clearInterval(timer)}}).catch(e=>{if(alive)setDetailError(e.message)})
    void load();const timer=setInterval(()=>void load(),1500)
    return()=>{alive=false;clearInterval(timer)}
  },[jobId,selected])
  return <div className="border-t border-border/60">
    {error && <p role="alert" className="p-3 text-xs text-destructive">{error}</p>}
    {!page ? <div className="flex items-center gap-2 px-4 py-3 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin"/>Loading runs…</div> : <>
      <div className="flex items-center justify-between bg-muted/15 px-4 py-1.5 text-[11px] font-medium text-muted-foreground"><span>{page.total.toLocaleString()} {page.total === 1 ? 'run' : 'runs'}</span><span>{cursors.length===1 ? 'Recent activity' : 'Earlier activity'}</span></div>
      {!page.items.length && <p className="px-4 py-3 text-xs text-muted-foreground">No runs yet.</p>}
      <div className="divide-y divide-border/50">{page.items.map(r=><button key={r.id} type="button" onClick={()=>setSelected(r.id)} className="group flex w-full min-w-0 items-center gap-2.5 px-4 py-2.5 text-left text-xs transition-colors hover:bg-muted/40"><Status value={r.status}/><span className="min-w-0 flex-1"><span className="block truncate font-medium text-foreground/90">{new Date(r.started_at).toLocaleString()}</span>{r.error && <span className="mt-0.5 block truncate text-[11px] text-destructive/90">{r.error}</span>}</span><span className="shrink-0 text-[11px] text-muted-foreground transition-colors group-hover:text-foreground">{r.status === 'running' ? 'Running' : 'View result'}</span><ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"/></button>)}</div>
      {(cursors.length>1 || page.nextCursor) && <div className="flex justify-between border-t border-border/60 bg-muted/15 px-3 py-1.5"><Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={cursors.length===1} onClick={()=>{setPage(null);setCursors(c=>c.slice(0,-1))}}><ChevronLeft className="size-3.5"/>Newer</Button><Button variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={!page.nextCursor} onClick={()=>{setPage(null);setCursors(c=>[...c,page.nextCursor])}}>Older<ChevronRight className="size-3.5"/></Button></div>}
    </>}
    <Dialog open={!!selected} onOpenChange={open=>{if(!open)setSelected(null)}}><DialogContent className="flex max-h-[85vh] w-[min(800px,calc(100vw-32px))] flex-col gap-4 overflow-y-auto p-4 sm:p-6"><div className="pe-6"><DialogTitle className="text-lg">Task result</DialogTitle>{taskName && <p className="mt-1 text-sm text-muted-foreground">{taskName}</p>}</div>{detailError ? <p role="alert" className="text-xs text-destructive">{detailError}</p> : result ? <RunResult run={result}/> : <Loader2 className="size-4 animate-spin"/>}</DialogContent></Dialog>
  </div>
}
