import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { IPty } from 'node-pty'
import type { TerminalEvent, TerminalSession, TerminalShell } from '@shared/ipc'

export class TerminalManager {
  private sessions = new Map<string, IPty>()
  constructor(private emit: (event: TerminalEvent) => void) {}

  create(cwd?: string, shell?: TerminalShell): TerminalSession {
    // Load native bindings only when requested so a missing binary is reported
    // by the terminal panel rather than preventing the desktop app from starting.
    const { spawn } = require('node-pty') as typeof import('node-pty')
    if (this.sessions.size >= 20) throw new Error('Close a terminal before opening more (maximum 20).')
    const directory = realpathSync(cwd || homedir())
    if (!statSync(directory).isDirectory()) throw new Error('Terminal working directory must be a folder.')
    let executable: string
    let args: string[] = []
    if (process.platform === 'win32') {
      if (shell === 'cmd') executable = process.env.ComSpec || 'cmd.exe'
      else {
        const pwsh = join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
        executable = existsSync(pwsh) ? pwsh : join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
        args = ['-NoLogo']
      }
    } else executable = process.env.SHELL || '/bin/sh'
    const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined && !key.startsWith('EBB_') && key !== 'ELECTRON_RUN_AS_NODE')) as Record<string, string>
    const processPty = spawn(executable, args, { name: 'xterm-256color', cols: 80, rows: 24, cwd: directory, env })
    const id = randomUUID()
    this.sessions.set(id, processPty)
    processPty.onData((data) => this.emit({ id, data }))
    processPty.onExit(({ exitCode }) => { this.sessions.delete(id); this.emit({ id, exitCode }) })
    return { id, cwd: directory, shell: executable.split(/[\\/]/).at(-1) || executable }
  }

  write(id: string, data: string): void {
    if (data.length > 1024 * 1024) throw new Error('Terminal input is too large.')
    this.sessions.get(id)?.write(data)
  }
  resize(id: string, cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 1 || cols > 1000 || rows > 1000) return
    this.sessions.get(id)?.resize(cols, rows)
  }
  close(id: string): void {
    const terminal = this.sessions.get(id)
    this.sessions.delete(id)
    try { terminal?.kill() } catch { /* The process may already have exited. */ }
  }
  dispose(): void { for (const id of this.sessions.keys()) this.close(id) }
}
