import type { BrowserState, Fingerprint, ServiceName, ServicesState, Shortcut, Viewport } from '../shared/ipc'

export interface DesktopApi {
  platform: string
  browser: {
    create(input?: string): Promise<string>
    close(id: string): Promise<void>
    activate(id: string | null): Promise<void>
    navigate(id: string, input: string): Promise<void>
    back(id: string): Promise<void>
    forward(id: string): Promise<void>
    reload(id: string): Promise<void>
    stop(id: string): Promise<void>
    openDevTools(id: string): Promise<void>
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
  onShortcut(callback: (shortcut: Shortcut) => void): () => void
}

declare global {
  interface Window {
    desktop: DesktopApi
  }
}
