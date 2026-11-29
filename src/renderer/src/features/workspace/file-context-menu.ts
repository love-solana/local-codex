import { copyText, type MenuAction } from '@/lib/context-menu'
import type { FileChangeResult } from '@shared/tool-results'

export function absoluteProjectPath(root: string, relative: string): string {
  const value = `${root.replace(/[\\/]$/, '')}/${relative}`
  return window.desktop.platform === 'win32' ? value.replace(/\//g, '\\') : value
}

export function fileMenuActions(root: string, relative: string, exists = true): MenuAction[] {
  const absolute = absoluteProjectPath(root, relative)
  return [
    { id: 'copy-relative-path', label: 'Copy relative path', run: () => copyText(relative || '.') },
    { id: 'copy-absolute-path', label: 'Copy full path', run: () => copyText(absolute) },
    { id: 'copy-file-name', label: 'Copy name', run: () => copyText((relative || root).split(/[\\/]/).at(-1) || relative) },
    { id: 'reveal-file', label: window.desktop.platform === 'win32' ? 'Show in File Explorer' : 'Show in file manager', enabled: exists, separator: true, run: () => window.desktop.files.reveal(root, relative) },
    { id: 'open-file', label: 'Open with default app', enabled: exists, run: async () => { const error = await window.desktop.openPath(absolute); if (error) throw new Error(error) } },
  ]
}

export function changeMenuActions(change: FileChangeResult): MenuAction[] {
  const before = change.lines.filter((line) => line.type !== 'added').map((line) => line.text).join('\n')
  const after = change.lines.filter((line) => line.type !== 'removed').map((line) => line.text).join('\n')
  const diff = [`--- a/${change.path}`, `+++ b/${change.path}`, ...change.lines.map((line) => `${line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}${line.text}`)].join('\n')
  return [
    { id: 'copy-diff', label: 'Copy displayed diff', run: () => copyText(diff) },
    { id: 'copy-before', label: 'Copy previous text', enabled: change.operation !== 'created', run: () => copyText(before) },
    { id: 'copy-after', label: 'Copy updated text', enabled: change.operation !== 'deleted', run: () => copyText(after) },
    ...fileMenuActions(change.projectPath, change.path, change.operation !== 'deleted'),
  ]
}
