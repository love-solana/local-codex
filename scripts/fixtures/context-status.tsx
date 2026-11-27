import { createRoot } from 'react-dom/client'
import { CompactionNotice } from '@/features/chat/compaction-notice'
import '@/styles/globals.css'

document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<main className="flex min-h-screen items-center justify-center bg-background"><div><CompactionNotice /><CompactionNotice state="complete" /></div></main>)
