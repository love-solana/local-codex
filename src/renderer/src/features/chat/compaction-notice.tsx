import { FileText } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAuiState } from '@assistant-ui/react'

export function CompactionMessageNotice({ state }: { state?: string }) {
  const running = useAuiState((s) => s.message.status?.type === 'running')
  return <CompactionNotice state={state === 'running' && !running ? 'stopped' : state} />
}

export function CompactionNotice({ state = 'running', pending = false }: { state?: string; pending?: boolean }) {
  return (
    <p role="status" data-slot={pending ? 'context-compaction-pending' : 'context-compaction'} className={cn('context-compaction-notice my-3 flex items-start gap-2 text-sm', state === 'running' && 'context-compaction-active')}>
      <FileText aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{state === 'running' ? 'Compacting context · This can take a few minutes' : state === 'complete' ? 'Context automatically compacted' : 'Context compaction stopped'}</span>
    </p>
  )
}
