import { useAui, useAuiState } from '@assistant-ui/react'
import { copyText, quoteInChat, showContextMenu, type MenuAction } from '@/lib/context-menu'
import type { MouseEvent } from 'react'

export function useMessageContextMenu(role: 'user' | 'assistant') {
  const aui = useAui()
  const text = useAuiState((s) => s.message.parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n\n'))
  const canEdit = useAuiState((s) => !s.thread.isRunning && !s.thread.isDisabled && !s.thread.voice && s.thread.capabilities.edit !== false && !s.message.composer.isEditing && !s.message.submission)
  const canReload = useAuiState((s) => !s.thread.isRunning && !s.thread.isDisabled && !s.thread.voice && s.thread.capabilities.reload)
  return (event: MouseEvent<HTMLElement>) => {
    const actions: MenuAction[] = [
      { id: 'copy-message', label: 'Copy message', enabled: Boolean(text), run: () => copyText(text) },
      { id: 'quote-message', label: 'Quote message in chat', enabled: Boolean(text), run: () => quoteInChat(text) },
    ]
    actions.push({ id: 'message-action', label: role === 'user' ? 'Edit message' : 'Regenerate response', enabled: role === 'user' ? canEdit : canReload, separator: true, run: () => { if (role === 'user') aui.message().composer().beginEdit(); else aui.message().reload() } })
    showContextMenu(event, actions)
  }
}
