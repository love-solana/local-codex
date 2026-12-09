import { useEffect, useState } from 'react'
import { CalendarClock, ChevronDown, Loader2, Pause, Play, ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { backendApi, ApiError } from '@/lib/services'
import type { Job } from '@/lib/types'
import { useChatData } from '@/features/chat/chat-store'
import { JobRuns } from '@/features/settings/automations-section'

/** Live view state lives only in React and is never appended to chat history. */
export function ScheduleCard({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<Job | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleted, setDeleted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(true)
  useEffect(() => {
    let alive = true
    const load = () => backendApi<Job>(`/jobs/${jobId}`).then((value) => { if (alive) { setJob(value); setError(null) } }).catch((e) => { if (alive) { if (e instanceof ApiError && e.status === 404) setDeleted(true); else setError((e as Error).message) } })
    void load()
    const timer = setInterval(() => void load(), 5000)
    return () => { alive = false; clearInterval(timer) }
  }, [jobId])
  const toggle = async () => {
    if (!job) return
    setBusy(true)
    try { setJob(await backendApi<Job>(`/jobs/${jobId}`, { method: 'PATCH', body: { enabled: !job.enabled } })); setError(null) }
    catch (e) { setError((e as Error).message) }
    finally { setBusy(false) }
  }
  if (deleted) return <p className="my-3 rounded-xl border p-4 text-xs text-muted-foreground">This scheduled task was deleted.</p>
  return <section aria-label="Scheduled task" className="my-3 overflow-hidden rounded-2xl border border-sky-500/20 bg-gradient-to-br from-sky-500/5 to-background shadow-sm">
    <div className="flex items-start gap-3 p-4"><div className="grid size-9 shrink-0 place-items-center rounded-xl border bg-background"><CalendarClock className="size-4 text-sky-400" /></div><div className="min-w-0 flex-1"><div className="text-[10px] font-semibold tracking-widest text-muted-foreground uppercase">Scheduled task</div><h3 className="mt-1 text-sm font-semibold">{job?.name ?? 'Loading schedule…'}</h3>{job && <><p className="mt-1 text-xs text-muted-foreground">{job.enabled && job.next_run_at ? `Next · ${new Date(job.next_run_at).toLocaleString()}` : job.schedule.startsWith('@') && job.last_run_at ? 'Finished' : 'Paused'} · {job.timezone}</p><p className="mt-1 text-xs text-muted-foreground">{['agent','workflow'].includes(job.kind) ? 'AI agent' : 'Actions only · no model calls'}{job.last_status ? ` · ${job.last_status}` : ''}</p></>}</div></div>
    {error && <p role="alert" className="px-4 pb-3 text-xs text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-1 border-t px-3 py-2"><Button size="sm" variant="ghost" disabled={!job || busy} onClick={() => void toggle()}>{busy ? <Loader2 className="animate-spin" /> : job?.enabled ? <Pause /> : <Play />}{job?.enabled ? 'Pause' : 'Resume'}</Button><Button size="sm" variant="ghost" onClick={() => setExpanded(!expanded)}><ChevronDown />{expanded ? 'Hide runs' : 'View runs'}</Button><Button size="sm" variant="ghost" className="ml-auto" onClick={() => useChatData.getState().setScheduledOpen(true)}>Manage<ArrowUpRight /></Button></div>
    {expanded && <JobRuns jobId={jobId} refreshKey={0} pageSize={3} taskName={job?.name} />}
  </section>
}
