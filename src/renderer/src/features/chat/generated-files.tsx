import { useState } from 'react'
import { useAuiState } from '@assistant-ui/react'
import { Check, Download, FileSpreadsheet, Loader2 } from 'lucide-react'
import type { DataAnalysisResult, GeneratedDataFile } from '@shared/data-files'

function sizeLabel(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function DownloadCard({ file }: { file: GeneratedDataFile }) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const name = file.name.split('/').at(-1) ?? file.name
  const download = async () => {
    setState('saving')
    try {
      const saved = await window.desktop.saveChatFile(file.chatId, file.name)
      setState(saved ? 'saved' : 'idle')
    } catch { setState('error') }
  }
  return <div className="my-2 flex max-w-md items-center gap-3 rounded-xl border border-border/70 bg-muted/25 px-3 py-2.5" data-slot="generated-file-card">
    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted"><FileSpreadsheet className="size-4 text-muted-foreground" /></span>
    <div className="min-w-0 flex-1"><p className="truncate text-[13px] font-medium" title={name}>{name}</p><p className="mt-0.5 text-[11px] text-muted-foreground">{name.split('.').at(-1)?.toUpperCase()} · {sizeLabel(file.size)}{state === 'saved' ? ' · Saved' : state === 'error' ? ' · Could not save. Try again.' : ''}</p></div>
    <button type="button" aria-label={`Download ${name}`} disabled={state === 'saving'} onClick={() => void download()} className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50">
      {state === 'saving' ? <Loader2 className="size-4 animate-spin" /> : state === 'saved' ? <Check className="size-4" /> : <Download className="size-4" />}
    </button>
  </div>
}

export function MessageGeneratedFiles() {
  const results = useAuiState((s) => s.message.content)
  const files = results.flatMap((part) => {
    if (part.type !== 'tool-call' || !part.result || typeof part.result !== 'object') return []
    const result = part.result as Partial<DataAnalysisResult>
    return result.kind === 'data-analysis' && Array.isArray(result.files) ? result.files : []
  })
  return <>{files.map((file) => <DownloadCard key={`${file.chatId}/${file.name}`} file={file} />)}</>
}
