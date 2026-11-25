import { createRoot } from 'react-dom/client'
import { AssistantRuntimeProvider, useLocalRuntime } from '@assistant-ui/react'
import { Thread } from '@/components/assistant-ui/elements/thread.aui'
import { TooltipProvider } from '@/components/ui/tooltip'
import { FilesPanel } from '@/features/workspace/files-panel'
import { DiffView } from '@/features/workspace/diff-view'
import { ChangeTree } from '@/features/workspace/change-tree'
import { useChatData, useChatPrefs } from '@/features/chat/chat-store'
import { fileChangeResult } from '@shared/tool-results'
import { tokenizeCode } from '@/components/code/source-code'
import '@/styles/globals.css'

const samples: Record<string, string> = {
  'export_blackwell.py': 'import pandas as pd\n\n# NVIDIA Blackwell GPU models\ndata = [\n    {\n        "Model Name": "NVIDIA B200",\n        "Memory Size": "180 GB / 192 GB",\n        "TDP": 1000,\n        "Available": True,\n    },\n]\n\nprint(data)\n',
  'workspace-main.ts': "import { app, BrowserWindow } from 'electron'\n\n// Create the workspace window\nexport function createWindow(visible: boolean) {\n  const win = new BrowserWindow({ width: 1600, height: 1000, show: visible })\n  win.loadURL('http://localhost:5173')\n  return win\n}\n",
  'example.js': 'export const ready = true;\nconsole.log("Ready");',
  'Example.java': 'public class Example {\n  public static void main(String[] args) {\n    System.out.println("Ready");\n  }\n}',
  'main.rs': 'fn main() {\n    println!("Ready");\n}',
  'main.c': '#include <stdio.h>\nint main() {\n    printf("Ready");\n    return 0;\n}',
  'app.tsx': 'export const App = () => <h1 title="Welcome">Ready</h1>;',
  'unknown.xyz': '<script>alert("display as text")</script>',
}
window.desktop = {
  browser: { activate: async () => {} },
  files: { list: async () => Object.keys(samples).map((name) => ({ name, path: name, directory: false })), read: async (_root: string, name: string) => samples[name] },
} as never
useChatData.setState({ projects: [{ id: 'code-preview', name: 'Code previews', path: 'E:/demo' }] })
useChatPrefs.setState({ projectId: 'code-preview', sidebarOpen: false })
const change = fileChangeResult('src/workspace-main.ts', 'E:/demo', samples['workspace-main.ts'].replace('1600', '1200').replace('1000', '800'), samples['workspace-main.ts'], false)
const added = fileChangeResult('src/app.tsx', 'E:/demo', '', samples['app.tsx'], true)
const markdown = ['Python source with the same colors as the Files viewer:', '```python\n' + samples['export_blackwell.py'] + '```', 'Inline `data` stays compact.', '```typescript\n' + samples['workspace-main.ts'] + '```'].join('\n\n')
function Preview() {
  const runtime = useLocalRuntime({ async *run() { yield { content: [{ type: 'text', text: markdown }] } } }, { initialMessages: [{ role: 'assistant', content: [{ type: 'text', text: markdown }] }] })
  const diff = new URLSearchParams(location.search).has('diff')
  return <TooltipProvider><AssistantRuntimeProvider runtime={runtime}><div className="grid h-screen grid-cols-2 bg-background text-foreground"><div className="min-h-0 border-r"><Thread /></div><div className="flex min-h-0 min-w-0 flex-col">{diff ? <><header className="border-b p-3 text-sm">Changes · +{change.added + added.added} −{change.removed}</header><div className="flex min-h-0 flex-1"><div className="min-w-0 flex-1 overflow-auto">{[change, added].map((entry) => <section key={entry.path}><h2 className="border-b p-3">{entry.path}</h2><DiffView change={entry} view="diff" /></section>)}</div><aside className="w-56 border-l p-2"><ChangeTree entries={[change, added]} selected={null} onSelect={() => {}} /></aside></div></> : <FilesPanel />}</div></div></AssistantRuntimeProvider></TooltipProvider>
}
// Expose the actual tokenizer for grammar and multiline regression checks.
Object.assign(window, { previewTokenize: tokenizeCode })
document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(<Preview />)
