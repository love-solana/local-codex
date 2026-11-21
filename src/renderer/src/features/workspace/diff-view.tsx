import { Fragment, useMemo, useState } from 'react'
import type { DiffLine, FileChangeResult } from '@shared/tool-results'
import { cn } from '@/lib/utils'

function changedSpan(text: string, other?: string) {
  if (other === undefined) return { before: text, changed: '', after: '' }
  let start = 0
  while (start < text.length && start < other.length && text[start] === other[start]) start++
  let end = text.length
  let otherEnd = other.length
  while (end > start && otherEnd > start && text[end - 1] === other[otherEnd - 1]) { end--; otherEnd-- }
  return { before: text.slice(0, start), changed: text.slice(start, end), after: text.slice(end) }
}

export function DiffView({ change, view }: { change: FileChangeResult; view: 'diff' | 'file' }) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const groups = useMemo(() => {
    const groups: { start: number; lines: DiffLine[]; hidden: boolean }[] = []
    let i = 0
    while (i < change.lines.length) {
      if (change.lines[i].type !== 'context' || view === 'file') { groups.push({ start: i, lines: [change.lines[i++]], hidden: false }); continue }
      const start = i
      while (i < change.lines.length && change.lines[i].type === 'context') i++
      const leading = start === 0 ? 0 : 3
      const trailing = i === change.lines.length ? 0 : 3
      const count = i - start
      if (count <= leading + trailing + 2) groups.push({ start, lines: change.lines.slice(start, i), hidden: false })
      else {
        if (leading) groups.push({ start, lines: change.lines.slice(start, start + leading), hidden: false })
        groups.push({ start: start + leading, lines: change.lines.slice(start + leading, i - trailing), hidden: true })
        if (trailing) groups.push({ start: i - trailing, lines: change.lines.slice(i - trailing, i), hidden: false })
      }
    }
    return groups
  }, [change.lines, view])
  const pairs = useMemo(() => {
    const pairs = new Map<number, string>()
    let i = 0
    while (i < change.lines.length) {
      if (change.lines[i].type !== 'removed') { i++; continue }
      const removedStart = i
      while (i < change.lines.length && change.lines[i].type === 'removed') i++
      const addedStart = i
      while (i < change.lines.length && change.lines[i].type === 'added') i++
      for (let offset = 0; offset < Math.min(addedStart - removedStart, i - addedStart); offset++) {
        pairs.set(removedStart + offset, change.lines[addedStart + offset].text)
        pairs.set(addedStart + offset, change.lines[removedStart + offset].text)
      }
    }
    return pairs
  }, [change.lines])
  return <div role="region" aria-label={`${change.path} ${view}`} className="diff-view min-w-full w-max py-1 font-mono text-xs leading-6">
    {groups.map((group) => group.hidden && !expanded.has(group.start) ? <button key={group.start} className="diff-gap block w-full px-3 py-1 text-start text-[11px] text-muted-foreground hover:text-foreground" onClick={() => setExpanded((prev) => new Set(prev).add(group.start))}>{group.lines.length} unmodified lines · expand</button> : <Fragment key={group.start}>{group.lines.map((line, offset) => {
      if (view === 'file' && line.type === 'removed') return null
      const span = changedSpan(line.text, view === 'diff' ? pairs.get(group.start + offset) : undefined)
      return <div key={offset} className={cn('diff-line flex min-w-full text-foreground', view === 'diff' && `diff-${line.type}`)}>
        {view === 'diff' && <span className="diff-gutter w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">{line.oldLine}</span>}
        <span className="diff-gutter w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">{line.newLine}</span>
        <span className="diff-gutter w-5 shrink-0 select-none text-center">{view === 'diff' ? line.type === 'added' ? '+' : line.type === 'removed' ? '−' : '' : ''}</span>
        <pre className="pr-6 whitespace-pre">{span.before}<span className={span.changed ? 'diff-word rounded-[2px]' : undefined}>{span.changed}</span>{span.after}{!line.text && ' '}</pre>
        {line.noNewline && <span className="pr-3 text-[10px] text-muted-foreground">No final newline</span>}
      </div>
    })}</Fragment>)}
    {change.truncated && <p className="p-3 font-sans text-xs text-muted-foreground">Large-file preview: some source lines are omitted.</p>}
  </div>
}
