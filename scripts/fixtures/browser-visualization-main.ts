import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { attachShortcuts } from '../../src/main/shortcuts'
import { BrowserManager } from '../../src/main/browser/browser-manager'
import { BrowserBridge } from '../../src/main/bridge'
import { registerIpc, unregisterIpc } from '../../src/main/ipc'
import type { ServiceSupervisor } from '../../src/main/services'

app.setPath('userData', process.env.EBB_TEST_USER_DATA!)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1440, height: 960, show: false, webPreferences: {
    preload: process.env.EBB_TEST_PRELOAD || join(process.env.EBB_TEST_ROOT!, 'out/preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false
  } })
  attachShortcuts(win.webContents, win)
  const browser = new BrowserManager(win)
  const services = { state: () => ({ uiToken: '', backendUrl: '', agentUrl: '', workerUrl: '', services: [] }), logs: () => [], restart: () => {} } as unknown as ServiceSupervisor
  registerIpc(win, browser, services)
  const bridge = new BrowserBridge('visual-test-token')
  bridge.attach(browser)
  const url = await bridge.listen()
  Object.assign(globalThis, { visualTest: { win, browser, url } })
  win.on('closed', () => { bridge.close(); unregisterIpc(); app.quit() })
  await win.loadURL(process.env.EBB_TEST_RENDERER!)
  win.showInactive()
})
