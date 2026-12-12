import { useEffect, useState, type ReactNode } from 'react'
import { CalendarClock, Check, ChevronRight, CircleAlert, Clock3, ListChecks, Loader2 } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { getToolPresentation } from '@/components/assistant-ui/elements/tool-presentation'
import { toolDetailsComponent, toolResultFailed } from '@/features/chat/tool-details'
import { GenericToolDetails } from '@/features/chat/generic-tool-details'
import type { JobRun } from '@/lib/types'

const printable = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2)
const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' })
const statusLabel = (status: string) => status === 'succeeded' ? 'Completed' : status === 'running' ? 'In progress' : "Couldn't finish"

export function RunStatus({ status }: { status: string }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${status === 'succeeded' ? 'bg-emerald-500/10 text-emerald-500' : status === 'running' ? 'bg-sky-500/10 text-sky-500' : 'bg-destructive/10 text-destructive'}`}>
    {status === 'succeeded' ? <Check className="size-3.5"/> : status === 'running' ? <Loader2 className="size-3.5 animate-spin"/> : <CircleAlert className="size-3.5"/>}{statusLabel(status)}
  </span>
}

function elapsed(run: JobRun): string | null {
  if(!run.finished_at)return null
  const seconds=Math.round((Date.parse(run.finished_at)-Date.parse(run.started_at))/1000)
  if(!Number.isFinite(seconds) || seconds<0)return null
  return seconds<1 ? 'Under a second' : seconds<60 ? `${seconds} sec` : `${Math.floor(seconds/60)} min${seconds%60 ? ` ${seconds%60} sec` : ''}`
}

function Step({ name, args = {}, status, children }: { name: string; args?: Record<string,unknown>; status: string; children: ReactNode }) {
  const presentation=getToolPresentation(name,args)
  const Icon=presentation.icon
  let subject: string | undefined
  if(typeof args.url==='string') {try{subject=new URL(args.url).hostname}catch{/* Details retain the original address. */}}
  if(['read_file','write_file','edit_file'].includes(name) && typeof args.path==='string')subject=args.path.split(/[\\/]/).at(-1)
  const title=status==='succeeded' ? presentation.complete : status==='running' ? presentation.running : presentation.title
  const isRunning = status === 'running'
  return <details className="group/step min-w-0">
    <summary className={`flex cursor-pointer list-none items-center gap-3 rounded-lg px-2.5 py-2.5 text-sm transition-colors [&::-webkit-details-marker]:hidden ${isRunning ? 'step-running-card my-1' : 'hover:bg-muted/40'}`}>
      <span className={`relative z-10 grid size-7 shrink-0 place-items-center overflow-hidden rounded-full ${isRunning ? 'bg-foreground/10 text-foreground' : status==='failed' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground'}`}><Icon className={`size-3.5 ${isRunning && name === 'browser_click' ? 'icon-click-wander' : ''}`}/></span>
      <span className="relative z-10 min-w-0 flex-1"><span className={`block ${isRunning ? 'font-medium step-running-shimmer' : ''}`}>{title}</span>{subject && <span className="block truncate text-xs text-muted-foreground">{subject}</span>}</span>
      {status==='succeeded' ? <Check className="size-3.5 shrink-0 text-emerald-500"/> : isRunning ? <Loader2 className="relative z-10 size-3.5 shrink-0 animate-spin text-muted-foreground"/> : <span className="text-xs text-destructive">Not completed</span>}
      <ChevronRight className="relative z-10 size-3.5 shrink-0 text-muted-foreground transition-transform group-open/step:rotate-90"/>
    </summary>
    <div className="ms-5 mb-2 min-w-0 border-s ps-5"><details className="rounded-lg bg-muted/20 p-3"><summary className="cursor-pointer text-xs text-muted-foreground">Technical details</summary><div className="mt-3 min-w-0">{children}</div></details></div>
  </details>
}

/** Display saved results faithfully; this view never asks a model to rewrite them. */
export function RunResult({ run }: { run: JobRun }) {
  const display=run.details?.display
  const rows=display?.format==='table' && Array.isArray(display.value) ? display.value.slice(0,200) : null
  const columns=rows ? [...new Set(rows.flatMap(r=>r && typeof r==='object' ? Object.keys(r) : ['value']))].slice(0,30) : []
  const parts=(run.details?.parts ?? []).filter(raw=>{
    const type=(raw as {type?:string}).type
    return type?.startsWith('tool-') || type==='dynamic-tool'
  }) as {type:string;toolName?:string;input?:Record<string,unknown>;output?:unknown;errorText?:string;state?:string}[]
  const steps=run.details?.steps ?? []
  const duration=elapsed(run)
  const [activityOpen, setActivityOpen] = useState(run.status === 'running')
  useEffect(() => { if (run.status === 'running') setActivityOpen(true) }, [run.id, run.status])
  return <div className="min-w-0 space-y-5 font-normal">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b pb-4 text-xs text-muted-foreground">
      <RunStatus status={run.status}/><span className="flex items-center gap-1.5"><CalendarClock className="size-3.5"/>{date(run.started_at)}</span>
      {duration && <span className="flex items-center gap-1.5"><Clock3 className="size-3.5"/>{duration}</span>}
      <span>{run.trigger==='manual' ? 'Started by you' : 'Scheduled automatically'}</span>
    </div>
    {run.error && <section aria-label="Run problem" className="rounded-xl border border-destructive/20 bg-destructive/5 p-4"><p className="text-sm font-medium">This run could not be completed</p><p className="mt-1.5 text-sm leading-6 text-muted-foreground">{parts.length+steps.length ? 'You can review the available steps below.' : 'Open the error details for more information.'}</p><details className="mt-3 text-xs"><summary className="cursor-pointer text-destructive">Error details</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{run.error}</pre></details></section>}
    <section aria-label="Result summary" className="min-w-0 rounded-xl border bg-background/40 p-4 sm:p-5">
      <h3 className="mb-3 text-xs font-medium tracking-wide text-muted-foreground">{display?.title || 'Result'}</h3>
      {rows ? <div className="max-h-96 overflow-auto rounded-lg border"><table className="w-full text-start text-sm"><thead className="sticky top-0 bg-muted"><tr>{columns.map(c=><th key={c} className="px-3 py-2 text-start font-medium">{c.replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('_',' ')}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i} className="border-t">{columns.map(c=><td key={c} className="max-w-72 px-3 py-2.5 break-words">{printable(r && typeof r==='object' ? r[c] : r)}</td>)}</tr>)}</tbody></table>{display && (display.totalRows ?? 0)>200 && <p className="p-3 text-xs text-muted-foreground">Showing 200 of {display.totalRows} rows.</p>}</div>
        : run.output ? <div dir="auto" className="min-w-0 text-sm leading-7 break-words [&_p]:my-3 [&_p]:whitespace-pre-line [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_h1]:mt-5 [&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-4 [&_h3]:mb-2 [&_h3]:font-semibold [&_ul]:my-3 [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:ps-5 [&_li]:my-1 [&_a]:text-sky-500 [&_a]:underline [&_a]:underline-offset-2 [&_strong]:font-semibold [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:text-xs [&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_table]:w-full [&_th]:border-b [&_th]:p-2 [&_th]:text-start [&_td]:border-b [&_td]:p-2">
          {run.details?.mode==='AIAgent' ? <ReactMarkdown remarkPlugins={[remarkGfm]} components={{table:({children})=><div className="overflow-x-auto"><table>{children}</table></div>}}>{run.output}</ReactMarkdown> : display?.format==='json' ? <details><summary className="cursor-pointer text-muted-foreground">View saved data</summary><pre className="mt-3 max-h-80 overflow-auto text-xs whitespace-pre-wrap">{run.output}</pre></details> : <p className="whitespace-pre-wrap">{run.output}</p>}
        </div> : <p className="text-sm leading-6 text-muted-foreground">{run.status==='running' ? 'Your task is still running. The result will appear here when it is ready.' : run.error ? 'No final result was produced.' : 'The task finished without a written result.'}</p>}
    </section>
    {(parts.length>0 || steps.length>0) && <details open={activityOpen} onToggle={(e) => setActivityOpen(e.currentTarget.open)} className="group/activity rounded-xl border px-4 py-1">
      <summary className="flex cursor-pointer list-none items-center gap-2 py-3 text-sm [&::-webkit-details-marker]:hidden"><ListChecks className="size-4 text-muted-foreground"/><span>What happened</span><span className="text-xs text-muted-foreground">{parts.length+steps.length} {parts.length+steps.length===1 ? 'step' : 'steps'}</span><ChevronRight className="ms-auto size-4 text-muted-foreground transition-transform group-open/activity:rotate-90"/></summary>
      <div className="space-y-0.5 border-t py-2">
        {steps.map(step=><Step key={step.id} name={step.tool} status={step.status}>{step.error ? <p className="text-xs text-destructive">{step.error}</p> : <GenericToolDetails result={step.output} running={step.status==='running'}/>}</Step>)}
        {parts.map((part,i)=>{
          const name=part.toolName ?? part.type.slice(5)
          const status=part.state==='output-error' || part.errorText || toolResultFailed(part.output) ? 'failed' : part.state==='output-available' ? 'succeeded' : run.status==='running' ? 'running' : 'interrupted'
          const Details=toolDetailsComponent(name)
          return <Step key={i} name={name} args={part.input} status={status}>{Details ? <Details args={part.input ?? {}} result={part.output ?? part.errorText} running={status==='running'}/> : <GenericToolDetails result={part.output ?? part.errorText} running={status==='running'}/>}</Step>
        })}
      </div>
    </details>}
  </div>
}
