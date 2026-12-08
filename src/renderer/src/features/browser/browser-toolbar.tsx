import { usePxp } from './pxp-store'
import { ArrowLeft, ArrowRight, Check, LoaderCircle, MousePointer2, RotateCw, TriangleAlert, X } from 'lucide-react'
import type { BrowserTabState } from '@shared/ipc'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/tooltip'
import { AddressBar } from './address-bar'
import { BrowserMenu } from './browser-menu'

export function BrowserToolbar({ tab }: { tab: BrowserTabState }) {
  const api = window.desktop.browser
  const picking = usePxp((s) => s.picking?.tabId === tab.id)
  const busy = usePxp((s) => s.busy)
  const error = usePxp((s) => s.error)

  return (
    <div className="relative flex h-11 shrink-0 items-center gap-1 border-b px-2">
      <Hint label="Back" shortcut="Alt ←">
        <Button variant="ghost" size="icon-sm" disabled={!tab.canGoBack} onClick={() => api.back(tab.id)}>
          <ArrowLeft />
        </Button>
      </Hint>
      <Hint label="Forward" shortcut="Alt →">
        <Button variant="ghost" size="icon-sm" disabled={!tab.canGoForward} onClick={() => api.forward(tab.id)}>
          <ArrowRight />
        </Button>
      </Hint>
      {tab.loading ? (
        <Hint label="Stop">
          <Button variant="ghost" size="icon-sm" onClick={() => api.stop(tab.id)}>
            <X />
          </Button>
        </Hint>
      ) : (
        <Hint label="Reload" shortcut="Ctrl R">
          <Button variant="ghost" size="icon-sm" disabled={!tab.url} onClick={() => api.reload(tab.id)}>
            <RotateCw />
          </Button>
        </Hint>
      )}

      <Hint label="Point at items to ask about or change" shortcut="Ctrl Shift .">
        <Button aria-label="Point at items to ask about or change" aria-pressed={picking} variant="ghost" size="icon-sm" disabled={!tab.url || tab.loading || Boolean(tab.certificateError || tab.loadFailure) || busy} className={picking ? 'bg-blue-500/15 text-blue-400' : ''} onClick={() => { void usePxp.getState().start(tab.id, tab.url) }}><MousePointer2 /></Button>
      </Hint>
      {error && !picking && <span role="alert" title={error} className="max-w-32 truncate text-xs text-destructive">{error}</span>}
      <div className="mx-1 flex min-w-0 flex-1">
        <AddressBar tab={tab} />
      </div>

      {tab.activity && (
        <div role="status" aria-live="polite" data-slot="browser-agent-status" title={`Agent browser · ${tab.activity.label}`}
          className="flex max-w-40 shrink-0 items-center gap-1.5 rounded-full bg-indigo-400/10 px-2 py-1 text-xs text-indigo-400">
          <MousePointer2 className="size-3 shrink-0" />
          <span className="truncate">{tab.activity.label}</span>
          {tab.activity.phase === 'running' ? <LoaderCircle className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
            : tab.activity.phase === 'failed' ? <TriangleAlert className="size-3 shrink-0 text-destructive" />
              : <Check className="size-3 shrink-0" />}
        </div>
      )}
      <BrowserMenu tab={tab} />

      {tab.loading && (
        <div className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden">
          <div className="h-full w-1/4 bg-brand animate-[progress-indeterminate_1.1s_ease-in-out_infinite]" />
        </div>
      )}
    </div>
  )
}
