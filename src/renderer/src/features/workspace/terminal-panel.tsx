import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { RotateCw, SquareTerminal } from 'lucide-react'
import type { TerminalEvent, TerminalShell } from '@shared/ipc'
import type { WorkspaceTab } from './store'
import { useWorkspace } from './store'
import { showContextMenu, copyText } from '@/lib/context-menu'
import '@xterm/xterm/css/xterm.css'

export function TerminalPanel({ tab, active }: { tab: WorkspaceTab; active: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const sessionRef = useRef<string | null>(null)
  const fitRef = useRef<() => void>(() => {})
  const [generation, setGeneration] = useState(0)
  const [shell, setShell] = useState<TerminalShell>(window.desktop.platform === 'win32' ? 'powershell' : 'sh')
  const [title, setTitle] = useState('Starting terminal…')
  const [error, setError] = useState('')
  const [exitCode, setExitCode] = useState<number | null>(null)

  useEffect(() => {
    const element = host.current
    if (!element) return
    const api = window.desktop.terminal
    if (!api) { setError('Terminal service is unavailable. Restart the desktop app to load the updated preload.'); return }
    setError(''); setExitCode(null)
    const terminal = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: '"JetBrains Mono Variable", Consolas, monospace', scrollback: 5000, theme: { background: '#181818', foreground: '#d4d4d4', cursor: '#d4d4d4', selectionBackground: '#264f78' } })
    terminalRef.current = terminal
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.open(element)
    let id: string | null = null
    let disposed = false
    let frame = 0
    const early: TerminalEvent[] = []
    const show = (event: TerminalEvent) => {
      if ('data' in event) terminal.write(event.data)
      else { setExitCode(event.exitCode); terminal.writeln(`\r\n[Process exited with code ${event.exitCode}]`) }
    }
    const unsubscribe = api.onEvent((event) => {
      if (disposed) return
      if (!id) { if (early.length < 1000) early.push(event); return }
      if (event.id === id) show(event)
    })
    const fitTerminal = () => {
      if (disposed || !element.clientWidth || !element.clientHeight) return
      fit.fit()
      if (id) void api.resize(id, terminal.cols, terminal.rows).catch((cause) => { if (!disposed) setError(cause.message) })
    }
    const reportSize = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fitTerminal) }
    fitRef.current = () => { reportSize(); terminal.focus() }
    const observer = new ResizeObserver(reportSize)
    observer.observe(element)
    const input = terminal.onData((data) => { if (id) void api.write(id, data).catch((cause) => { if (!disposed) setError(cause.message) }) })
    void api.create(tab.projectPath, shell).then((session) => {
      if (disposed) { void api.close(session.id); return }
      id = session.id
      sessionRef.current = id
      setTitle(`${session.shell} · ${session.cwd}`)
      for (const event of early) if (event.id === id) show(event)
      early.length = 0
      reportSize(); if (element.clientWidth && element.clientHeight) terminal.focus()
    }).catch((cause) => { if (!disposed) setError(cause.message) })
    return () => {
      disposed = true; cancelAnimationFrame(frame); observer.disconnect(); unsubscribe(); input.dispose(); terminal.dispose(); fitRef.current = () => {}
      terminalRef.current = null; sessionRef.current = null
      if (id) void api.close(id).catch(() => {})
    }
  }, [tab.id, tab.projectPath, generation, shell])

  useEffect(() => { if (active) fitRef.current() }, [active])
  return <div className="flex min-h-0 flex-1 flex-col" data-slot="terminal-panel" onContextMenu={(event) => {
    const terminal = terminalRef.current
    const selection = terminal?.getSelection() || ''
    showContextMenu(event, [
      { id: 'terminal-copy', label: 'Copy selected text', enabled: Boolean(selection), run: () => copyText(selection) },
      { id: 'terminal-paste', label: 'Paste into terminal', enabled: Boolean(sessionRef.current) && exitCode === null, run: async () => { const text = await navigator.clipboard.readText(); if (terminal === terminalRef.current) { terminal?.paste(text); terminal?.focus() } } },
      { id: 'terminal-select-all', label: 'Select all terminal text', enabled: Boolean(terminal), run: () => terminal?.selectAll() },
      { id: 'terminal-clear', label: 'Clear terminal display', enabled: Boolean(terminal), separator: true, run: () => terminal?.clear() },
      { id: 'terminal-bottom', label: 'Scroll to bottom', run: () => terminal?.scrollToBottom() },
      { id: 'terminal-interrupt', label: 'Interrupt command (Ctrl+C)', enabled: Boolean(sessionRef.current) && exitCode === null, separator: true, run: () => sessionRef.current ? window.desktop.terminal.write(sessionRef.current, '\u0003') : undefined },
      { id: 'terminal-restart', label: 'Restart terminal', run: () => setGeneration((value) => value + 1) },
      { id: 'terminal-close', label: 'Close terminal tab', run: () => useWorkspace.getState().closeTab(tab.id) },
    ], { editing: false, standard: false })
  }}>
    <header className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs"><SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
      <select aria-label="Terminal shell" value={shell} onChange={(event) => setShell(event.target.value as TerminalShell)} className="rounded border bg-panel px-2 py-1">{window.desktop.platform === 'win32' ? <><option value="powershell">PowerShell</option><option value="cmd">CMD</option></> : <option value="sh">Shell</option>}</select>
      <button aria-label="Restart terminal" title="Restart terminal" onClick={() => setGeneration((value) => value + 1)} className="rounded p-1.5 hover:bg-accent"><RotateCw className="size-3.5" /></button>
    </header>
    {error && <div role="alert" className="border-b px-3 py-2 text-xs text-destructive">{error}</div>}
    {exitCode !== null && <div role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">Terminal exited · code {exitCode}. Use Restart to open a new session.</div>}
    <div ref={host} aria-label={`Terminal for ${tab.projectName || 'home folder'}`} className="min-h-0 flex-1 overflow-hidden bg-[#181818] p-2" />
  </div>
}
