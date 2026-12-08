import { join } from 'node:path'
import { app, BrowserWindow, shell } from 'electron'

export const TITLEBAR_HEIGHT = 32
const BACKGROUND = '#131313'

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
      : { titleBarOverlay: { color: BACKGROUND, symbolColor: '#a3a3a3', height: TITLEBAR_HEIGHT } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.removeMenu()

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
