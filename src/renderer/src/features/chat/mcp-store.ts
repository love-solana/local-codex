import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export interface McpSelection {
  serverIds: string[]
  loading: 'on-demand' | 'preload'
}
export const EMPTY_MCP_SELECTION: McpSelection = { serverIds: [], loading: 'on-demand' }

export const useMcpSelection = create<{
  activeChat: string
  chats: Record<string, McpSelection>
  update(chat: string, patch: Partial<McpSelection>): void
  initialize(draft: string, remote: string): void
}>()(persist((set) => ({
  activeChat: 'draft',
  chats: {},
  update: (chat, patch) => set((s) => ({ chats: { ...s.chats, [chat]: { ...(s.chats[chat] ?? EMPTY_MCP_SELECTION), ...patch } } })),
  initialize: (draft, remote) => set((s) => {
    const chats = { ...s.chats, [remote]: s.chats[draft] ?? EMPTY_MCP_SELECTION }
    delete chats[draft]
    return { chats, activeChat: remote }
  })
}), { name: 'chat:mcp-selection', partialize: (s) => ({ chats: s.chats }) }))
