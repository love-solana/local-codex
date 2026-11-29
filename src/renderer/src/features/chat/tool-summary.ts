import { resultFileChanges } from '@shared/tool-results'
import { isMcpTool } from '../../components/assistant-ui/elements/tool-presentation'

interface ActivityPart {
  type: string
  toolName?: string
  args?: unknown
  result?: unknown
  isError?: boolean
  status?: { type: string; reason?: string }
}

export function summarizeToolActivities(parts: readonly ActivityPart[], running: boolean) {
  const edits = new Set<string>()
  const reads = new Set<string>()
  let searches = 0
  let commands = 0
  let browser = 0
  let scripts = 0
  let schedules = 0
  let other = 0
  let mcp = 0
  let failed = 0
  let cancelled = 0
  let added = 0
  let removed = 0
  const countedChanges = new Set<string>()
  for (const part of parts) {
    if (part.type !== 'tool-call') continue
    const args = part.args as { path?: string } | undefined
    const result = part.result as { kind?: string; added?: number; removed?: number; error?: unknown; exitCode?: number | null; exit_code?: number; timedOut?: boolean; timed_out?: boolean } | undefined
    if (part.status?.type === 'incomplete' && part.status.reason === 'cancelled') cancelled++
    else if (part.isError || part.status?.type === 'incomplete' || result?.error || result?.timedOut || result?.timed_out || (result?.kind === 'shell' && result.exitCode === null) || (typeof result?.exitCode === 'number' && result.exitCode !== 0) || (typeof result?.exit_code === 'number' && result.exit_code !== 0)) failed++
    const name = part.toolName ?? ''
    for (const change of resultFileChanges(part.result)) {
      const key = change.id ?? `${change.projectPath}/${change.path}:${parts.indexOf(part)}`
      if (countedChanges.has(key)) continue
      countedChanges.add(key)
      edits.add(change.path)
      added += change.added
      removed += change.removed
    }
    if (name === 'write_file' || name === 'edit_file') {
      edits.add(args?.path ?? 'file')
    } else if (name === 'read_file' || name === 'list_files') reads.add(args?.path ?? '.')
    else if (name === 'search_files') searches++
    else if (name === 'run_command') commands++
    else if (name.startsWith('browser_') || name === 'web_fetch') browser++
    else if (name === 'run_python' || name === 'read_files_by_python') scripts++
    else if (name === 'schedule_task') schedules++
    else if (isMcpTool(name)) mcp++
    else other++
  }
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
  const labels: string[] = []
  if (edits.size) labels.push(`${running ? 'Editing' : 'Edited'} ${count(edits.size, 'file')}`)
  if (reads.size) labels.push(`${running ? 'Exploring' : 'Explored'} ${count(reads.size, 'file')}`)
  if (searches) labels.push(count(searches, 'search').replace('searchs', 'searches'))
  if (commands) labels.push(`${running ? 'Running' : 'Ran'} ${count(commands, 'command')}`)
  if (scripts) labels.push(`${running ? 'Running' : 'Ran'} ${count(scripts, 'Python script')}`)
  if (browser) labels.push(count(browser, 'browser action'))
  if (schedules) labels.push(`${running ? 'Scheduling' : 'Scheduled'} ${count(schedules, 'task')}`)
  if (mcp) labels.push(`${running ? 'Using' : 'Used'} MCP integration · ${count(mcp, 'step')}`)
  if (other) labels.push(count(other, 'action'))
  return { label: labels.map((label, i) => i ? label.charAt(0).toLowerCase() + label.slice(1) : label).join(', ') || 'Assistant activity', added, removed, failed, cancelled, hasEdits: edits.size > 0, hasCommands: commands > 0, hasMcp: mcp > 0 }
}
