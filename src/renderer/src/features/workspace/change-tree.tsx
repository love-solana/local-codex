import { FileTypeIcon } from '@/components/code/file-type-icon'
import { useState } from 'react'
import { ChevronDown, ChevronRight, Folder, SquareDot, SquareMinus, SquarePlus } from 'lucide-react'
import type { FileChangeResult } from '@shared/tool-results'
import { cn } from '@/lib/utils'
import { showContextMenu } from '@/lib/context-menu'
import { changeMenuActions } from './file-context-menu'

interface Node { folders: Map<string, Node>; files: FileChangeResult[] }
export function ChangeTree({ entries, selected, onSelect }: { entries: FileChangeResult[]; selected: string | null; onSelect(change: FileChangeResult): void }) {
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const root: Node = { folders: new Map(), files: [] }
  for (const entry of entries) {
    let node = root
    for (const segment of entry.path.replace(/\\/g, '/').split('/').slice(0, -1)) {
      if (!node.folders.has(segment)) node.folders.set(segment, { folders: new Map(), files: [] })
      node = node.folders.get(segment)!
    }
    node.files.push(entry)
  }
  const render = (node: Node, prefix: string, depth: number): React.ReactNode => <>
    {[...node.folders].sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => {
      const key = `${prefix}/${name}`
      const collapsed = closed.has(key)
      return <div key={key}><button aria-expanded={!collapsed} className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-start text-xs hover:bg-accent/50" style={{ paddingLeft: 8 + depth * 12 }} onClick={() => setClosed((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next })}>{collapsed ? <ChevronRight className="size-3 shrink-0" /> : <ChevronDown className="size-3 shrink-0" />}<Folder className="size-3 shrink-0 text-muted-foreground" /><span className="truncate">{name}</span><span className="ml-auto size-1 rounded-full bg-blue-400" /></button>{!collapsed && render(child, key, depth + 1)}</div>
    })}
    {node.files.sort((a, b) => a.path.localeCompare(b.path)).map((entry) => {
      const status = entry.operation === 'created' ? 'Added' : entry.operation === 'deleted' ? 'Deleted' : 'Modified'
      const Icon = entry.operation === 'created' ? SquarePlus : entry.operation === 'deleted' ? SquareMinus : SquareDot
      const color = entry.operation === 'created' ? 'text-green-500' : entry.operation === 'deleted' ? 'text-red-400' : 'text-blue-400'
      return <button onContextMenu={(event) => showContextMenu(event, [{ id: "view-diff", label: "View diff", run: () => onSelect(entry) }, ...changeMenuActions(entry)])} key={entry.id ?? entry.path} title={entry.path} onClick={() => onSelect(entry)} className={cn('flex w-full items-center gap-1.5 rounded py-1.5 pr-2 text-start text-xs hover:bg-accent/50', selected === entry.id && 'bg-accent')} style={{ paddingLeft: 8 + depth * 12 }}><FileTypeIcon name={entry.path} /><span className={cn('min-w-0 flex-1 truncate', color)}>{entry.path.split(/[\\/]/).at(-1)}</span><span className="inline-flex shrink-0 gap-1 font-mono text-[10px]"><span className="text-[#1a7f37] dark:text-[#3fb950]">+{entry.added}</span><span className="text-[#cf222e] dark:text-[#f85149]">−{entry.removed}</span></span><Icon aria-label={status} className={cn('size-3.5 shrink-0', color)} /></button>
    })}
  </>
  return <div>{render(root, '', 0)}</div>
}
