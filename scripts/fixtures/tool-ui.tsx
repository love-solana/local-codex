import { createRoot } from 'react-dom/client'
import { AssistantRuntimeProvider, useLocalRuntime } from '@assistant-ui/react'
import { toolUIs } from '@/features/chat/tool-ui'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkspacePanel } from '@/features/workspace/workspace-panel'
import { fileChangeResult } from '@shared/tool-results'
import '@/styles/globals.css'

window.desktop = { browser: { activate: async () => {} } } as never
const call = (id: string, name: string, args: Record<string, unknown>, result?: unknown, extra = {}) => ({ type: 'tool-call' as const, toolCallId: id, toolName: name, args, argsText: JSON.stringify(args), ...(result === undefined ? {} : { result }), ...extra })
const change = fileChangeResult('src/main.rs', 'E:/demo', 'fn main() {\n    println!("Hello");\n}\n', 'fn main() {\n    println!("Ready");\n    println!("Running");\n}\n', false)
const messages = [{
  id: 'preview', role: 'assistant' as const, status: { type: 'complete' as const, reason: 'stop' as const }, content: [
    { type: 'text' as const, text: 'I’ll update the entry point and run the project directly in PowerShell.' },
    call('shell-success', 'run_command', { command: 'cargo run', shell: 'powershell' }, { kind: 'shell', shell: 'powershell', command: 'cargo run', cwd: 'E:/demo', stdout: '   Compiling demo v0.1.0\n    Finished dev profile\n     Running target/debug/demo.exe\nReady\nRunning', stderr: '', exitCode: 0, durationMs: 1230, timedOut: false }),
    call('edit', 'edit_file', { path: 'src/main.rs', oldText: 'Hello', newText: 'Ready' }, change),
    { type: 'text' as const, text: 'The entry point is updated. Here is a failed command to check error presentation.' },
    call('shell-failed', 'run_command', { command: 'cargo check', shell: 'cmd' }, { kind: 'shell', shell: 'cmd', command: 'cargo check', cwd: 'E:/demo', stdout: '', stderr: 'error: could not find Cargo.toml', exitCode: 101, durationMs: 80, timedOut: false }),
    { type: 'text' as const, text: 'Browser inspection and project search use readable details too.' },
    call('search', 'search_files', { pattern: 'main', glob: '*.rs' }, 'src/main.rs:1: fn main() {'),
    call('read', 'read_file', { path: 'Cargo.toml' }, 'Cargo.toml (3 lines)\n    1| [package]\n    2| name = "demo"\n    3| version = "0.1.0"'),
  ],
}]

const mcpMessages = [{ id: 'mcp-preview', role: 'assistant' as const, status: { type: 'complete' as const, reason: 'stop' as const }, content: [
  call('mcp-connect', 'call_mcp_tool', { serverId: 'test-server', arguments: {}, name: 'catia_connect' }, 'Launched new CATIA V5 instance (CATIA V5)'),
  call('mcp-structured', 'design_server__createSketch', { plane: 'XY', radius: 100 }, { content: [{ type: 'text', text: '{"created":true,"radius":100}' }], structuredContent: { created: true, radius: 100 } }),
  call('mcp-discover', 'discover_mcp_tools', { serverId: 'test-server' }, [{ name: 'sample_tool', description: 'A test tool' }]),
  call('mcp-failed', 'call_mcp_tool', { serverId: 'other-server', name: 'export_document', arguments: { format: 'STEP' } }, { error: 'Document is unavailable' }),
  call('unknown', 'validate_mesh_geometry', { tolerance: 0.01 }, { valid: true }),
] }]

function Preview() {
  const state = new URLSearchParams(window.location.search).get('state')
  const screenshot = (window as unknown as { screenshotFixture?: unknown }).screenshotFixture
  const initialMessages = state === 'screenshots' ? [{ id: 'screenshots', role: 'assistant' as const, status: { type: 'complete' as const, reason: 'stop' as const }, content: [call('inspect-page', 'browser_snapshot', {}, { text: 'Demo webpage' }), call('capture-page', 'browser_screenshot', {}, screenshot), call('failed-capture', 'browser_screenshot', {}, { error: 'The site failed to load' }, { isError: true })] }] : state === 'long-list' ? [{ id: 'long-list', role: 'assistant' as const, status: { type: 'complete' as const, reason: 'stop' as const }, content: Array.from({ length: 23 }, (_, index) => call(`long-${index}`, index % 2 ? 'browser_snapshot' : 'browser_click', { ref: `e${index + 1}` }, { clicked: `e${index + 1}` })) }] : state === 'streaming' ? [] : state === 'approval' ? [{ id: 'approval', role: 'assistant' as const, status: { type: 'requires-action' as const, reason: 'tool-calls' as const }, content: [call('approve-shell', 'run_command', { command: 'cargo run', shell: 'powershell' }, undefined, { approval: { id: 'approval-one' } })] }] : messages
  const runtime = useLocalRuntime({ async *run() {
    if (state !== 'streaming') { yield { content: [{ type: 'text', text: 'Preview only' }] }; return }
    const wait = () => new Promise<void>(resolve => Object.assign(window, { advanceToolPreview: resolve }))
    const first = call('browse-live', 'browser_open', { url: 'https://example.test' })
    const done = { ...first, result: { url: 'https://example.test' } }
    const click = call('click-live', 'browser_click', { ref: 'e1' })
    yield { content: [first] }; await wait()
    yield { content: [done] }; await wait()
    yield { content: [done, click] }; await wait()
    const completed = [done, { ...click, result: { clicked: 'e1' } }]
    yield { content: completed }; await wait()
    yield { content: [...completed, { type: 'text', text: 'Streaming response begins.' }] }; await wait()
    yield { content: [...completed, { type: 'text', text: 'Streaming response begins. Finished.' }] }
  } }, { initialMessages: state === 'mcp' ? mcpMessages : initialMessages })
  Object.assign(window, { startToolPreview: () => runtime.thread.append({ role: 'user', content: [{ type: 'text', text: 'Browse and click' }] }) })
  return <TooltipProvider><AssistantRuntimeProvider runtime={runtime}>{toolUIs}<div className="flex h-screen flex-col bg-background text-foreground"><header className="border-b px-4 py-2 text-xs text-muted-foreground">Tool activity preview · fixture data</header><div className="grid min-h-0 flex-1 grid-cols-2"><div className="min-h-0 border-e"><Thread /></div><WorkspacePanel /></div></div></AssistantRuntimeProvider></TooltipProvider>
}
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<Preview />)
