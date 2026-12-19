import type { BrowserState, Fingerprint, ServiceName, ServicesState, Shortcut, Viewport } from '../shared/ipc'
import type { TerminalSession, TerminalShell, TerminalEvent, ProjectFile } from '../shared/ipc'

export interface DesktopApi {
  onQuoteSelection(callback: (text: string) => void): () => void
  contextMenu(request: import('../shared/ipc').ContextMenuRequest): Promise<string | null>
  terminal: {
    create(cwd?: string, shell?: TerminalShell): Promise<TerminalSession>
    write(id: string, data: string): Promise<void>
    resize(id: string, cols: number, rows: number): Promise<void>
    close(id: string): Promise<void>
    onEvent(callback: (event: TerminalEvent) => void): () => void
  }
  files: {
    reveal(root: string, relative: string): Promise<void>
    list(root: string, relative: string): Promise<ProjectFile[]>
    read(root: string, relative: string): Promise<string>
  }
  platform: string
  window: {
    setTheme(theme: 'light' | 'dark'): Promise<void>
  }
  browser: {
    proceedCertificate(id: string, fingerprint: string): Promise<void>
    create(input?: string, projectId?: string | null): Promise<string>
    close(id: string): Promise<void>
    activate(id: string | null, projectId?: string | null): Promise<void>
    navigate(id: string, input: string): Promise<void>
    back(id: string): Promise<void>
    forward(id: string): Promise<void>
    reload(id: string): Promise<void>
    stop(id: string): Promise<void>
    openDevTools(id: string): Promise<void>
    inspectPoint(id: string, x: number, y: number, url: string): Promise<import('../shared/browser-annotations').BrowserPointTarget | null>
    capture(id: string): Promise<string | null>
    fingerprint(id: string): Promise<Fingerprint | null>
    setViewport(viewport: Viewport): Promise<void>
    getState(): Promise<BrowserState>
    onState(callback: (state: BrowserState) => void): () => void
  }
  services: {
    getState(): Promise<ServicesState>
    onState(callback: (state: ServicesState) => void): () => void
    restart(name: ServiceName): Promise<void>
    logs(name: ServiceName): Promise<string[]>
  }
  pickFolder(): Promise<string | null>
  openPath(target: string): Promise<string>
  saveChatFile(chatId: string, name: string): Promise<string | null>
  onShortcut(callback: (shortcut: Shortcut) => void): () => void
}

declare global {
  interface Window {
    desktop: DesktopApi
  }
}
