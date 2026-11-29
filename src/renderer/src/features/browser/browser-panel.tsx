import { TriangleAlert } from 'lucide-react'
import type { BrowserTabState } from '@shared/ipc'
import { BrowserToolbar } from './browser-toolbar'
import { BrowserViewport } from './browser-viewport'
import { NewTabPage } from './new-tab-page'
import { Button } from '@/components/ui/button'
import { showContextMenu, copyText } from '@/lib/context-menu'
import { useWorkspace } from '@/features/workspace/store'

export function BrowserPanel({ tab, active = true }: { tab: BrowserTabState; active?: boolean }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" onContextMenu={(event) => showContextMenu(event, [
      { id: 'browser-back', label: 'Back', enabled: tab.canGoBack, run: () => window.desktop.browser.back(tab.id) },
      { id: 'browser-forward', label: 'Forward', enabled: tab.canGoForward, run: () => window.desktop.browser.forward(tab.id) },
      { id: 'browser-reload', label: tab.loading ? 'Stop loading' : 'Reload page', enabled: Boolean(tab.url), run: () => tab.loading ? window.desktop.browser.stop(tab.id) : window.desktop.browser.reload(tab.id) },
      { id: 'browser-copy-url', label: 'Copy page address', enabled: Boolean(tab.url), separator: true, run: () => copyText(tab.url) },
      { id: 'browser-duplicate', label: 'Duplicate tab', run: () => useWorkspace.getState().openBrowser(tab.url || undefined) },
      { id: 'browser-close', label: 'Close tab', run: () => useWorkspace.getState().closeTab(tab.id) },
    ])}>
      <BrowserToolbar tab={tab} />
      {tab.error && !tab.loading && !tab.certificateError && !tab.loadFailure && (
        <div className="flex items-center gap-2 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          <TriangleAlert className="size-3.5 shrink-0" />
          <span className="truncate">{tab.error}</span>
        </div>
      )}
      {tab.certificateError ? <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-8" data-slot="certificate-warning">
        <div className="w-full max-w-lg space-y-5">
          <TriangleAlert className="size-10 text-amber-500" />
          <h2 className="text-xl font-semibold">Your connection is not private</h2>
          <p className="text-sm leading-6 text-muted-foreground">The certificate for <strong className="text-foreground">{new URL(tab.certificateError.url).host}</strong> could not be verified. Information you enter on this site could be exposed.</p>
          <p className="break-all font-mono text-xs text-muted-foreground">{tab.certificateError.error}</p>
          <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">Certificate details</summary><div className="mt-3 space-y-2 break-all"><p>Issuer: {tab.certificateError.issuer || 'Unknown'}</p><p>Fingerprint: {tab.certificateError.fingerprint}</p></div></details>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" onClick={() => window.desktop.browser.navigate(tab.id, 'about:blank')}>Back to safety</Button>
            <Button variant="ghost" className="text-amber-500" disabled={tab.certificatePending} onClick={() => window.desktop.browser.proceedCertificate(tab.id, tab.certificateError!.fingerprint)}>{tab.certificatePending ? 'Opening site…' : `Proceed to ${new URL(tab.certificateError.url).host} (unsafe)`}</Button>
          </div>
        </div>
      </div> : tab.loadFailure ? <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-8" data-slot="browser-load-error">
        <div className="w-full max-w-lg space-y-5">
          <TriangleAlert className="size-10 text-amber-500" />
          <h2 className="text-xl font-semibold">This site couldn’t load</h2>
          <p className="break-all text-sm text-muted-foreground">{tab.loadFailure.url}</p>
          <p className="text-sm leading-6 text-muted-foreground">{tab.loadFailure.code >= 400 ? 'The server returned an error. Try again when the site is available.' : 'The browser could not finish loading this site. Check the server and try again.'}</p>
          <p className="break-words font-mono text-xs text-muted-foreground">{tab.loadFailure.description}</p>
          <div className="flex items-center gap-3">
            <Button variant="outline" onClick={() => window.desktop.browser.navigate(tab.id, 'about:blank')}>Back to safety</Button>
            <Button onClick={() => window.desktop.browser.navigate(tab.id, tab.loadFailure!.url)}>Try again</Button>
          </div>
        </div>
      </div> : tab.url ? active && <BrowserViewport /> : <NewTabPage tabId={tab.id} />}
    </div>
  )
}
