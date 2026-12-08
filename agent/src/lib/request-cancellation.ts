/** Shared by HTTP handlers and workflow steps in the local agent process. */
const KEY = Symbol.for('ebb.modelRequests')
interface ModelRequest { controller: AbortController; expires: number; runId?: string; settled?: boolean }
const globalStore = globalThis as typeof globalThis & { [KEY]?: Map<string, ModelRequest> }
const requests = globalStore[KEY] ??= new Map<string, ModelRequest>()

export function modelRequestSignal(id: string): AbortSignal {
  const now = Date.now()
  for (const [key, entry] of requests) if ((entry.settled || entry.controller.signal.aborted) && entry.expires < now) requests.delete(key)
  let entry = requests.get(id)
  if (!entry) {
    // Keep cancelled signals too: a later workflow step must not restart generation.
    entry = { controller: new AbortController(), expires: now + 65 * 60_000 }
    requests.set(id, entry)
  }
  return entry.controller.signal
}

export function cancelModelRequest(id: string): void {
  modelRequestSignal(id)
  requests.get(id)!.controller.abort(new DOMException('User stopped the response.', 'AbortError'))
}

export function registerModelRun(id: string, runId: string): void {
  modelRequestSignal(id)
  requests.get(id)!.runId = runId
}

export function cancelModelRun(runId: string): void {
  for (const [id, entry] of requests) if (entry.runId === runId) cancelModelRequest(id)
}

export function releaseModelRequest(id: string): void {
  const entry = requests.get(id)
  if (entry) { entry.settled = true; entry.expires = Date.now() + 65 * 60_000 }
}
