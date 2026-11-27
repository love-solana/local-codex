import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import net from 'node:net'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { writableFilesRoot } from './chat-files'
import type { ServiceName, ServicesState, ServiceStatus } from '@shared/ipc'

interface ServiceSpec {
  name: ServiceName
  label: string
  port: number
  command: () => { cmd: string; args: string[]; cwd: string; env?: Record<string, string> } | { error: string }
}

interface Running {
  spec: ServiceSpec
  child: ChildProcess | null
  status: ServiceStatus
  logs: string[]
  restarts: number
}

const MAX_LOG_LINES = 400
const EXE = process.platform === 'win32' ? '.exe' : ''

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo
      srv.close(() => resolve(port))
    })
  })
}

function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGTERM')
}

function onPath(cmd: string): boolean {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { windowsHide: true })
  return probe.status === 0
}

/**
 * Starts and watches the local backend services: the Rust API (SQLite + cron),
 * the Python worker and the Node agent service. Ports and tokens are created
 * fresh on every launch and the services only bind to 127.0.0.1.
 */
export class ServiceSupervisor {
  filesDir = ''
  readonly uiToken = randomBytes(24).toString('hex')
  readonly internalToken = randomBytes(24).toString('hex')
  private readonly services = new Map<ServiceName, Running>()
  private stopping = false
  private listener: ((state: ServicesState) => void) | null = null
  private urls: Record<ServiceName, string> = { backend: '', agent: '', worker: '' }

  onChange(listener: (state: ServicesState) => void): void {
    this.listener = listener
  }

  state(): ServicesState {
    return {
      uiToken: this.uiToken,
      backendUrl: this.urls.backend,
      agentUrl: this.urls.agent,
      workerUrl: this.urls.worker,
      services: [...this.services.values()].map((s) => ({ ...s.status }))
    }
  }

  logs(name: ServiceName): string[] {
    return [...(this.services.get(name)?.logs ?? [])]
  }

  async start(bridgeUrl: string): Promise<void> {
    const root = app.getAppPath()
    const resources = app.isPackaged ? join(process.resourcesPath, 'services') : null
    const dataDir = join(app.getPath('userData'), 'data')
    mkdirSync(dataDir, { recursive: true })
    this.filesDir = await writableFilesRoot(join(app.isPackaged ? dirname(app.getPath('exe')) : root, 'data'), dataDir)

    const [backendPort, agentPort, workerPort] = [await freePort(), await freePort(), await freePort()]
    this.urls = {
      backend: `http://127.0.0.1:${backendPort}`,
      agent: `http://127.0.0.1:${agentPort}`,
      worker: `http://127.0.0.1:${workerPort}`
    }
    const shared = {
      EBB_DATA_DIR: dataDir,
      EBB_FILES_DIR: this.filesDir,
      EBB_UI_TOKEN: this.uiToken,
      EBB_INTERNAL_TOKEN: this.internalToken,
      EBB_BACKEND_URL: this.urls.backend,
      EBB_AGENT_URL: this.urls.agent,
      EBB_WORKER_URL: this.urls.worker,
      EBB_BRIDGE_URL: bridgeUrl
    }

    const backendExe = resources
      ? join(resources, 'backend', `ebb-backend${EXE}`)
      : [join(root, 'backend/target/release', `ebb-backend${EXE}`), join(root, 'backend/target/debug', `ebb-backend${EXE}`)].find(existsSync)
    const workerDir = resources ? join(resources, 'worker') : join(root, 'worker')
    const agentEntry = resources ? join(resources, 'agent/server/index.mjs') : join(root, 'agent/.output/server/index.mjs')

    const specs: ServiceSpec[] = [
      {
        name: 'backend',
        label: 'Rust API',
        port: backendPort,
        command: () =>
          backendExe && existsSync(backendExe)
            ? { cmd: backendExe, args: [], cwd: dataDir, env: { ...shared, EBB_PORT: String(backendPort), EBB_DB: join(dataDir, 'ebb.sqlite') } }
            : { error: 'Backend binary not found. Run "npm run build:backend".' }
      },
      {
        name: 'worker',
        label: 'Python worker',
        port: workerPort,
        command: () => {
          const bundled = resources ? join(resources, 'python-worker', `ebb-worker${EXE}`) : join(workerDir, 'runtime', 'ebb-worker', `ebb-worker${EXE}`)
          const venvPython = join(workerDir, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python')
          const env = { ...shared, EBB_WORKER_PORT: String(workerPort), PYTHONUNBUFFERED: '1' }
          if (bundled && existsSync(bundled)) return { cmd: bundled, args: [], cwd: dataDir, env }
          // The install folder may be read-only, so a packaged app keeps the venv in user data.
          const uvEnv = resources ? { ...env, UV_PROJECT_ENVIRONMENT: join(dataDir, 'worker-venv') } : env
          if (onPath('uv')) return { cmd: 'uv', args: ['run', '--project', workerDir, 'python', 'main.py'], cwd: workerDir, env: uvEnv }
          if (existsSync(venvPython)) return { cmd: venvPython, args: ['main.py'], cwd: workerDir, env }
          return { error: 'Python worker needs uv (https://docs.astral.sh/uv/) or "npm run setup:worker".' }
        }
      },
      {
        name: 'agent',
        label: 'Agent service',
        port: agentPort,
        command: () =>
          existsSync(agentEntry)
            ? {
                cmd: process.execPath,
                args: [agentEntry],
                cwd: dataDir,
                env: {
                  ...shared,
                  ELECTRON_RUN_AS_NODE: '1',
                  PORT: String(agentPort),
                  HOST: '127.0.0.1',
                  NITRO_HOST: '127.0.0.1',
                  WORKFLOW_LOCAL_DATA_DIR: join(dataDir, 'workflow-data'),
                  WORKFLOW_LOCAL_BASE_URL: this.urls.agent
                }
              }
            : { error: 'Agent service is not built. Run "npm run build:agent".' }
      }
    ]

    for (const spec of specs) {
      const running: Running = {
        spec,
        child: null,
        restarts: 0,
        logs: [],
        status: { name: spec.name, label: spec.label, url: this.urls[spec.name], state: 'starting' }
      }
      this.services.set(spec.name, running)
      this.launch(running)
    }
    this.emit()
  }

  restart(name: ServiceName): void {
    const running = this.services.get(name)
    if (!running) return
    running.restarts = 0
    if (running.child) {
      running.child.removeAllListeners('exit')
      killTree(running.child)
    }
    this.launch(running)
  }

  stop(): void {
    this.stopping = true
    for (const s of this.services.values()) if (s.child) killTree(s.child)
  }

  private emit(): void {
    this.listener?.(this.state())
  }

  private log(running: Running, line: string): void {
    running.logs.push(line)
    if (running.logs.length > MAX_LOG_LINES) running.logs.splice(0, running.logs.length - MAX_LOG_LINES)
  }

  private setStatus(running: Running, patch: Partial<ServiceStatus>): void {
    running.status = { ...running.status, ...patch }
    this.emit()
  }

  private launch(running: Running): void {
    const command = running.spec.command()
    if ('error' in command) {
      this.log(running, command.error)
      this.setStatus(running, { state: 'error', error: command.error })
      return
    }
    this.setStatus(running, { state: 'starting', error: undefined })
    const child = spawn(command.cmd, command.args, {
      cwd: command.cwd,
      env: { ...process.env, ...command.env },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    running.child = child
    const onData = (chunk: Buffer): void => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) this.log(running, line)
    }
    child.stdout?.on('data', onData)
    child.stderr?.on('data', onData)
    child.on('error', (err) => {
      this.log(running, `Failed to start: ${err.message}`)
      this.setStatus(running, { state: 'error', error: err.message })
    })
    child.on('exit', (code) => {
      running.child = null
      if (this.stopping) return
      this.log(running, `Exited with code ${code}`)
      if (running.restarts >= 5) {
        this.setStatus(running, { state: 'error', error: `Exited with code ${code}; gave up after 5 restarts` })
        return
      }
      const delay = 1000 * 2 ** running.restarts++
      this.setStatus(running, { state: 'starting', error: `Exited with code ${code}; restarting` })
      setTimeout(() => !this.stopping && this.launch(running), delay)
    })
    void this.waitHealthy(running, child)
  }

  private async waitHealthy(running: Running, child: ChildProcess): Promise<void> {
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline && running.child === child && !this.stopping) {
      try {
        const res = await fetch(`${running.status.url}/health`, { signal: AbortSignal.timeout(1500) })
        if (res.ok) {
          running.restarts = 0
          this.setStatus(running, { state: 'running', error: undefined, pid: child.pid })
          return
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 300))
    }
    if (running.child === child && !this.stopping) this.setStatus(running, { state: 'error', error: 'Did not become healthy within 2 minutes' })
  }
}
