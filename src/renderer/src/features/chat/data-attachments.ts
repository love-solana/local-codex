import type { AttachmentAdapter } from '@assistant-ui/react'
import { annotationForFile, annotationContext } from '@shared/browser-annotations'
import { isDataFile } from '@shared/data-files'
import { useServices } from '@/lib/services'

function dataUrl(file: File, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const abort = () => { reader.abort(); reject(signal?.reason ?? new Error('Attachment cancelled')) }
    const clean = () => signal?.removeEventListener('abort', abort)
    reader.onload = () => { clean(); resolve(String(reader.result)) }
    reader.onerror = () => { clean(); reject(reader.error ?? new Error('Could not read attachment')) }
    reader.onabort = clean
    if (signal?.aborted) { abort(); return }
    signal?.addEventListener('abort', abort, { once: true })
    reader.readAsDataURL(file)
  })
}

export function dataAttachmentAdapter(initialize: () => Promise<{ remoteId: string }>): AttachmentAdapter {
  return {
    accept: '*',
    async add({ file }) {
      return { id: crypto.randomUUID(), type: file.type.startsWith('image/') ? 'image' : 'file', name: annotationForFile(file.name) ? `Browser comment ${annotationForFile(file.name)!.number}.png` : file.name,
        contentType: file.type || 'application/octet-stream', file, content: [], status: { type: 'requires-action', reason: 'composer-send' } }
    },
    async send(attachment, options) {
      let url: string
      if (isDataFile(attachment.name)) {
        const { remoteId } = await initialize()
        const state = useServices.getState().state
        if (!state) throw new Error('Services are still starting')
        const response = await fetch(`${state.agentUrl}/api/threads/${encodeURIComponent(remoteId)}/files?name=${encodeURIComponent(attachment.name)}`, {
          method: 'POST', headers: { Authorization: `Bearer ${state.uiToken}`, 'Content-Type': 'application/octet-stream' },
          body: attachment.file, signal: options?.signal
        })
        if (!response.ok) throw new Error(`Could not upload ${attachment.name}: ${(await response.text()).slice(0, 300)}`)
        url = (await response.json() as { url: string }).url
      } else {
        url = await dataUrl(attachment.file, options?.signal)
      }
      const annotation = annotationForFile(attachment.file.name)
      return { ...attachment, status: { type: 'complete' }, content: [...(annotation ? [{ type: 'text' as const, text: annotationContext(annotation) }] : []), { type: 'file', mimeType: attachment.contentType ?? 'application/octet-stream', filename: attachment.name, data: url }] }
    },
    async remove() {}
  }
}
