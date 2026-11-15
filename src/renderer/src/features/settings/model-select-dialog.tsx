import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { ModelInfo } from '@/lib/types'

interface ModelSelectDialogProps {
  open: boolean
  models: ModelInfo[]
  selected: string[] | null
  onOpenChange(open: boolean): void
  onSave(selected: string[] | null): void
}

export function ModelSelectDialog({ open, models, selected, onOpenChange, onSave }: ModelSelectDialogProps) {
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Set<string>>(() => new Set(selected ?? models.map((m) => m.id)))

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) : models
  }, [models, query])

  const toggle = (id: string): void =>
    setDraft((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const save = (): void => {
    const all = models.length > 0 && models.every((m) => draft.has(m.id))
    onSave(all ? null : models.filter((m) => draft.has(m.id)).map((m) => m.id))
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(new Set(selected ?? models.map((m) => m.id)))
        onOpenChange(next)
      }}
    >
      <DialogContent className="flex w-[min(600px,calc(100vw-48px))] flex-col gap-3">
        <DialogTitle>Select models</DialogTitle>
        <div className="relative">
          <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models" className="pl-8" />
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => setDraft((prev) => new Set([...prev, ...shown.map((m) => m.id)]))}>
            Select shown
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setDraft((prev) => new Set([...prev].filter((id) => !shown.some((m) => m.id === id))))}>
            Clear shown
          </Button>
          <span className="ml-auto self-center text-[11px] text-muted-foreground">
            {draft.size} of {models.length} selected
          </span>
        </div>
        <div className="max-h-80 divide-y overflow-y-auto rounded-lg border">
          {shown.map((m) => (
            <label key={m.id} className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-accent/40">
              <input type="checkbox" checked={draft.has(m.id)} onChange={() => toggle(m.id)} className="mt-0.5 size-4 accent-[var(--brand)]" />
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium">{m.id}</span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {[m.name !== m.id ? m.name : null, m.tools && 'tools', m.reasoning && 'reasoning', m.vision && 'vision', m.contextWindow && `${Math.round(m.contextWindow / 1000)}k ctx`]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
            </label>
          ))}
          {shown.length === 0 && <p className="px-3 py-6 text-center text-xs text-muted-foreground">No models match</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="brand" onClick={save}>
            Use selection
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
