import { spawn } from 'node:child_process'
import type { ShellResult } from '../../../src/shared/tool-results'

export function shellInvocation(command: string, shell: ShellResult['shell']) {
  if (shell === 'powershell') return { executable: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding;\n${command}\nif ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`] }
  if (shell === 'cmd') return { executable: 'cmd.exe', args: ['/d', '/s', '/c', `"${command}"`] }
  return { executable: 'sh', args: ['-c', command] }
}

export function runShell(command: string, cwd: string, timeoutSecs: number, shell: ShellResult['shell'] = process.platform === 'win32' ? 'powershell' : 'sh', signal?: AbortSignal): Promise<ShellResult> {
  signal?.throwIfAborted()
  if (process.platform !== 'win32' && shell !== 'sh') throw new Error(`${shell} is only available on Windows. Use sh on this host.`)
  const { executable, args } = shellInvocation(command, shell)
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const child = spawn(executable, args, { cwd, windowsHide: true, windowsVerbatimArguments: shell === 'cmd' })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let outputTruncated = false
    const append = (current: string, chunk: string) => {
      if (current.length + chunk.length > 60_000) outputTruncated = true
      return (current + chunk).slice(0, 60_000)
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout = append(stdout, chunk) })
    child.stderr.on('data', (chunk: string) => { stderr = append(stderr, chunk) })
    const finish = (exitCode: number | null, error?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      resolve({ kind: 'shell', shell, command, cwd, stdout, stderr, exitCode, timedOut, outputTruncated, durationMs: Date.now() - startedAt, ...(error ? { error } : {}) })
    }
    const stop = () => {
      timedOut = true
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        killer.on('error', () => { child.kill() })
      } else child.kill('SIGKILL')
    }
    const timer = setTimeout(stop, timeoutSecs * 1000)
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    child.on('close', (code) => finish(code))
    child.on('error', (err) => finish(null, `Failed to start ${shell}: ${err.message}`))
  })
}
