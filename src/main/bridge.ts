import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { BrowserAutomation } from './browser/automation'
import type { BrowserManager } from './browser/browser-manager'

const MAX_BODY = 1_000_000

/**
 * Loopback HTTP endpoint the agent service uses to drive the built-in browser.
 * Every request must carry the internal token; the renderer never talks to it.
 */
export class BrowserBridge {
  private server: http.Server | null = null
  private automation: BrowserAutomation | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly token: string) {}

  attach(browser: BrowserManager): void {
    this.automation = new BrowserAutomation(browser)
  }

  detach(): void {
    this.automation = null
  }

  async listen(): Promise<string> {
    this.server = http.createServer((req, res) => void this.handle(req, res))
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
  }

  close(): void {
    this.server?.close()
    this.server = null
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Bearer ${this.token}`) return send(401, { error: 'Missing or invalid token' })
    const match = /^\/browser\/([a-z]+)$/.exec(req.url ?? '')
    if (req.method !== 'POST' || !match) return send(404, { error: 'Not found' })
    if (!this.automation) return send(503, { error: 'The browser window is not open.' })

    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > MAX_BODY) return send(413, { error: 'Request too large' })
    }
    let body: Record<string, unknown>
    try {
      body = raw ? JSON.parse(raw) : {}
    } catch {
      return send(400, { error: 'Invalid JSON' })
    }

    const automation = this.automation
    // Serialize actions: concurrent clicks/typing on one page interleave badly.
    const task = this.queue.then(() => automation.handle(match[1], body))
    this.queue = task.catch(() => {})
    try {
      send(200, await task)
    } catch (err) {
      send(400, { error: (err as Error).message })
    }
  }
}
