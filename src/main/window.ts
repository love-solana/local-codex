import { join } from 'node:path'
import { app, BrowserWindow, Menu, shell } from 'electron'

export const TITLEBAR_HEIGHT = 32
const BACKGROUND = '#151517'
const TITLEBAR_BACKGROUND = '#1b1b1e'

export function createMainWindow(): BrowserWindow {
  const isMac = process.platform === 'darwin'

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    // Keep startup visible even if Chromium never emits ready-to-show.
    show: true,
    backgroundColor: BACKGROUND,
    title: 'BuildX',
    icon: join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'build/icon.png'),
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarOverlay: { color: TITLEBAR_BACKGROUND, symbolColor: '#a2a4a6', height: TITLEBAR_HEIGHT } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  if (app.isPackaged) {
    Menu.setApplicationMenu(null)
    win.removeMenu()
  } else {
    const menu = Menu.buildFromTemplate([
      {
        label: 'Application',
        submenu: [{ label: 'Developer Tools', accelerator: 'Ctrl+Shift+L', click: () => win.webContents.toggleDevTools() }]
      },
      { label: 'Edit', role: 'editMenu' }
    ])
    Menu.setApplicationMenu(menu)
    if (!isMac) {
      win.setMenu(menu)
      win.setMenuBarVisibility(true)
    }
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  const loaded = devUrl ? win.loadURL(devUrl) : win.loadFile(join(__dirname, '../renderer/index.html'))
  void loaded.catch((error) => console.error('[window] Failed to load the application:', error))

  return win
}
