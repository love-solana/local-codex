import { z } from 'zod'

/**
 * Pure tool metadata shared by the in-memory chat agent and the durable workflow
 * agent. Must stay free of Node APIs: workflow code imports it.
 */
export interface ToolDef {
  description: string
  inputSchema: z.ZodType
  /** Requires user approval unless the conversation runs with "Approve for me". */
  risky?: boolean
  /** Needs a project folder. */
  project?: boolean
  modes: ('chat' | 'agent')[]
}

const ref = z.string().describe('Element ref from the latest browser_snapshot, e.g. "e12"')
const tabId = z.string().optional().describe('Browser tab id; defaults to the active tab')

export const TOOL_DEFS = {
  browser_tabs: {
    description: 'List the open browser tabs with their ids, titles and URLs.',
    inputSchema: z.object({}),
    modes: ['chat', 'agent']
  },
  browser_open: {
    description:
      'Open a URL (or a search query) in the built-in browser shown to the user. Uses the active tab unless newTab is true.',
    inputSchema: z.object({ url: z.string(), newTab: z.boolean().optional(), tabId }),
    modes: ['chat', 'agent']
  },
  browser_history: {
    description: 'Go back, forward or reload in a browser tab.',
    inputSchema: z.object({ action: z.enum(['back', 'forward', 'reload']), tabId }),
    modes: ['chat', 'agent']
  },
  browser_snapshot: {
    description:
      'Read the current page as a list of visible, interactive elements with refs (e1, e2, ...) plus headings and text. Call this before clicking or typing, and again after the page changes.',
    inputSchema: z.object({ tabId, maxItems: z.number().int().min(20).max(1500).optional() }),
    modes: ['chat', 'agent']
  },
  browser_click: {
    description: 'Click an element by its exact latest snapshot ref. Also supports app certificate-warning button refs; click Proceed only when the user explicitly authorized that site.',
    inputSchema: z.object({ ref, double: z.boolean().optional(), tabId }),
    modes: ['chat', 'agent']
  },
  browser_type: {
    description: 'Focus an input/textarea/contenteditable by ref, replace its text, and optionally press Enter.',
    inputSchema: z.object({ ref, text: z.string(), submit: z.boolean().optional(), tabId }),
    modes: ['chat', 'agent']
  },
  browser_fill_form: {
    description: 'Fill several form fields at once. Checkboxes and radios take "true"/"false"; selects take the option label or value.',
    inputSchema: z.object({ fields: z.array(z.object({ ref, value: z.string() })).min(1), tabId }),
    modes: ['chat', 'agent']
  },
  browser_select: {
    description: 'Choose option(s) in a <select> by label or value.',
    inputSchema: z.object({ ref, values: z.array(z.string()).min(1), tabId }),
    modes: ['chat', 'agent']
  },
  browser_press_key: {
    description: 'Press a key or chord in the page, e.g. "Enter", "Escape", "Tab", "ArrowDown", "Control+a".',
    inputSchema: z.object({ key: z.string(), tabId }),
    modes: ['chat', 'agent']
  },
  browser_scroll: {
    description: 'Scroll the page (up/down by screens) or scroll an element ref into view.',
    inputSchema: z.object({ direction: z.enum(['up', 'down']).optional(), amount: z.number().optional(), ref: ref.optional(), tabId }),
    modes: ['chat', 'agent']
  },
  browser_wait: {
    description: 'Wait for text to appear on the page, or for a number of milliseconds (max 30000).',
    inputSchema: z.object({ text: z.string().optional(), ms: z.number().int().min(0).max(30000).optional(), tabId }),
    modes: ['chat', 'agent']
  },
  browser_read_text: {
    description: 'Get the readable text content of the current page (for reading articles, results, prices, etc).',
    inputSchema: z.object({ tabId, maxChars: z.number().int().min(500).max(100000).optional() }),
    modes: ['chat', 'agent']
  },
  browser_screenshot: {
    description: 'Capture the current visible browser viewport as an image you can inspect. Use when visual layout, images, charts, or the exact on-screen state matter. The captured image is also shown to the user in the browser action chain.',
    inputSchema: z.object({ tabId }),
    modes: ['chat', 'agent']
  },
  browser_evaluate: {
    description: 'Run a JavaScript expression in the page and return its JSON-serializable result.',
    inputSchema: z.object({ expression: z.string(), tabId }),
    risky: true,
    modes: ['agent']
  },
  web_fetch: {
    description: 'Fetch a URL over HTTP and return its text (HTML is converted to plain text). Does not use the visible browser.',
    inputSchema: z.object({ url: z.string().url(), maxChars: z.number().int().min(500).max(200000).optional() }),
    modes: ['chat', 'agent']
  },
  list_files: {
    description: 'List files and folders in the project (relative paths). Skips node_modules, .git and build output.',
    inputSchema: z.object({ path: z.string().optional(), depth: z.number().int().min(1).max(6).optional() }),
    project: true,
    modes: ['chat', 'agent']
  },
  read_file: {
    description: 'Read a text file from the project. Returns numbered lines; use offset/limit for large files.',
    inputSchema: z.object({ path: z.string(), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(4000).optional() }),
    project: true,
    modes: ['chat', 'agent']
  },
  search_files: {
    description: 'Search project files for a regular expression. Returns matching lines with paths and line numbers.',
    inputSchema: z.object({ pattern: z.string(), glob: z.string().optional().describe('e.g. "*.ts"'), maxResults: z.number().int().min(1).max(500).optional() }),
    project: true,
    modes: ['chat', 'agent']
  },
  write_file: {
    description: 'Create or overwrite a project file, including Python/Rust/JS source code. Always use this instead of Python open/write or shell redirection to create source files. Saves a reviewable file diff.',
    inputSchema: z.object({ path: z.string(), content: z.string() }),
    risky: true,
    project: true,
    modes: ['chat', 'agent']
  },
  edit_file: {
    description: 'Edit a project source file by replacing an exact, unique snippet. Prefer this over writing files through Python or shell scripts. Saves a reviewable file diff.',
    inputSchema: z.object({ path: z.string(), oldText: z.string().min(1), newText: z.string(), replaceAll: z.boolean().optional() }),
    risky: true,
    project: true,
    modes: ['chat', 'agent']
  },
  run_command: {
    description: 'Run a command directly in the project folder. Supports PowerShell and CMD on Windows, sh elsewhere. Use this for cargo, npm, git, builds and system commands instead of Python subprocess. Returns stdout, stderr and exit code.',
    inputSchema: z.object({ command: z.string(), shell: z.enum(['powershell', 'cmd', 'sh']).optional().describe('Default: powershell on Windows, sh elsewhere'), cwd: z.string().optional().describe('Working directory relative to the project; defaults to project root'), timeoutSecs: z.number().int().min(1).max(1800).optional() }),
    risky: true,
    project: true,
    modes: ['chat', 'agent']
  },
  run_python: {
    description: 'Run Python 3 for calculations and data processing. For shell commands, builds or programs such as cargo/npm/git, use run_command directly instead of subprocess.',
    inputSchema: z.object({ code: z.string(), timeoutSecs: z.number().int().min(1).max(600).optional() }),
    risky: true,
    modes: ['chat', 'agent']
  },
  read_files_by_python: {
    description: 'Analyze uploaded CSV/TSV/Excel files locally using Python code in the app worker, with pandas as pd, numpy as np, openpyxl, Path, INPUT_DIR, INPUT_FILES (Paths), and OUTPUT_DIR already available. Works without a project. For million-row CSVs use pd.read_csv(..., chunksize=100000) and aggregate chunks. For large XLSX use openpyxl.load_workbook(..., read_only=True, data_only=True) and iter_rows(values_only=True); process all relevant sheets. Print only concise results or small tables, never the entire dataset. Write downloadable CSV/XLSX files to OUTPUT_DIR; generated files appear automatically in chat. Excel worksheets have a 1,048,576-row limit: use CSV or split sheets for larger exports. Use actual input filenames from INPUT_FILES, not guessed paths. The input is Python code, not shell commands.',
    inputSchema: z.object({ code: z.string().min(1), timeoutSecs: z.number().int().min(1).max(1800).optional() }),
    risky: true,
    modes: ['chat', 'agent']
  },
  schedule_task: {
    description:
      'Create a scheduled task. Use cron for recurring tasks or @ followed by an ISO date for one-time tasks. Specify the user timezone as an IANA name. Runs an agent call or durable workflow, e.g. "0 9 * * 1-5" for weekdays at 9:00.',
    inputSchema: z.object({ name: z.string().min(1), schedule: z.string().min(1), prompt: z.string().min(1), timezone: z.string().optional(), execution: z.enum(['call', 'workflow']).optional() }),
    risky: true,
    modes: ['chat', 'agent']
  }
} satisfies Record<string, ToolDef>

export type ToolName = keyof typeof TOOL_DEFS

export interface ToolContext {
  projectId?: string | null
  projectPath?: string | null
  threadId?: string | null
  turnId?: string | null
  requestId?: string | null
  retryLimit?: number
  providerId?: string | null
  modelId?: string | null
}

export function toolNamesFor(mode: 'chat' | 'agent', hasProject: boolean): ToolName[] {
  return (Object.keys(TOOL_DEFS) as ToolName[]).filter((name) => {
    const def: ToolDef = TOOL_DEFS[name]
    return def.modes.includes(mode) && (hasProject || !def.project)
  })
}
