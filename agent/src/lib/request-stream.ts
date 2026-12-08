import { releaseModelRequest } from './request-cancellation'

/** A connection may disappear; the request and its output survive until Stop. */
interface Session {
  response: Promise<Response>
  chunks: Uint8Array[]
  done: boolean
  error?: unknown
  listeners: Set<() => void>
  touched: number
}
const sessions = new Map<string, Session>()
const knownRequests = new Set<string>()

export function requestStream(id: string, offset = 0): Promise<Response> | undefined {
  const session = sessions.get(id)
  if (!session) return knownRequests.has(id) ? Promise.resolve(new Response('The saved response has expired. Continue from the completed work.', { status: 410 })) : undefined
  session.touched = Date.now()
  return session.response.then((response) => {
    let cursor = offset
    let index = 0
    let skipped = 0
    let disposed = false
    let wake: (() => void) | undefined
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        for (;;) {
          if (disposed) return
          while (index < session.chunks.length) {
            const chunk = session.chunks[index++]!
            const end = skipped + chunk.length
            if (end > cursor) {
              controller.enqueue(chunk.slice(Math.max(0, cursor - skipped)))
              cursor = end; skipped = end; return
            }
            skipped = end
          }
          if (session.done) {
            if (session.error) controller.error(session.error)
            else controller.close()
            return
          }
          await new Promise<void>((resolve) => { wake = resolve; session.listeners.add(resolve) })
          if (wake) session.listeners.delete(wake)
        }
      },
      cancel() { disposed = true; if (wake) { session.listeners.delete(wake); wake() } },
    })
    return new Response(stream, { status: response.status, headers: response.headers })
  })
}

export function startRequestStream(id: string, start: () => Promise<Response>): Promise<Response> {
  const existing = requestStream(id)
  if (existing) return existing
  // Completed sessions are retained for reconnects, then cleaned up on new requests.
  for (const [key, session] of sessions) if (session.done && Date.now() - session.touched > 60 * 60_000) sessions.delete(key)
  const session: Session = { response: undefined!, chunks: [], done: false, listeners: new Set(), touched: Date.now() }
  sessions.set(id, session)
  knownRequests.add(id)
  session.response = Promise.resolve().then(start).then((response) => {
    const headers = new Headers(response.headers)
    headers.set('x-chat-resumable', 'true')
    const notify = () => { for (const listener of session.listeners) listener(); session.listeners.clear() }
    void (async () => {
      try {
        if (response.body) {
          const reader = response.body.getReader()
          for (;;) {
            const next = await reader.read()
            if (next.done) break
            session.chunks.push(next.value); notify()
          }
        }
      } catch (error) { session.error = error }
      finally { releaseModelRequest(id); session.done = true; session.touched = Date.now(); notify() }
    })()
    return new Response(null, { status: response.status, headers })
  }).catch((error) => { releaseModelRequest(id); session.done = true; session.error = error; throw error })
  return requestStream(id)!
}
