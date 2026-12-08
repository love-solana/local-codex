import { createRoot } from 'react-dom/client'
import { AssistantRuntimeProvider, useLocalRuntime } from '@assistant-ui/react'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ChatDirectionButton } from '@/features/chat/message-direction'
import '@/styles/globals.css'

window.desktop = { platform: 'win32', browser: { activate: async () => {} } } as never
const initialMessages = Array.from({ length: 12 }, (_, index) => [
  { role: 'user' as const, createdAt: new Date('2026-12-01T19:18:00Z'), content: [{ type: 'text' as const, text: `پیام کاربر ${index + 1}: جدول‌های پایگاه داده را بررسی کن.` }] },
  { role: 'assistant' as const, createdAt: new Date('2026-12-01T19:23:00Z'), content: [{ type: 'text' as const, text: `## جدول‌های پایگاه داده ${index + 1}\n\nاطلاعات مربوط به پایگاه داده **ecommerce** است.\n\n1. جدول کاربران: \`users\`\n2. سفارش‌ها: \`orders\`\n\n\`\`\`sql\nSELECT * FROM users;\n\`\`\`` }] },
]).flat()
function Preview() {
  const runtime = useLocalRuntime({ async *run() { yield { content: [{ type: 'text', text: 'پاسخ جدید برای بررسی جهت پیام.' }] } } }, { initialMessages })
  return <TooltipProvider><AssistantRuntimeProvider runtime={runtime}><div className="flex h-screen flex-col bg-background text-foreground"><header className="flex h-10 shrink-0 justify-end border-b px-3"><ChatDirectionButton /></header><div className="min-h-0 flex-1"><Thread /></div></div></AssistantRuntimeProvider></TooltipProvider>
}
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<Preview />)
