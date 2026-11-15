import { useEffect, useState } from 'react'
import { Check, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { backendApi } from '@/lib/services'
import { cn } from '@/lib/utils'
import { SectionHeader } from './section-header'

interface DefaultModel {
  provider_id: string
  model_id: string
}

export function ModelsSection() {
  const groups = useChatData((s) => s.models)
  const loading = useChatData((s) => s.modelsLoading)
  const loadModels = useChatData((s) => s.loadModels)
  const setModel = useChatPrefs((s) => s.setModel)
  const [defaultModel, setDefaultModel] = useState<DefaultModel | null>(null)

  useEffect(() => {
    backendApi<Record<string, unknown>>('/settings')
      .then((s) => setDefaultModel((s.default_model as DefaultModel) ?? null))
      .catch(() => {})
  }, [])

  const choose = async (providerId: string, modelId: string): Promise<void> => {
    const value = { provider_id: providerId, model_id: modelId }
    await backendApi('/settings', { method: 'PUT', body: { default_model: value } })
    setDefaultModel(value)
    setModel({ providerId, modelId })
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="Default model"
        description="Used for new chats, title generation and scheduled automations that do not pick a model."
        action={
          <Button variant="outline" size="sm" onClick={() => void loadModels()} disabled={loading}>
            {loading ? <Loader2 className="animate-spin" /> : <RefreshCw />} Refresh
          </Button>
        }
      />
      {groups.length === 0 && <p className="text-xs text-muted-foreground">Add an enabled provider first.</p>}
      {groups.map((g) => (
        <div key={g.providerId} className="rounded-xl border">
          <div className="flex items-center justify-between border-b px-3 py-2 text-xs font-medium">
            {g.providerName}
            {g.error && <span className="truncate pl-3 text-destructive">{g.error}</span>}
          </div>
          <div className="max-h-64 overflow-y-auto p-1">
            {g.models.map((m) => {
              const active = defaultModel?.provider_id === g.providerId && defaultModel.model_id === m.id
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void choose(g.providerId, m.id)}
                  className={cn('flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-accent', active && 'bg-accent')}
                >
                  {active ? <Check className="size-4 text-brand" /> : <span className="size-4" />}
                  <span className="truncate">{m.id}</span>
                  <span className="ml-auto text-[10px] text-muted-foreground">{[m.tools && 'tools', m.reasoning && 'reasoning'].filter(Boolean).join(' · ')}</span>
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}
