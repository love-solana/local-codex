import { app, BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { createMainWindow } from './window'
import { BrowserManager } from './browser/browser-manager'
import { BrowserBridge } from './bridge'
import { registerIpc, unregisterIpc } from './ipc'
import { ServiceSupervisor } from './services'
import { attachShortcuts } from './shortcuts'

// A duplicate must stop before Chromium initializes the shared profile caches.
// quit() is asynchronous and would let the rest of this module run during exit.
if (!app.requestSingleInstanceLock()) app.exit(0)

// Lets external CDP clients (e.g. the chrome-devtools-mcp server) attach to the built-in browser.
const debugPort = process.env['EBB_REMOTE_DEBUGGING_PORT']
if (debugPort) app.commandLine.appendSwitch('remote-debugging-port', debugPort)

let mainWindow: BrowserWindow | null = null
const services = new ServiceSupervisor()
const bridge = new BrowserBridge(services.internalToken)

function openMainWindow(): void {
  const win = createMainWindow()
  const browser = new BrowserManager(win)
  bridge.attach(browser)
  registerIpc(win, browser, services)
  attachShortcuts(win.webContents, win)

  win.on('closed', () => {
    bridge.detach()
    unregisterIpc()
    mainWindow = null
  })
  mainWindow = win
}

app.on('second-instance', () => {
  void app.whenReady().then(() => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      openMainWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })
})

app.whenReady().then(async () => {
  app.setAppUserModelId('com.yuser1.electron-browser-builtin')
  services.onChange((state) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.services.state, state)
  })
  openMainWindow()
  await services.start(await bridge.listen())
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) openMainWindow()
  })
})

app.on('will-quit', () => {
  services.stop()
  bridge.close()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
