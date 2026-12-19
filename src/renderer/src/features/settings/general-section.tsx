import { useEffect, useState } from 'react'
import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { backendApi } from '@/lib/services'
import { SectionHeader } from './section-header'
import { useChatPrefs, type ThemePreference } from '@/features/chat/chat-store'

export function GeneralSection() {
  const theme = useChatPrefs((state) => state.theme)
  const setTheme = useChatPrefs((state) => state.setTheme)
  const [instructions, setInstructions] = useState('')
  const [saved, setSaved] = useState<string | null>(null)

  useEffect(() => {
    backendApi<Record<string, unknown>>('/settings')
      .then((s) => {
        const value = typeof s.custom_instructions === 'string' ? s.custom_instructions : ''
        setInstructions(value)
        setSaved(value)
      })
      .catch(() => {})
  }, [])

  const save = async (): Promise<void> => {
    await backendApi('/settings', { method: 'PUT', body: { custom_instructions: instructions.trim() ? instructions : null } })
    setSaved(instructions)
  }

  return (
    <div className="flex flex-col gap-5">
      <SectionHeader title="General" description="Preferences that apply to every chat, agent run and automation." />
      <section className="rounded-xl border p-4">
        <h3 className="text-sm font-medium">Appearance</h3>
        <p className="mt-1 text-xs text-muted-foreground">Choose a theme for the app.</p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {([
            ['light', 'Light', Sun],
            ['dark', 'Dark', Moon],
            ['system', 'System', Monitor]
          ] as [ThemePreference, string, typeof Sun][]).map(([value, label, Icon]) => (
            <button key={value} type="button" aria-pressed={theme === value} onClick={() => setTheme(value)} className={`flex h-20 flex-col items-center justify-center gap-2 rounded-xl border text-xs transition-colors ${theme === value ? 'border-ring bg-accent text-foreground' : 'border-transparent bg-muted text-muted-foreground hover:bg-accent hover:text-foreground'}`}>
              <Icon className="size-4" />{label}
            </button>
          ))}
        </div>
      </section>
      <Field label="Custom instructions" hint="What should the assistant know about you, and how should it respond? Sent with every conversation.">
        <Textarea
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          rows={8}
          placeholder={'I am a TypeScript developer on Windows.\nAnswer briefly and show code first.'}
        />
      </Field>
      <div className="flex items-center gap-3">
        <Button variant="brand" onClick={() => void save()} disabled={saved === instructions}>
          Save
        </Button>
        {saved === instructions && saved !== null && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Check className="size-3.5" /> Saved
          </span>
        )}
      </div>
      <div className="rounded-xl border p-4 text-xs leading-relaxed text-muted-foreground">
        <p className="mb-2 font-medium text-foreground">Keyboard shortcuts</p>
        <ul className="grid grid-cols-2 gap-x-6 gap-y-1">
          <li>New chat — Ctrl N</li>
          <li>New browser tab — Ctrl T</li>
          <li>Focus address bar — Ctrl L</li>
          <li>Close tab — Ctrl W</li>
          <li>Reload page — Ctrl R / F5</li>
          <li>Page developer tools — F12</li>
        </ul>
      </div>
    </div>
  )
}
