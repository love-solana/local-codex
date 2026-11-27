import { getToolPresentation } from './tool-presentation'
import { cn } from '@/lib/utils'

/** Keep the action recognizable while it runs, instead of replacing it with a spinner. */
export function ToolActivityIcon({ toolName, running = false, className }: { toolName: string; running?: boolean; className?: string }) {
  const Icon = getToolPresentation(toolName).icon
  const motion = toolName === 'browser_click' ? 'click' : toolName === 'run_command' || toolName === 'run_python' || toolName === 'read_files_by_python' ? 'command'
    : toolName === 'browser_type' || toolName === 'browser_fill_form' ? 'typing'
      : toolName === 'browser_scroll' ? 'scroll' : toolName.startsWith('browser_') || toolName === 'web_fetch' ? 'browse' : 'work'
  return <span aria-hidden="true" data-tool-icon={toolName} data-running={running} className={cn('agent-tool-icon relative inline-flex size-3 shrink-0 items-center justify-center', running && `agent-tool-${motion}`, className)}>
    <Icon className="size-full" />
    {motion === 'click' && running && <svg className="agent-click-rings absolute -inset-1 size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor"><circle cx="6" cy="6" r="4" /><path d="M6 0v2M0 6h2M1.5 1.5 3 3" /></svg>}
  </span>
}
