import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, CircleAlert, CircleCheck, Loader2, MessageSquare, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, Segmented } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { useChatData } from '@/features/chat/chat-store'
import { backendApi } from '@/lib/services'
import type { Job, JobKind, JobRun } from '@/lib/types'
import { cn } from '@/lib/utils'
import { SectionHeader } from './section-header'

const SCHEDULE_PRESETS = [
  { label: 'Every 15 min', value: '*/15 * * * *' },
  { label: 'Hourly', value: '0 * * * *' },
  { label: 'Daily 9:00', value: '0 9 * * *' },
  { label: 'Weekdays 9:00', value: '0 9 * * 1-5' },
  { label: 'Mondays 8:00', value: '0 8 * * 1' }
]

const KIND_LABELS: Record<JobKind, string> = { agent: 'Agent prompt', python: 'Python script', shell: 'Shell command', http: 'HTTP request' }

interface Draft {
  name: string
  schedule: string
  kind: JobKind
  projectId: string
  prompt: string
  code: string
  command: string
  method: string
  url: string
  body: string
  enabled: boolean
}

const EMPTY: Draft = { name: '', schedule: '0 9 * * *', kind: 'agent', projectId: '', prompt: '', code: '', command: '', method: 'GET', url: '', body: '', enabled: true }

function fmt(ts: string | null): string {
  return ts ? new Date(ts).toLocaleString() : '—'
}

function useCronPreview(schedule: string) {
  const [preview, setPreview] = useState<{ valid: boolean; description?: string; next?: string[]; error?: string } | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!schedule.trim()) return setPreview(null)
      backendApi<typeof preview>('/cron/preview', { method: 'POST', body: { schedule } })
        .then(setPreview)
        .catch(() => setPreview(null))
    }, 250)
    return () => clearTimeout(timer)
  }, [schedule])
  return preview
}

function JobForm({ open, job, onOpenChange, onSaved }: { open: boolean; job: Job | null; onOpenChange(open: boolean): void; onSaved(): void }) {
  const projects = useChatData((s) => s.projects)
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const preview = useCronPreview(draft.schedule)
  const set = (patch: Partial<Draft>): void => setDraft((d) => ({ ...d, ...patch }))

  useEffect(() => {
    if (!open) return
    setError(null)
    if (!job) return setDraft(EMPTY)
    const p = job.payload as Record<string, string>
    setDraft({
      name: job.name,
      schedule: job.schedule,
      kind: job.kind,
      projectId: job.project_id ?? '',
      prompt: p.prompt ?? '',
      code: p.code ?? '',
      command: p.command ?? '',
      method: p.method ?? 'GET',
      url: p.url ?? '',
      body: p.body ?? '',
      enabled: job.enabled
    })
  }, [open, job])

  const save = async (): Promise<void> => {
    const payload =
      draft.kind === 'agent'
        ? { prompt: draft.prompt, ...(job?.payload.provider_id ? { provider_id: job.payload.provider_id, model_id: job.payload.model_id } : {}) }
        : draft.kind === 'python'
          ? { code: draft.code }
          : draft.kind === 'shell'
            ? { command: draft.command }
            : { method: draft.method, url: draft.url, body: draft.body || undefined }
    const body = { name: draft.name.trim(), schedule: draft.schedule.trim(), kind: draft.kind, payload, project_id: draft.projectId || null, enabled: draft.enabled }
    try {
      if (job) await backendApi(`/jobs/${job.id}`, { method: 'PATCH', body })
      else await backendApi('/jobs', { method: 'POST', body })
      onSaved()
      onOpenChange(false)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100vh-48px)] w-[min(620px,calc(100vw-48px))] flex-col gap-4 overflow-y-auto">
        <DialogTitle className="text-base">{job ? 'Edit automation' : 'New automation'}</DialogTitle>
        <Field label="Name">
          <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="Morning news digest" />
        </Field>
        <Field
          label="Schedule (cron, local time)"
          hint={
            preview ? (
              preview.valid ? (
                <>
                  {preview.description} · next: {preview.next?.slice(0, 3).map((t) => new Date(t).toLocaleString()).join(', ')}
                </>
              ) : (
                <span className="text-destructive">{preview.error}</span>
              )
            ) : (
              'minute hour day-of-month month day-of-week (an optional leading seconds field is allowed)'
            )
          }
        >
          <Input value={draft.schedule} onChange={(e) => set({ schedule: e.target.value })} className="font-mono" spellCheck={false} />
          <div className="flex flex-wrap gap-1">
            {SCHEDULE_PRESETS.map((p) => (
              <button key={p.value} type="button" onClick={() => set({ schedule: p.value })} className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground hover:text-foreground">
                {p.label}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Type">
          <Segmented value={draft.kind} onChange={(kind) => set({ kind })} options={(Object.keys(KIND_LABELS) as JobKind[]).map((k) => ({ value: k, label: KIND_LABELS[k] }))} />
        </Field>
        {draft.kind !== 'http' && (
          <Field label="Project" hint={draft.kind === 'agent' ? 'The agent gets file and shell tools for this folder.' : 'Runs in this folder.'}>
            <select value={draft.projectId} onChange={(e) => set({ projectId: e.target.value })} className="h-8 rounded-md border bg-background px-2 text-[13px] outline-none focus:border-ring">
              <option value="">No project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {draft.kind === 'agent' && (
          <Field label="Prompt" hint="Runs as a durable workflow agent with all tools auto-approved. Each run creates a chat you can open.">
            <Textarea value={draft.prompt} onChange={(e) => set({ prompt: e.target.value })} rows={4} placeholder="Open news.ycombinator.com, read the top 10 stories and summarize them." />
          </Field>
        )}
        {draft.kind === 'python' && (
          <Field label="Python code">
            <Textarea value={draft.code} onChange={(e) => set({ code: e.target.value })} rows={6} className="font-mono text-xs" spellCheck={false} placeholder="print('hello')" />
          </Field>
        )}
        {draft.kind === 'shell' && (
          <Field label="Command" hint="PowerShell on Windows, sh elsewhere.">
            <Textarea value={draft.command} onChange={(e) => set({ command: e.target.value })} rows={3} className="font-mono text-xs" spellCheck={false} />
          </Field>
        )}
        {draft.kind === 'http' && (
          <>
            <div className="flex gap-2">
              <Field label="Method" className="w-28">
                <select value={draft.method} onChange={(e) => set({ method: e.target.value })} className="h-8 rounded-md border bg-background px-2 text-[13px] outline-none">
                  {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </Field>
              <Field label="URL" className="flex-1">
                <Input value={draft.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…" spellCheck={false} />
              </Field>
            </div>
            <Field label="Body (optional)">
              <Textarea value={draft.body} onChange={(e) => set({ body: e.target.value })} rows={3} className="font-mono text-xs" spellCheck={false} />
            </Field>
          </>
        )}
        <label className="flex items-center gap-3 text-[13px]">
          <Switch checked={draft.enabled} onCheckedChange={(enabled) => set({ enabled })} aria-label="Enabled" /> Enabled
        </label>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="brand" onClick={() => void save()} disabled={!draft.name.trim() || !preview?.valid}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function JobRuns({ jobId, refreshKey }: { jobId: string; refreshKey: number }) {
  const [runs, setRuns] = useState<JobRun[] | null>(null)
  const [openRun, setOpenRun] = useState<string | null>(null)
  const openThread = useChatData((s) => s.openThread)

  useEffect(() => {
    let alive = true
    const load = (): void => {
      backendApi<JobRun[]>(`/jobs/${jobId}/runs?limit=20`).then((r) => alive && setRuns(r)).catch(() => {})
    }
    load()
    const timer = setInterval(load, 3000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [jobId, refreshKey])

  if (!runs) return <Loader2 className="m-3 size-4 animate-spin text-muted-foreground" />
  if (!runs.length) return <p className="px-4 py-3 text-[11px] text-muted-foreground">No runs yet.</p>
  return (
    <div className="divide-y border-t">
      {runs.map((r) => (
        <div key={r.id} className="px-4 py-2 text-xs">
          <button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setOpenRun(openRun === r.id ? null : r.id)}>
            {r.status === 'running' ? (
              <Loader2 className="size-3.5 animate-spin text-amber-400" />
            ) : r.status === 'succeeded' ? (
              <CircleCheck className="size-3.5 text-emerald-400" />
            ) : (
              <CircleAlert className="size-3.5 text-destructive" />
            )}
            <span>{fmt(r.started_at)}</span>
            <span className="text-muted-foreground">· {r.trigger}</span>
            {r.error && <span className="truncate text-destructive">· {r.error}</span>}
            {r.thread_id && (
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto h-6"
                onClick={(e) => {
                  e.stopPropagation()
                  openThread(r.thread_id!)
                }}
              >
                <MessageSquare /> Open chat
              </Button>
            )}
          </button>
          {openRun === r.id && r.output && <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-background p-2 font-mono text-[11px] whitespace-pre-wrap text-muted-foreground select-text">{r.output}</pre>}
        </div>
      ))}
    </div>
  )
}

export function AutomationsSection() {
  const [jobs, setJobs] = useState<Job[]>([])
  const [editing, setEditing] = useState<Job | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const projects = useChatData((s) => s.projects)

  const load = useCallback(async () => {
    setJobs(await backendApi<Job[]>('/jobs'))
  }, [])

  useEffect(() => {
    load().catch(() => {})
    const timer = setInterval(() => load().catch(() => {}), 5000)
    return () => clearInterval(timer)
  }, [load])

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="Automations"
        description="Cron jobs run by the Rust scheduler, even while you work in other chats: agent prompts (durable workflow runs), Python scripts, shell commands or HTTP requests. You can also ask the assistant to schedule something."
        action={
          <Button
            variant="brand"
            onClick={() => {
              setEditing(null)
              setFormOpen(true)
            }}
          >
            <Plus /> New automation
          </Button>
        }
      />
      {jobs.length === 0 && <div className="rounded-xl border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">No automations yet.</div>}
      {jobs.map((j) => (
        <div key={j.id} className="rounded-xl border bg-background/40">
          <div className="flex items-start gap-3 p-4">
            <button type="button" onClick={() => setExpanded(expanded === j.id ? null : j.id)} className="mt-0.5 grid size-5 place-items-center rounded hover:bg-accent" aria-label="Show runs">
              <ChevronRight className={cn('size-3.5 transition-transform', expanded === j.id && 'rotate-90')} />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold">{j.name}</span>
                <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase">{KIND_LABELS[j.kind]}</span>
                {j.last_status && (
                  <span className={cn('text-[11px]', j.last_status === 'succeeded' ? 'text-emerald-400' : j.last_status === 'failed' ? 'text-destructive' : 'text-amber-400')}>{j.last_status}</span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
                <code className="font-mono">{j.schedule}</code>
                <span>next: {j.enabled ? fmt(j.next_run_at) : 'paused'}</span>
                <span>last: {fmt(j.last_run_at)}</span>
                {j.project_id && <span>project: {projects.find((p) => p.id === j.project_id)?.name ?? '?'}</span>}
              </div>
            </div>
            <Switch
              checked={j.enabled}
              onCheckedChange={async (enabled) => {
                await backendApi(`/jobs/${j.id}`, { method: 'PATCH', body: { enabled } })
                await load()
              }}
              aria-label="Enabled"
            />
          </div>
          <div className="flex gap-1 px-3 pb-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                await backendApi(`/jobs/${j.id}/run`, { method: 'POST' })
                setExpanded(j.id)
                setRefreshKey((k) => k + 1)
                await load()
              }}
            >
              <Play /> Run now
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setEditing(j)
                setFormOpen(true)
              }}
            >
              <Pencil /> Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={async () => {
                await backendApi(`/jobs/${j.id}`, { method: 'DELETE' })
                await load()
              }}
            >
              <Trash2 /> Delete
            </Button>
          </div>
          {expanded === j.id && <JobRuns jobId={j.id} refreshKey={refreshKey} />}
        </div>
      ))}
      <JobForm open={formOpen} job={editing} onOpenChange={setFormOpen} onSaved={() => void load()} />
    </div>
  )
}
