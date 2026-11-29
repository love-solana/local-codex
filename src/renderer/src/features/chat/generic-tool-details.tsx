import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { objectValue } from './tool-details'

// Presentation only: unwrap MCP text and describe structured results without JSON.
function resultText(value: unknown): string {
  if (value == null) return 'No text returned.'
  if (typeof value === 'string') {
    try { return resultText(JSON.parse(value)) } catch { return value }
  }
  if (Array.isArray(value)) return value.map(resultText).join('\n\n') || 'No text returned.'
  if (typeof value !== 'object') return String(value)
  const item = objectValue(value)
  if (Array.isArray(item.content)) {
    const text = item.content.map((block) => {
      const content = objectValue(block)
      if (content.type === 'text') return resultText(content.text)
      return typeof content.type === 'string' ? `${content.type.charAt(0).toUpperCase() + content.type.slice(1)} content returned.` : resultText(block)
    }).join('\n\n')
    return text || resultText(item.structuredContent)
  }
  return Object.entries(item).map(([key, child]) => `${key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ')}: ${resultText(child)}`).join('\n') || 'No text returned.'
}

export function GenericToolDetails({ result, running }: { result: unknown; running: boolean }) {
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  if (result === undefined) return <p role="status" className="py-2 text-xs text-muted-foreground">{running ? 'Waiting for result…' : 'No result yet.'}</p>
  const text = resultText(result)
  return <div data-slot="generic-tool-details" className="min-w-0 overflow-hidden rounded-xl border border-border/70 bg-muted/10">
    <header className="flex items-center justify-between px-3 pt-2 text-[11px] text-muted-foreground">
      <span>plaintext</span>
      <button type="button" className="rounded p-1 hover:bg-accent focus-visible:outline-2" aria-label="Copy result" title={copyFailed ? 'Copy failed. Try again.' : copied ? 'Copied' : 'Copy result'} onClick={() => {
        void navigator.clipboard.writeText(text).then(() => { setCopied(true); setCopyFailed(false) }).catch(() => setCopyFailed(true))
      }}>{copied ? <Check className="size-3" /> : <Copy className="size-3" />}</button>
      <span role="status" className="sr-only">{copyFailed ? 'Copy failed. Try again.' : copied ? 'Result copied' : ''}</span>
    </header>
    <pre dir="ltr" className="max-h-80 overflow-auto px-3 py-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words [tab-size:2]">{text}</pre>
  </div>
}
