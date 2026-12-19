import { dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { IPC, type ServiceName, type Viewport } from '@shared/ipc'
import type { BrowserManager } from './browser/browser-manager'
import type { ServiceSupervisor } from './services'
import { TerminalManager } from './terminals'
import { showAppContextMenu } from './context-menu'
import { copyFile, realpath, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { generatedFilePath } from './chat-files'

const SERVICE_NAMES: ServiceName[] = ['backend', 'agent', 'worker']

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isViewport(value: unknown): value is Viewport {
  if (!value || typeof value !== 'object') return false
  const { rect, visible } = value as Viewport
  if (typeof visible !== 'boolean') return false
  if (rect === null) return true
  return ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((rect as never)[k]))
}

function isServiceName(value: unknown): value is ServiceName {
  return SERVICE_NAMES.includes(value as ServiceName)
}

export function registerIpc(win: BrowserWindow, browser: BrowserManager, services: ServiceSupervisor): void {
  const terminals = new TerminalManager((event) => { if (!win.isDestroyed()) win.webContents.send(IPC.terminal.event, event) })
  win.on('closed', () => terminals.dispose())
  const handle = (channel: string, fn: (...args: unknown[]) => unknown): void => {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (event.sender !== win.webContents) throw new Error('Unauthorized IPC sender')
      return fn(...args)
    })
  }
  const withId = (fn: (id: string) => unknown) => (id: unknown) => {
    if (isString(id)) return fn(id)
    return undefined
  }

  handle(IPC.app.contextMenu, (request) => showAppContextMenu(win, request))
  handle(IPC.app.setTheme, (theme) => {
    if (theme !== 'light' && theme !== 'dark') return
    const dark = theme === 'dark'
    if (process.platform !== 'darwin') {
      win.setTitleBarOverlay({ color: dark ? '#1b1b1e' : '#f9fafb', symbolColor: dark ? '#a2a4a6' : '#545557' })
    }
    win.setBackgroundColor(dark ? '#151517' : '#f9fafb')
  })

  handle(IPC.browser.create, (input, projectId) => browser.create(isString(input) ? input : undefined, isString(projectId) ? projectId : projectId === null ? null : undefined))
  handle(IPC.browser.close, withId((id) => browser.close(id)))
  handle(IPC.browser.activate, (id, projectId) => browser.activate(isString(id) ? id : null, isString(projectId) ? projectId : projectId === null ? null : undefined))
  handle(IPC.browser.navigate, (id, input) => {
    if (isString(id) && isString(input)) browser.navigate(id, input)
  })
  handle(IPC.browser.back, withId((id) => browser.back(id)))
  handle(IPC.browser.forward, withId((id) => browser.forward(id)))
  handle(IPC.browser.reload, withId((id) => browser.reload(id)))
  handle(IPC.browser.stop, withId((id) => browser.stop(id)))
  handle(IPC.browser.proceedCertificate, (id, fingerprint) => {
    if (isString(id) && isString(fingerprint)) browser.proceedCertificate(id, fingerprint)
  })
  handle(IPC.browser.openDevTools, withId((id) => browser.openDevTools(id)))
  handle(IPC.browser.inspectPoint, (id, x, y, url) => {
    if (isString(id) && typeof x === 'number' && typeof y === 'number' && isString(url)) return browser.inspectPoint(id, x, y, url)
    return null
  })
  handle(IPC.browser.capture, withId((id) => browser.capture(id)))
  handle(IPC.browser.fingerprint, withId((id) => browser.fingerprint(id)))
  handle(IPC.browser.setViewport, (viewport) => {
    if (isViewport(viewport)) browser.setViewport(viewport)
  })
  handle(IPC.browser.state, () => browser.snapshot())

  handle(IPC.terminal.create, (cwd, shell) => {
    if (cwd !== undefined && !isString(cwd)) throw new Error('Invalid terminal folder')
    if (shell !== undefined && !['powershell', 'cmd', 'sh'].includes(shell as string)) throw new Error('Invalid shell')
    return terminals.create(cwd as string | undefined, shell as 'powershell' | 'cmd' | 'sh' | undefined)
  })
  handle(IPC.terminal.write, (id, data) => { if (isString(id) && typeof data === 'string') terminals.write(id, data) })
  handle(IPC.terminal.resize, (id, cols, rows) => { if (isString(id) && typeof cols === 'number' && typeof rows === 'number') terminals.resize(id, cols, rows) })
  handle(IPC.terminal.close, withId((id) => terminals.close(id)))

  const projectTarget = async (root: unknown, relative: unknown) => {
    if (!isString(root) || typeof relative !== 'string' || path.isAbsolute(relative)) throw new Error('Invalid project path')
    const base = await realpath(root)
    const target = await realpath(path.resolve(base, relative))
    const contained = path.relative(base, target)
    if (contained === '..' || contained.startsWith(`..${path.sep}`) || path.isAbsolute(contained)) throw new Error('File is outside the project')
    return target
  }
  handle(IPC.files.list, async (root, relative) => {
    const target = await projectTarget(root, relative)
    const entries = await readdir(target, { withFileTypes: true })
    return entries.filter((entry) => entry.name !== '.git').map((entry) => ({ name: entry.name, path: path.posix.join(relative as string, entry.name), directory: entry.isDirectory() })).sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name))
  })
  handle(IPC.files.reveal, async (root, relative) => { shell.showItemInFolder(await projectTarget(root, relative)) })
  handle(IPC.files.read, async (root, relative) => {
    const target = await projectTarget(root, relative)
    if ((await stat(target)).size > 10*1024 * 1024) throw new Error('Preview is limited to files up to 10 MB.')
    const content = await readFile(target, 'utf8')
    if (content.includes('\0')) throw new Error('Binary files cannot be previewed.')
    return content
  })

  handle(IPC.app.pickFolder, async () => {
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Choose a project folder' })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  handle(IPC.app.openPath, (target) => (isString(target) ? shell.openPath(target) : undefined))
  handle(IPC.app.saveChatFile, async (chatId, name) => {
    if (!isString(chatId) || !isString(name)) throw new Error('Invalid generated file')
    const source = await generatedFilePath(services.filesDir, chatId, name)
    const result = await dialog.showSaveDialog(win, { title: 'Save generated file', defaultPath: path.basename(source) })
    if (result.canceled || !result.filePath) return null
    if (path.resolve(source) !== path.resolve(result.filePath)) await copyFile(source, result.filePath)
    return result.filePath
  })

  handle(IPC.services.state, () => services.state())
  handle(IPC.services.restart, (name) => {
    if (isServiceName(name)) services.restart(name)
  })
  handle(IPC.services.logs, (name) => (isServiceName(name) ? services.logs(name) : []))
}

export function unregisterIpc(): void {
  for (const group of [IPC.browser, IPC.services, IPC.terminal, IPC.files, { a: IPC.app.pickFolder, b: IPC.app.openPath, c: IPC.app.saveChatFile, d: IPC.app.contextMenu, e: IPC.app.setTheme }]) {
    for (const channel of Object.values(group)) ipcMain.removeHandler(channel)
  }
}
