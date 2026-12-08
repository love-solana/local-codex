import { create } from 'zustand'
import type { BrowserAnnotation, BrowserPointTarget } from '@shared/browser-annotations'
import { rememberAnnotationFile } from '@shared/browser-annotations'
import { useWorkspace } from '@/features/workspace/store'

interface PxpState {
  chat: string
  drafts: Record<string, BrowserAnnotation[]>
  picking: { tabId: string; url: string; image: string } | null
  busy: boolean
  error: string | null
  start(tabId: string, url: string): Promise<void>
  stop(): void
  save(target: BrowserPointTarget, comment: string): Promise<void>
  update(id: string, comment: string): void
  remove(id: string): void
}
export const annotationFilename = (id: string) => `pxp-${id}.png`
export const usePxp = create<PxpState>((set, get) => ({
  chat: '', drafts: {}, picking: null, busy: false, error: null,
  async start(tabId, url) {
    if (get().busy) return
    if (get().picking?.tabId === tabId) { get().stop(); return }
    set({ busy: true, error: null })
    const chat = get().chat
    try {
      const image = await window.desktop.browser.capture(tabId)
      if (!image) throw new Error('The page is not visible yet. Wait for it to load and try again.')
      if (get().chat === chat && useWorkspace.getState().activeId === tabId) set({ picking: { tabId, url, image } })
    } catch (error) { set({ error: error instanceof Error ? error.message : 'Could not capture the page.' }) }
    finally { set({ busy: false }) }
  },
  stop: () => set({ picking: null, error: null }),
  async save(target, comment) {
    const { picking, chat, drafts } = get()
    if (!picking || !comment.trim() || get().busy) return
    set({ busy: true, error: null })
    try {
      const number = Math.max(0, ...(drafts[chat] ?? []).map((item) => item.number)) + 1
      const screenshot = await markScreenshot(picking.image, target.rect, number)
      if (get().chat !== chat || get().picking !== picking) return
      const annotation: BrowserAnnotation = { id: crypto.randomUUID(), number, tabId: picking.tabId, target, comment: comment.trim(), screenshot, createdAt: new Date().toISOString() }
      rememberAnnotationFile(annotationFilename(annotation.id), annotation)
      set((state) => ({ drafts: { ...state.drafts, [chat]: [...(state.drafts[chat] ?? []), annotation] } }))
    } catch (error) { set({ error: error instanceof Error ? error.message : 'Could not save the annotation.' }) }
    finally { set({ busy: false }) }
  },
  update(id, comment) {
    set((state) => ({ drafts: { ...state.drafts, [state.chat]: (state.drafts[state.chat] ?? []).map((item) => {
      if (item.id !== id) return item
      const updated = { ...item, comment }
      rememberAnnotationFile(annotationFilename(id), updated)
      return updated
    }) } }))
  },
  remove(id) { set((state) => ({ drafts: { ...state.drafts, [state.chat]: (state.drafts[state.chat] ?? []).filter((item) => item.id !== id) } })) },
}))

async function markScreenshot(src: string, rect: BrowserPointTarget['rect'], number: number): Promise<string> {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Screenshot rendering is unavailable.')
  ctx.drawImage(image, 0, 0)
  const x = rect.x * canvas.width, y = rect.y * canvas.height
  const radius = Math.max(12, canvas.width / 65)
  ctx.strokeStyle = '#2788ff'; ctx.lineWidth = Math.max(2, canvas.width / 400)
  ctx.strokeRect(x + 1, y + 1, Math.max(2, rect.width * canvas.width - 2), Math.max(2, rect.height * canvas.height - 2))
  const cx = Math.min(canvas.width - radius, Math.max(radius, x + radius)), cy = Math.min(canvas.height - radius, Math.max(radius, y))
  ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fillStyle = '#2788ff'; ctx.fill()
  ctx.fillStyle = '#fff'; ctx.font = `600 ${radius}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(number), cx, cy)
  return canvas.toDataURL('image/png')
}
