import { useEffect, useState } from 'react'
import { CalendarClock, ChevronDown, Clock, Globe, Loader2, Pause, Play, ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { backendApi, ApiError } from '@/lib/services'
import type { Job } from '@/lib/types'
import { cn } from '@/lib/utils'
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
  if (deleted) return <p className="my-3 rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-xs text-muted-foreground">This scheduled task was deleted.</p>

  const isFinishedOnce = Boolean(job && !job.enabled && job.schedule.startsWith('@') && job.last_run_at)
  const statusLabel = job ? (job.enabled ? 'Active' : isFinishedOnce ? 'Finished' : 'Paused') : null

  return (
    <section aria-label="Scheduled task" className="my-3 overflow-hidden rounded-xl border border-border/80 bg-card text-card-foreground shadow-sm">
      <div className="flex items-start gap-3 p-4">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border/70 bg-muted/50 text-foreground/80">
          <CalendarClock className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Scheduled task</span>
            {statusLabel && (
              <span className={cn(
                'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                job?.enabled
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-500'
                  : 'border-border/70 bg-muted/60 text-muted-foreground'
              )}>
                <span className={cn('size-1.5 rounded-full', job?.enabled ? 'bg-emerald-500' : 'bg-muted-foreground/60')} />
                {statusLabel}
              </span>
            )}
          </div>
          <h3 className="mt-1 truncate text-sm font-semibold tracking-tight text-foreground">{job?.name ?? 'Loading schedule…'}</h3>
          {job && (
            <div className="mt-2 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="size-3 shrink-0 text-muted-foreground/70" />
                  {job.enabled && job.next_run_at
                    ? `Next · ${new Date(job.next_run_at).toLocaleString()}`
                    : isFinishedOnce
                      ? 'One-time run completed'
                      : 'Paused'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Globe className="size-3 shrink-0 text-muted-foreground/70" />
                  {job.timezone}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="inline-flex items-center rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-medium text-foreground/80">
                  {['agent', 'workflow'].includes(job.kind) ? 'AI agent' : 'Actions only'}
                </span>
                {job.last_status && (
                  <span className={cn(
                    'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium',
                    job.last_status === 'succeeded'
                      ? 'bg-emerald-500/10 text-emerald-500'
                      : job.last_status === 'running'
                        ? 'bg-amber-500/10 text-amber-500'
                        : 'bg-destructive/10 text-destructive'
                  )}>
                    Last: {job.last_status}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-xs text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 bg-muted/20 px-3 py-2">
        <Button size="sm" variant="outline" className="h-7 gap-1.5 px-2.5 text-xs font-medium" disabled={!job || busy} onClick={() => void toggle()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : job?.enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          {job?.enabled ? 'Pause' : 'Resume'}
        </Button>
        <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2.5 text-xs text-muted-foreground hover:text-foreground" onClick={() => setExpanded(!expanded)}>
          <ChevronDown className={cn('size-3.5 transition-transform duration-200', expanded && 'rotate-180')} />
          {expanded ? 'Hide runs' : 'View runs'}
        </Button>
        <Button size="sm" variant="ghost" className="ml-auto h-7 gap-1 px-2.5 text-xs text-muted-foreground hover:text-foreground" onClick={() => useChatData.getState().setScheduledOpen(true)}>
          Manage
          <ArrowUpRight className="size-3.5" />
        </Button>
      </div>
      {expanded && <JobRuns jobId={jobId} refreshKey={0} pageSize={3} taskName={job?.name} />}
    </section>
  )
}
