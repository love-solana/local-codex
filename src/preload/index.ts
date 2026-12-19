import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IPC,
  type BrowserState,
  type Fingerprint,
  type ServiceName,
  type ServicesState,
  type Shortcut,
  type Viewport
} from '@shared/ipc'
import type { TerminalSession, TerminalShell, TerminalEvent, ProjectFile } from '@shared/ipc'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  onQuoteSelection: (callback: (text: string) => void) => subscribe(IPC.app.quoteSelection, callback),
  contextMenu: (request: import('@shared/ipc').ContextMenuRequest): Promise<string | null> => ipcRenderer.invoke(IPC.app.contextMenu, request),
  terminal: {
    create: (cwd?: string, shell?: TerminalShell): Promise<TerminalSession> => ipcRenderer.invoke(IPC.terminal.create, cwd, shell),
    write: (id: string, data: string): Promise<void> => ipcRenderer.invoke(IPC.terminal.write, id, data),
    resize: (id: string, cols: number, rows: number): Promise<void> => ipcRenderer.invoke(IPC.terminal.resize, id, cols, rows),
    close: (id: string): Promise<void> => ipcRenderer.invoke(IPC.terminal.close, id),
    onEvent: (callback: (event: TerminalEvent) => void) => subscribe(IPC.terminal.event, callback)
  },
  files: {
    reveal: (root: string, relative: string): Promise<void> => ipcRenderer.invoke(IPC.files.reveal, root, relative),
    list: (root: string, relative: string): Promise<ProjectFile[]> => ipcRenderer.invoke(IPC.files.list, root, relative),
    read: (root: string, relative: string): Promise<string> => ipcRenderer.invoke(IPC.files.read, root, relative)
  },
  platform: process.platform,
  window: {
    setTheme: (theme: 'light' | 'dark'): Promise<void> => ipcRenderer.invoke(IPC.app.setTheme, theme)
  },
  browser: {
    proceedCertificate: (id: string, fingerprint: string): Promise<void> => ipcRenderer.invoke(IPC.browser.proceedCertificate, id, fingerprint),
    create: (input?: string, projectId?: string | null): Promise<string> => ipcRenderer.invoke(IPC.browser.create, input, projectId),
    close: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browser.close, id),
    activate: (id: string | null, projectId?: string | null): Promise<void> => ipcRenderer.invoke(IPC.browser.activate, id, projectId),
    navigate: (id: string, input: string): Promise<void> =>
      ipcRenderer.invoke(IPC.browser.navigate, id, input),
    back: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browser.back, id),
    forward: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browser.forward, id),
    reload: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browser.reload, id),
    stop: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browser.stop, id),
    openDevTools: (id: string): Promise<void> => ipcRenderer.invoke(IPC.browser.openDevTools, id),
    inspectPoint: (id: string, x: number, y: number, url: string): Promise<import('../shared/browser-annotations').BrowserPointTarget | null> => ipcRenderer.invoke(IPC.browser.inspectPoint, id, x, y, url),
    capture: (id: string): Promise<string | null> => ipcRenderer.invoke(IPC.browser.capture, id),
    fingerprint: (id: string): Promise<Fingerprint | null> =>
      ipcRenderer.invoke(IPC.browser.fingerprint, id),
    setViewport: (viewport: Viewport): Promise<void> =>
      ipcRenderer.invoke(IPC.browser.setViewport, viewport),
    getState: (): Promise<BrowserState> => ipcRenderer.invoke(IPC.browser.state),
    onState: (callback: (state: BrowserState) => void) => subscribe(IPC.browser.state, callback)
  },
  services: {
    getState: (): Promise<ServicesState> => ipcRenderer.invoke(IPC.services.state),
    onState: (callback: (state: ServicesState) => void) => subscribe(IPC.services.state, callback),
    restart: (name: ServiceName): Promise<void> => ipcRenderer.invoke(IPC.services.restart, name),
    logs: (name: ServiceName): Promise<string[]> => ipcRenderer.invoke(IPC.services.logs, name)
  },
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke(IPC.app.pickFolder),
  openPath: (target: string): Promise<string> => ipcRenderer.invoke(IPC.app.openPath, target),
  saveChatFile: (chatId: string, name: string): Promise<string | null> => ipcRenderer.invoke(IPC.app.saveChatFile, chatId, name),
  onShortcut: (callback: (shortcut: Shortcut) => void) => subscribe(IPC.app.shortcut, callback)
}

contextBridge.exposeInMainWorld('desktop', api)
