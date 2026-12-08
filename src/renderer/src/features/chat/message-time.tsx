import { useAuiState } from '@assistant-ui/react'
import { create } from 'zustand'

// The AI SDK creates fresh runtime dates when history is loaded. Prefer the
// original database timestamp for those messages, without modifying chat data.
export const useStoredMessageTimes = create<{ times: Record<string, string> }>(() => ({ times: {} }))

export function MessageTime() {
  const id = useAuiState((s) => s.message.id)
  const createdAt = useAuiState((s) => s.message.createdAt)
  const stored = useStoredMessageTimes((s) => s.times[id])
  const date = stored ? new Date(stored) : createdAt
  if (!date || !Number.isFinite(date.getTime())) return null
  return (
    <time
      data-slot="message-time"
      dateTime={date.toISOString()}
      title={date.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}
      className="shrink-0 px-1 font-sans text-[13px] leading-7 font-medium tracking-normal text-neutral-500 normal-nums dark:text-neutral-400"
      dir="ltr"
    >
      {date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
    </time>
  )
}
