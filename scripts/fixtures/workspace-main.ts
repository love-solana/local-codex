import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { BrowserManager } from '../../src/main/browser/browser-manager'
import { registerIpc, unregisterIpc } from '../../src/main/ipc'
import { attachShortcuts } from '../../src/main/shortcuts'
import type { ServiceSupervisor } from '../../src/main/services'

app.setPath('userData', process.env.EBB_TEST_USER_DATA!)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1600, height: 1000, show: false, titleBarStyle: 'hidden', titleBarOverlay: { height: 32, color: '#131313', symbolColor: '#a3a3a3' }, webPreferences: { preload: join(process.env.EBB_TEST_ROOT!, 'out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } })
  const browser = new BrowserManager(win)
  const services = { state: () => ({ uiToken: '', backendUrl: '', agentUrl: '', workerUrl: '', services: [] }), logs: () => [], restart: () => {} } as unknown as ServiceSupervisor
  registerIpc(win, browser, services)
  attachShortcuts(win.webContents, win)
  win.on('closed', () => { unregisterIpc(); app.quit() })
  await win.loadURL(process.env.EBB_TEST_RENDERER!)
})
