import { useCallback, useEffect, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { backendApi } from '@/lib/services'
import { PROVIDER_LABELS, type Provider } from '@/lib/types'
import { ProviderForm } from './provider-form'
import { SectionHeader } from './section-header'

export function ProvidersSection() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [editing, setEditing] = useState<Provider | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const loadModels = useChatData((s) => s.loadModels)

  const load = useCallback(async () => {
    setProviders(await backendApi<Provider[]>('/providers'))
  }, [])

  useEffect(() => {
    load().catch(() => {})
  }, [load])

  const changed = async (): Promise<void> => {
    await load()
    await loadModels().catch(() => {})
  }

  const remove = async (p: Provider): Promise<void> => {
    await backendApi(`/providers/${p.id}`, { method: 'DELETE' })
    if (useChatPrefs.getState().model?.providerId === p.id) useChatPrefs.getState().setModel(null)
    await changed()
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="AI providers"
        description="Connections the chat and agents can use. Keys are stored locally and only sent to the provider you configure."
        action={
          <Button
            variant="brand"
            onClick={() => {
              setEditing(null)
              setFormOpen(true)
            }}
          >
            <Plus /> Add provider
          </Button>
        }
      />
      {providers.length === 0 && (
        <div className="rounded-xl border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">
          No providers yet. Add Ollama, Gemini, Cerebras or any OpenAI-compatible server to start chatting.
        </div>
      )}
      {providers.map((p) => (
        <div key={p.id} className="flex flex-col gap-3 rounded-xl border bg-background/40 p-4">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold">{p.name}</span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase">{PROVIDER_LABELS[p.kind]}</span>
          </div>
          <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
            <span className="truncate">{p.base_url || '(default URL)'}</span>
            <span className="text-[11px]">
              {p.has_api_key ? 'API key stored' : 'No API key'} · {p.models ? `${p.models.length} selected models` : 'All models'}
            </span>
          </div>
          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                checked={p.enabled}
                onCheckedChange={async (enabled) => {
                  await backendApi(`/providers/${p.id}`, { method: 'PATCH', body: { enabled } })
                  await changed()
                }}
                aria-label="Enabled"
              />
              {p.enabled ? 'Enabled' : 'Disabled'}
            </label>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setEditing(p)
                setFormOpen(true)
              }}
            >
              <Pencil /> Edit
            </Button>
            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => void remove(p)}>
              <Trash2 /> Delete
            </Button>
          </div>
        </div>
      ))}
      <ProviderForm open={formOpen} provider={editing} onOpenChange={setFormOpen} onSaved={() => void changed()} />
    </div>
  )
}
