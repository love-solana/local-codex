import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { Check, Copy, ExternalLink, FileMinus2, FilePenLine, Loader2, XCircle } from 'lucide-react'
import { resultFileChanges, type FileChangeResult } from '@shared/tool-results'
import { useChanges } from '@/features/workspace/changes-store'
import { ChangeCounts } from '@/features/workspace/changes-panel'
import { cn } from '@/lib/utils'
import { Image } from '@/components/assistant-ui/elements/image'

export type ToolArgs = Record<string, unknown>
export interface ToolDetailsProps { args: ToolArgs; result: unknown; running: boolean }
export const objectValue = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
export const textValue = (value: unknown): string => value == null ? '' : typeof value === 'string' ? value : typeof value === 'object' ? '' : String(value)
export const basename = (value: unknown) => textValue(value).split(/[\\/]/).at(-1) || textValue(value)
export function isFileChange(value: unknown): value is FileChangeResult {
  const item = objectValue(value)
  return item.kind === 'file-change' && typeof item.path === 'string' && typeof item.projectPath === 'string' && Array.isArray(item.lines) && typeof item.added === 'number' && typeof item.removed === 'number'
}

export function toolResultFailed(result: unknown) {
  const item = objectValue(result)
  return Boolean(item.error || item.timedOut || item.timed_out || (item.kind === 'shell' && item.exitCode === null) || (typeof item.exitCode === 'number' && item.exitCode !== 0) || (typeof item.exit_code === 'number' && item.exit_code !== 0)) || (typeof result === 'string' && /\[exit code (?!0\])[^\]]+\]|^Failed to start:/.test(result))
}

export function activityLabel(toolName: string, args: ToolArgs, fallback: string, running: boolean, failed: boolean): string {
  if (toolName === 'run_command') return `${textValue(args.command) || (running ? 'Running command…' : 'Shell command')}`
  if (toolName === 'run_python' || toolName === 'read_files_by_python') return failed ? (toolName === 'read_files_by_python' ? 'Data analysis' : 'Python script') : fallback
  if (['read_file', 'write_file', 'edit_file'].includes(toolName)) return `${fallback} · ${basename(args.path)}`
  if (toolName === 'list_files') return `${running ? 'Exploring' : 'Explored'} ${textValue(args.path) || 'project files'}`
  if (toolName === 'search_files') return `${running ? 'Searching' : 'Searched'} for “${textValue(args.pattern)}”`
  if (toolName === 'browser_open' || toolName === 'web_fetch') return `${fallback} · ${textValue(args.url)}`
  if (toolName === 'browser_press_key') return `${fallback} · ${textValue(args.key)}`
  if (toolName === 'browser_history') return `${fallback} · ${textValue(args.action)}`
  if (toolName === 'schedule_task') return `${fallback} · ${textValue(args.name)}`
  return fallback
}

export function FileChangeActivity({ id, change }: { id: string; change: FileChangeResult }) {
  const remember = useChanges((s) => s.remember)
  const open = useChanges((s) => s.open)
  useEffect(() => { remember(id, change) }, [id, change, remember])
  const Icon = change.operation === 'deleted' ? FileMinus2 : FilePenLine
  return <button type="button" onClick={() => open(id, change)} title={`${change.projectPath}/${change.path}`} className="group flex min-w-0 max-w-full items-center gap-2 py-1.5 text-start text-sm text-muted-foreground hover:text-foreground">
    <Icon className="size-3.5 shrink-0" />
    <span className="shrink-0">{change.operation === 'created' ? 'Created' : change.operation === 'deleted' ? 'Deleted' : 'Edited'}</span>
    <span className="truncate underline decoration-muted-foreground/40 underline-offset-2">{basename(change.path)}</span>
    <ChangeCounts added={change.added} removed={change.removed} />
    <ExternalLink className="size-3 shrink-0 opacity-0 group-hover:opacity-60 group-focus-visible:opacity-60" />
  </button>
}

export function RecordedToolChanges({ result, toolCallId, direct = false }: { result: unknown; toolCallId: string; direct?: boolean }) {
  const changes = resultFileChanges(result).filter((change) => !direct || change.id !== objectValue(result).id)
  const warning = objectValue(result).trackingWarning
  return <>{changes.map((change, i) => <FileChangeActivity key={change.id ?? i} id={change.id ?? `${toolCallId}:${i}`} change={change} />)}{typeof warning === 'string' && <p role="status" className="py-1 text-xs text-amber-500">{warning}</p>}</>
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => { if (copied) { const timer = setTimeout(() => setCopied(false), 1800); return () => clearTimeout(timer) } return undefined }, [copied])
  return <button type="button" aria-label={copied ? 'Copied output' : error ? 'Copy failed, retry' : 'Copy output'} title={error ? 'Could not copy. Try again.' : 'Copy output'} className="rounded p-1 hover:bg-accent" onClick={() => { void navigator.clipboard.writeText(value).then(() => { setCopied(true); setError(false) }).catch(() => setError(true)) }}>{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}</button>
}

function Output({ children }: { children: ReactNode }) {
  return <pre dir="ltr" className="max-h-64 overflow-auto font-mono text-xs leading-5 break-words whitespace-pre-wrap [tab-size:2]">{children}</pre>
}

function Fields({ fields }: { fields: [string, unknown][] }) {
  return <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">{fields.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([name, value]) => <div className="contents" key={name}><dt className="text-muted-foreground">{name}</dt><dd className="min-w-0 break-words">{Array.isArray(value) ? value.map(textValue).join(', ') : textValue(value)}</dd></div>)}</dl>
}

// Browser results are rendered as readable fields/text, never escaped JSON.
function ReadableResult({ value }: { value: unknown }) {
  if (typeof value === 'string') return <Output>{value}</Output>
  if (Array.isArray(value)) return <div className="space-y-2">{value.map((item, i) => <ReadableResult key={i} value={item} />)}</div>
  const item = objectValue(value)
  if (value == null) return null
  if (!Object.keys(item).length) return <span className="text-xs">{textValue(value)}</span>
  return <div className="space-y-2">{Object.entries(item).filter(([key]) => !['data', 'kind', 'mediaType'].includes(key)).map(([key, child]) => <div key={key} className="text-xs"><span className="mr-2 text-muted-foreground">{key.replace(/[_-]/g, ' ')}:</span>{typeof child === 'object' && child !== null ? <div className="mt-1 border-s ps-3"><ReadableResult value={child} /></div> : <span className="whitespace-pre-wrap break-words">{textValue(child)}</span>}</div>)}</div>
}

export function ShellToolDetails({ args, result, running }: ToolDetailsProps) {
  const item = objectValue(result)
  const shell = textValue(item.shell || args.shell) || 'Shell'
  const command = textValue(args.command || item.command)
  const legacy = typeof result === 'string' ? result.replace(/\n?\[exit code [^\]]+\]$/, '') : ''
  const stdout = textValue(item.stdout) || legacy
  const stderr = textValue(item.stderr)
  const failed = toolResultFailed(result)
  const exitCode = item.exitCode ?? item.exit_code
  const status = running ? 'Running…' : item.timedOut || item.timed_out ? 'Timed out' : failed ? 'Failed' : result === undefined ? 'Waiting to run' : 'Success'
  return <section className="overflow-hidden rounded-xl border bg-muted/35" aria-label="Shell command">
    <header className="flex items-center justify-between gap-3 px-3 py-2 text-xs text-muted-foreground"><span className="capitalize">{shell === 'powershell' ? 'PowerShell' : shell === 'cmd' ? 'Command Prompt' : shell}</span><CopyButton value={`${command}\n${stdout}${stderr ? `\n${stderr}` : ''}`} /></header>
    <div className="space-y-3 px-3 pb-2"><Output><span className="select-none text-muted-foreground">$ </span>{command}</Output>{item.cwd ? <p className="truncate font-mono text-[10px] text-muted-foreground" title={textValue(item.cwd)}>{textValue(item.cwd)}</p> : null}
      {stdout && <Output>{stdout}</Output>}{stderr && <div className="text-foreground/85"><Output>{stderr}</Output></div>}{item.error ? <p className="text-xs text-destructive">{textValue(item.error)}</p> : null}
      {item.outputTruncated ? <p className="text-xs text-muted-foreground">Output truncated.</p> : null}
    </div>
    <footer className={cn('flex items-center justify-end gap-1.5 px-3 py-2 text-xs text-muted-foreground')}>
      {running ? <Loader2 className="size-3 animate-spin" /> : failed ? <XCircle className="size-3" /> : result !== undefined ? <Check className="size-3" /> : null}{status}{exitCode !== undefined && exitCode !== null && <span> · exit {textValue(exitCode)}</span>}{typeof item.durationMs === 'number' && <span> · {(item.durationMs / 1000).toFixed(1)}s</span>}
    </footer>
  </section>
}

export function PythonToolDetails(props: ToolDetailsProps) {
  return <div className="space-y-2"><p className="text-xs text-muted-foreground">Python</p><Output>{textValue(props.args.code)}</Output><ShellToolDetails {...props} args={{ ...props.args, command: '', shell: 'Python output' }} /></div>
}

export function FileReadDetails({ args, result }: ToolDetailsProps) {
  return <div className="space-y-2"><Fields fields={[[ 'File', args.path ], ['From line', args.offset], ['Line limit', args.limit]]} /><ReadableResult value={result} /></div>
}
export function FileListDetails({ args, result }: ToolDetailsProps) {
  return <div className="space-y-2"><Fields fields={[[ 'Folder', args.path || '.' ], ['Depth', args.depth]]} /><ReadableResult value={result} /></div>
}
export function FileSearchDetails({ args, result }: ToolDetailsProps) {
  return <div className="space-y-2"><Fields fields={[[ 'Search', args.pattern ], ['Files', args.glob]]} /><ReadableResult value={result} /></div>
}
export function FileWriteDetails({ args, result }: ToolDetailsProps) {
  return <div className="space-y-2"><Fields fields={[[ 'File', args.path ]]} />{isFileChange(result) ? <p className="text-xs text-muted-foreground">Select the filename above to review this edit in Changes.</p> : <Output>{textValue(args.content)}</Output>}{!isFileChange(result) && <ReadableResult value={result} />}</div>
}
export function FileEditDetails({ args, result }: ToolDetailsProps) {
  return <div className="space-y-2"><Fields fields={[[ 'File', args.path ]]} />{isFileChange(result) ? <p className="text-xs text-muted-foreground">Select the filename above to review this edit in Changes.</p> : <><div className="border-s-2 border-rose-500/50 ps-2 text-rose-300"><Output>{textValue(args.oldText)}</Output></div><div className="border-s-2 border-emerald-500/50 ps-2 text-emerald-300"><Output>{textValue(args.newText)}</Output></div><ReadableResult value={result} /></>}</div>
}

const browserDetails = (fields: (args: ToolArgs) => [string, unknown][]): ComponentType<ToolDetailsProps> => function BrowserActionDetails({ args, result }) {
  return <div className="space-y-3"><Fields fields={fields(args)} /><ReadableResult value={result} /></div>
}
export const BrowserTabsDetails = browserDetails(() => [])
export const BrowserOpenDetails = browserDetails((a) => [['Address', a.url], ['New tab', a.newTab]])
export const BrowserHistoryDetails = browserDetails((a) => [['Navigation', a.action]])
export const BrowserSnapshotDetails = browserDetails((a) => [['Page', a.tabId || 'Active tab'], ['Scope', a.scope || 'viewport'], ['Region', a.ref], ['Position', a.position], ['Query', a.query], ['Cursor', a.cursor]])
export const BrowserClickDetails = browserDetails((a) => [['Element', a.ref], ['Double click', a.double]])
export const BrowserTypeDetails = browserDetails((a) => [['Element', a.ref], ['Text', a.text], ['Submit', a.submit]])
export function BrowserFormDetails({ args, result }: ToolDetailsProps) {
  return <div className="space-y-2">{Array.isArray(args.fields) && args.fields.map((field, i) => <Fields key={i} fields={[[textValue(objectValue(field).ref), objectValue(field).value]]} />)}<ReadableResult value={result} /></div>
}
export const BrowserSelectDetails = browserDetails((a) => [['Element', a.ref], ['Selection', a.values]])
export const BrowserKeyDetails = browserDetails((a) => [['Key', a.key]])
export const BrowserScrollDetails = browserDetails((a) => [['Direction', a.direction], ['Screens', a.amount], ['Element', a.ref], ['Scroll panel', a.containerRef], ['Position', a.position]])
export const BrowserWaitDetails = browserDetails((a) => [['Waiting for', a.text], ['Milliseconds', a.ms]])
export const BrowserReadDetails = browserDetails((a) => [['Page', a.tabId || 'Active tab'], ['Scope', a.scope || 'document'], ['Region', a.ref], ['Position', a.position], ['Query', a.query], ['Occurrence', a.occurrence], ['Cursor', a.cursor]])
export function BrowserScriptDetails({ args, result }: ToolDetailsProps) { return <div className="space-y-2"><p className="text-xs text-muted-foreground">Page JavaScript</p><Output>{textValue(args.expression)}</Output><ReadableResult value={result} /></div> }
export function BrowserScreenshotDetails({ result, running }: ToolDetailsProps) {
  const item = objectValue(result)
  if (item.kind !== 'image' || typeof item.data !== 'string' || !item.data || !['image/jpeg', 'image/png', 'image/webp'].includes(String(item.mediaType))) {
    return <p className="text-xs text-muted-foreground">{running ? 'Capturing the visible page…' : 'Screenshot unavailable'}</p>
  }
  const src = `data:${item.mediaType};base64,${item.data}`
  const description = textValue(item.description) || 'Browser screenshot'
  return <div data-slot="browser-screenshot-preview" className="my-1 w-28 max-w-full overflow-hidden rounded-lg border bg-muted/20">
    <Image.Zoom src={src} alt={description}>
      <Image.Preview src={src} alt={description} ratio="4:3" fit="contain" />
    </Image.Zoom>
  </div>
}
export const WebFetchDetails = browserDetails((a) => [['Address', a.url]])
export function ScheduleDetails({ args, result }: ToolDetailsProps) {
  const item = objectValue(result)
  return <Fields fields={[[ 'Task', args.name ], ['Schedule', args.schedule], ['Instructions', args.prompt], ['Created', item.created], ['Next run', item.nextRun], ['Task ID', item.jobId]]} />
}

export const TOOL_DETAIL_COMPONENTS: Record<string, ComponentType<ToolDetailsProps>> = {
  browser_tabs: BrowserTabsDetails, browser_open: BrowserOpenDetails, browser_history: BrowserHistoryDetails,
  browser_snapshot: BrowserSnapshotDetails, browser_click: BrowserClickDetails, browser_type: BrowserTypeDetails,
  browser_fill_form: BrowserFormDetails, browser_select: BrowserSelectDetails, browser_press_key: BrowserKeyDetails,
  browser_scroll: BrowserScrollDetails, browser_wait: BrowserWaitDetails, browser_read_text: BrowserReadDetails,
  browser_evaluate: BrowserScriptDetails, browser_screenshot: BrowserScreenshotDetails, web_fetch: WebFetchDetails,
  list_files: FileListDetails, read_file: FileReadDetails, search_files: FileSearchDetails,
  write_file: FileWriteDetails, edit_file: FileEditDetails, run_command: ShellToolDetails,
  run_python: PythonToolDetails, read_files_by_python: PythonToolDetails, schedule_task: ScheduleDetails,
}

export function toolDetailsComponent(name: string) {
  return Object.hasOwn(TOOL_DETAIL_COMPONENTS, name) ? TOOL_DETAIL_COMPONENTS[name] : undefined
}
