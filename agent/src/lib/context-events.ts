import type { UIMessageChunk } from 'ai'

type Event = { type: 'data-context-compaction'; id: string; data: { state: 'running' | 'complete' | 'failed' } }
const KEY = Symbol.for('ebb.contextEvents')
type Store = Map<string, { events: Map<string, Event>; listeners: Set<(event: Event) => void> }>
const globalStore = globalThis as typeof globalThis & { [KEY]?: Store }
const store = globalStore[KEY] ??= new Map()
function entry(id: string) {
  let value = store.get(id)
  if (!value) { value = { events: new Map(), listeners: new Set() }; store.set(id, value) }
  if (store.size > 200) for (const [key, item] of store) if (!item.listeners.size && key !== id) { store.delete(key); break }
  return value
}
export function compactionEvent(requestId: string | null | undefined, id: string, state: 'running' | 'complete' | 'failed') {
  if (!requestId) return
  const value = entry(requestId)
  const event: Event = { type: 'data-context-compaction', id, data: { state } }
  value.events.set(id, event)
  for (const listener of value.listeners) listener(event)
}

/** Persist compaction notices as message parts, after the message's start event. */
export function withCompactionEvents(source: ReadableStream<UIMessageChunk>, requestId: string): ReadableStream<UIMessageChunk> {
  const reader = source.getReader()
  const value = entry(requestId)
  let closed = false
  let started = false
  let listener: (event: Event) => void
  return new ReadableStream({
    start(controller) {
      listener = (event) => { if (started && !closed) controller.enqueue(event) }
      value.listeners.add(listener)
      void (async () => {
        try {
          for (;;) {
            const next = await reader.read()
            if (closed) return
            if (next.done) { closed = true; value.listeners.delete(listener); controller.close(); return }
            controller.enqueue(next.value)
            if (next.value.type === 'start') {
              started = true
              for (const event of value.events.values()) controller.enqueue(event)
            }
            // A durable model step resets its provisional UI parts on startup.
            // Compaction may have completed before that reset reaches the stream.
            if (started && String(next.value.type) === 'reset-step') {
              for (const event of value.events.values()) controller.enqueue(event)
            }
          }
        } catch (error) { if (!closed) { closed = true; value.listeners.delete(listener); controller.error(error) } }
      })()
    },
    cancel(reason) { closed = true; value.listeners.delete(listener); void reader.cancel(reason).catch(() => {}) }
  })
}
