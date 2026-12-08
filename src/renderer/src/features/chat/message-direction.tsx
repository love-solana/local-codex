import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useAuiState } from '@assistant-ui/react'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export const useMessageDirection = create<{
  rtlChats: Record<string, boolean>
  toggle(chat: string): void
  initialize(draft: string, remote: string): void
}>()(persist((set) => ({
  rtlChats: {},
  toggle: (chat) => set((state) => {
    const rtlChats = { ...state.rtlChats }
    if (rtlChats[chat]) delete rtlChats[chat]
    else rtlChats[chat] = true
    return { rtlChats }
  }),
  initialize: (draft, remote) => set((state) => {
    if (!state.rtlChats[draft] || draft === remote) return state
    const rtlChats = { ...state.rtlChats, [remote]: true }
    delete rtlChats[draft]
    return { rtlChats }
  }),
}), { name: 'chat:message-direction', partialize: (state) => ({ rtlChats: state.rtlChats }) }))

export function useChatDirection() {
  const chat = useAuiState((s) => s.threads.threadItems.find((item) => item.id === s.threads.mainThreadId)?.remoteId ?? s.threads.mainThreadId)
  const rtl = useMessageDirection((state) => Boolean(state.rtlChats[chat]))
  return { direction: rtl ? 'rtl' as const : 'ltr' as const, toggle: () => useMessageDirection.getState().toggle(chat) }
}

export function ChatDirectionButton({ className }: { className?: string }) {
  const { direction, toggle } = useChatDirection()
  return <Hint label={direction === 'rtl' ? 'Use left-to-right messages' : 'Use right-to-left messages'} side="bottom">
    <Button type="button" variant="ghost" size="sm" aria-label="Right-to-left messages" aria-pressed={direction === 'rtl'} onClick={toggle} className={cn('no-drag text-[11px] aria-pressed:bg-brand/15 aria-pressed:text-brand', className)}>RTL</Button>
  </Hint>
}
