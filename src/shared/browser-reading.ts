export interface BrowserReading {
  title: string
  url: string
  captureId: string
  capturedAt: string
  scope: 'viewport' | 'document'
  ref?: string
  query?: string
  start: number
  end: number
  total: number
  hasMore: boolean
  stale: boolean
  nextCursor?: string
  previousCursor?: string
  collectionLimited?: boolean
  matchCount?: number
  text?: string
  lines?: string[]
}

/** Continuation instructions remain in the model-visible text, not only UI metadata. */
export function formatBrowserReading(tabId: string, page: BrowserReading, kind: 'snapshot' | 'text'): string {
  const tool = kind === 'snapshot' ? 'browser_snapshot' : 'browser_read_text'
  const unit = kind === 'snapshot' ? 'items' : 'characters'
  const request = (cursor: string) => `${tool}(${JSON.stringify({ tabId, cursor })})`
  const header = [
    `Tab ${tabId}: ${page.title || '(untitled)'}`, `URL: ${page.url}`,
    `Scope: ${page.scope}${page.ref ? `; region ${page.ref}` : ''}${page.scope === 'document' ? ' (rendered DOM)' : ''}`,
    `Captured: ${page.capturedAt} · ${page.captureId}`,
    `Range: ${page.start}-${page.end} of ${page.total} ${unit}. hasMore: ${page.hasMore}.`,
  ]
  if (page.query) header.push(`Query: ${JSON.stringify(page.query)}${page.matchCount !== undefined ? `; matches: ${page.matchCount}` : ''}`)
  if (page.stale) header.push('Cached capture: the page changed after this capture was taken.')
  if (page.collectionLimited) header.push('Collection capped at the DOM traversal limit.')
  const footer: string[] = []
  if (page.nextCursor) footer.push(`Next page: ${request(page.nextCursor)}`)
  if (page.previousCursor) footer.push(`Previous page: ${request(page.previousCursor)}`)
  return [...header, '', ...(kind === 'snapshot' ? page.lines ?? [] : [page.text ?? '']), ...(footer.length ? ['', ...footer] : [])].join('\n')
}
