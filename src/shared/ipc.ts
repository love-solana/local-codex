export const IPC = {
  terminal: {
    create: 'terminal:create', write: 'terminal:write', resize: 'terminal:resize', close: 'terminal:close', event: 'terminal:event'
  },
  files: { list: 'files:list', read: 'files:read', reveal: 'files:reveal' },
  browser: {
    create: 'browser:create',
    close: 'browser:close',
    activate: 'browser:activate',
    navigate: 'browser:navigate',
    back: 'browser:back',
    forward: 'browser:forward',
    reload: 'browser:reload',
    stop: 'browser:stop',
    proceedCertificate: 'browser:proceed-certificate',
    setViewport: 'browser:set-viewport',
    capture: 'browser:capture',
    inspectPoint: 'browser:inspect-point',
    openDevTools: 'browser:open-devtools',
    fingerprint: 'browser:fingerprint',
    state: 'browser:state'
  },
  app: {
    contextMenu: 'app:context-menu',
    setTheme: 'app:set-theme',
    quoteSelection: 'app:quote-selection',
    shortcut: 'app:shortcut',
    pickFolder: 'app:pick-folder',
    openPath: 'app:open-path',
    saveChatFile: 'app:save-chat-file'
  },
  services: {
    state: 'services:state',
    restart: 'services:restart',
    logs: 'services:logs'
  }
} as const

export interface ContextMenuItem { id: string; label: string; enabled?: boolean; separator?: boolean }
export interface ContextMenuRequest { items: ContextMenuItem[]; editable: boolean; selected: boolean; standard?: boolean }

export type TerminalShell = 'powershell' | 'cmd' | 'sh'
export interface TerminalSession { id: string; cwd: string; shell: string }
export type TerminalEvent = { id: string; data: string } | { id: string; exitCode: number }
export interface ProjectFile { name: string; path: string; directory: boolean }

export type ServiceName = 'backend' | 'agent' | 'worker'

export interface ServiceStatus {
  name: ServiceName
  label: string
  url: string
  state: 'starting' | 'running' | 'error'
  error?: string
  pid?: number
}

export interface ServicesState {
  uiToken: string
  backendUrl: string
  agentUrl: string
  workerUrl: string
  services: ServiceStatus[]
}

export interface BrowserTabState {
  certificateError?: { url: string; error: string; fingerprint: string; issuer: string } | null
  certificatePending?: boolean
  loadFailure?: { url: string; code: number; description: string } | null
  insecure?: boolean
  activity?: BrowserAgentActivity | null
  projectId?: string | null
  id: string
  url: string
  title: string
  favicon: string | null
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error: string | null
}

export interface BrowserAgentActivity {
  actionId: string
  action: string
  label: string
  phase: 'running' | 'succeeded' | 'failed'
  timestamp: number
}

export interface BrowserState {
  tabs: BrowserTabState[]
  activeId: string | null
}

export interface ViewportRect {
  x: number
  y: number
  width: number
  height: number
}

export interface Viewport {
  rect: ViewportRect | null
  visible: boolean
}

export type Shortcut =
  | 'point-at-items'
  | 'focus-address'
  | 'new-tab'
  | 'close-tab'
  | 'reload'
  | 'back'
  | 'forward'
  | 'devtools'
  | 'new-chat'

export interface Fingerprint {
  userAgent: string
  webdriver: boolean
  brands: string[] | null
  languages: readonly string[]
  plugins: number
  webgl: string | null
}
