import { createContext, useContext } from 'react'

// A portal keeps sidebar thread actions inside the chat runtime while its DOM
// remains outside the conversation pane hidden by workspace full view.
export const SidebarHost = createContext<HTMLElement | null>(null)
export const useSidebarHost = () => useContext(SidebarHost)
