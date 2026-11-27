import { useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, ListChecks, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, Segmented } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { agentApi, backendApi } from '@/lib/services'
import { PROVIDER_DEFAULT_URLS, PROVIDER_LABELS, type ModelInfo, type Provider, type ProviderKind } from '@/lib/types'
import { ModelSelectDialog } from './model-select-dialog'

const KINDS: ProviderKind[] = ['ollama', 'cerebras', 'google', 'openai-compatible', 'openai', 'anthropic', 'groq', 'openrouter']

const HINTS: Partial<Record<ProviderKind, string>> = {
  ollama: 'Local Ollama is http://127.0.0.1:11434/v1 (no key). Ollama Cloud is https://ollama.com/v1 with an API key.',
  google: 'Create a key in Google AI Studio. Chat streams with thinking and tool calling.',
  'openai-compatible': 'Any server that speaks the OpenAI chat completions API (vLLM, LM Studio, LiteLLM, DeepSeek, Together…).',
  cerebras: 'Get a key from cloud.cerebras.ai.',
  anthropic: 'Get a key from console.anthropic.com.',
  openai: 'Get a key from platform.openai.com.'
}

const KEY_PLACEHOLDER: Partial<Record<ProviderKind, string>> = { google: 'AIza…', anthropic: 'sk-ant-…', groq: 'gsk_…', openrouter: 'sk-or-…' }

interface ProviderFormProps {
  open: boolean
  provider: Provider | null
  onOpenChange(open: boolean): void
  onSaved(): void
}

export function ProviderForm({ open, provider, onOpenChange, onSaved }: ProviderFormProps) {
  const [name, setName] = useState('')
  const [kind, setKind] = useState<ProviderKind>('ollama')
  const [baseUrl, setBaseUrl] = useState(PROVIDER_DEFAULT_URLS.ollama)
  const [apiKey, setApiKey] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [models, setModels] = useState<string[] | null>(null)
  const [available, setAvailable] = useState<ModelInfo[]>([])
  const [test, setTest] = useState<{ state: 'idle' | 'running' | 'ok' | 'error'; message?: string }>({ state: 'idle' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectOpen, setSelectOpen] = useState(false)
  const [threshold, setThreshold] = useState(75)
  const [overrides, setOverrides] = useState<Record<string, number>>({})
  const [thresholdModel, setThresholdModel] = useState('')
  const [strategy, setStrategy] = useState('summarize')

  useEffect(() => {
    if (!open) return
    setThreshold(typeof provider?.options?.compact_threshold === 'number' ? provider.options.compact_threshold : 75)
    setOverrides((provider?.options?.compact_thresholds as Record<string, number> | undefined) ?? {})
    setThresholdModel('')
    setStrategy(String(provider?.options?.compact_strategy ?? 'summarize'))
    setName(provider?.name ?? '')
    setKind(provider?.kind ?? 'ollama')
    setBaseUrl(provider?.base_url || PROVIDER_DEFAULT_URLS[provider?.kind ?? 'ollama'])
    setApiKey('')
    setEnabled(provider?.enabled ?? true)
    setModels(provider?.models ?? null)
    setAvailable([])
    setTest({ state: 'idle' })
    setError(null)
  }, [open, provider])

  const changeKind = (next: ProviderKind): void => {
    if (!baseUrl || baseUrl === PROVIDER_DEFAULT_URLS[kind]) setBaseUrl(PROVIDER_DEFAULT_URLS[next])
    setKind(next)
    setAvailable([])
    setTest({ state: 'idle' })
  }

  const fetchModels = async (): Promise<ModelInfo[]> => {
    setTest({ state: 'running' })
    const res = await agentApi<{ ok: boolean; models: ModelInfo[]; error?: string }>('/api/providers/test', {
      method: 'POST',
      body: { providerId: provider?.id, kind, base_url: baseUrl, api_key: apiKey || undefined }
    })
    if (!res.ok) {
      setTest({ state: 'error', message: res.error })
      return []
    }
    setAvailable(res.models)
    setTest({ state: 'ok', message: `Connected — ${res.models.length} models available` })
    return res.models
  }

  const openModelSelect = async (): Promise<void> => {
    const list = available.length ? available : await fetchModels().catch(() => [])
    if (list.length) setSelectOpen(true)
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const body = { name: name.trim() || PROVIDER_LABELS[kind], kind, base_url: baseUrl.trim(), enabled, models, options: { ...provider?.options, compact_threshold: threshold, compact_thresholds: overrides, compact_strategy: strategy }, ...(apiKey ? { api_key: apiKey } : {}) }
      if (provider) await backendApi(`/providers/${provider.id}`, { method: 'PATCH', body })
      else await backendApi('/providers', { method: 'POST', body })
      onSaved()
      onOpenChange(false)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const keyOptional = kind === 'ollama' || kind === 'openai-compatible'

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[calc(100vh-48px)] w-[min(600px,calc(100vw-48px))] flex-col gap-4 overflow-y-auto">
          <DialogTitle className="text-base">{provider ? 'Edit provider' : 'Add provider'}</DialogTitle>

          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'ollama' ? 'Ollama cloud' : PROVIDER_LABELS[kind]} />
          </Field>

          <Field label="Provider">
            <Segmented value={kind} onChange={changeKind} options={KINDS.map((k) => ({ value: k, label: PROVIDER_LABELS[k] }))} />
          </Field>

          <Field label="Base URL" hint={HINTS[kind]}>
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" spellCheck={false} />
          </Field>

          <Field
            label={keyOptional ? 'API key (optional)' : 'API key'}
            hint={provider?.has_api_key ? 'A key is stored. Leave empty to keep it.' : 'Stored locally in the app database and only sent to this provider.'}
          >
            <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={provider?.has_api_key ? '•••••••• (stored)' : (KEY_PLACEHOLDER[kind] ?? 'sk-…')} autoComplete="off" />
          </Field>

          <Field label="Models" hint="Choose which of this provider's models appear in the model picker. Leave all selected to include newly published models automatically.">
            <div className="flex items-center gap-3 rounded-lg border px-3 py-2.5">
              <ListChecks className="size-4 text-muted-foreground" />
              <span className="text-[13px]">{models ? `${models.length} model${models.length === 1 ? '' : 's'} selected` : 'All models available'}</span>
              <Button variant="secondary" size="sm" className="ml-auto" onClick={() => void openModelSelect()} disabled={test.state === 'running'}>
                {test.state === 'running' && <Loader2 className="animate-spin" />} Select models
              </Button>
            </div>
          </Field>

          <div className="space-y-3 rounded-lg border p-3">
            <Field label="Auto-compact at">
              <select className="rounded-md border bg-background p-2 text-sm" value={thresholdModel} onChange={(event) => setThresholdModel(event.target.value)}>
                <option value="">All models</option>
                {[...new Set([...(models ?? []), ...available.map((model) => model.id), ...Object.keys(overrides)])].map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </Field>
            <div className="flex items-center gap-3">
              <input aria-label="Auto-compact percentage" className="flex-1 accent-brand" type="range" min={25} max={95} value={overrides[thresholdModel] ?? threshold} onChange={(event) => {
                const value = Number(event.target.value)
                if (thresholdModel) setOverrides((old) => ({ ...old, [thresholdModel]: value }))
                else setThreshold(value)
              }} />
              <span className="text-sm tabular-nums">{overrides[thresholdModel] ?? threshold}%</span>
              {thresholdModel && Object.hasOwn(overrides, thresholdModel) && <Button type="button" variant="ghost" size="sm" onClick={() => setOverrides(({ [thresholdModel]: _, ...rest }) => rest)}>Use default</Button>}
            </div>
            <Field label="When the chat is full">
              <select className="rounded-md border bg-background p-2 text-sm" value={strategy} onChange={(event) => setStrategy(event.target.value)}>
                <option value="summarize">Summarize older turns</option>
                <option value="drop">Drop oldest turns from context</option>
                <option value="reset">Use latest turn only</option>
              </select>
            </Field>
          </div>
          <label className="flex items-center gap-3 text-[13px]">
            <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Available for chat" /> Available for chat and agents
          </label>

          {test.state !== 'idle' && test.state !== 'running' && (
            <div className={test.state === 'ok' ? 'flex items-center gap-2 rounded-md bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400' : 'flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive'}>
              {test.state === 'ok' ? <CircleCheck className="size-4 shrink-0" /> : <CircleAlert className="size-4 shrink-0" />}
              <span className="break-words">{test.message}</span>
            </div>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}

          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" onClick={() => void fetchModels().catch((err) => setTest({ state: 'error', message: err.message }))} disabled={test.state === 'running'}>
              {test.state === 'running' && <Loader2 className="animate-spin" />} Test connection
            </Button>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button variant="brand" onClick={() => void save()} disabled={saving || (!keyOptional && !apiKey && !provider?.has_api_key) || !baseUrl.trim()}>
              {saving && <Loader2 className="animate-spin" />} Save
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <ModelSelectDialog open={selectOpen} onOpenChange={setSelectOpen} models={available} selected={models} onSave={setModels} />
    </>
  )
}
