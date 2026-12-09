import {
  AppWindow, ArrowDownUp, Braces, Camera, CheckSquare, Clock3,
  FilePenLine, FilePlus2, FileSearch, FileText, FolderSearch, Globe,
  Keyboard, ListFilter, MousePointer2, ScanText, Monitor, Terminal,
  TextCursorInput, Timer, Wrench, createLucideIcon, type LucideIcon,
} from 'lucide-react'

interface ToolPresentation {
  title: string
  running: string
  complete: string
  icon: LucideIcon
}

const McpConnectionIcon = createLucideIcon('McpConnection', [
  ['path', { d: 'M10 7a3 3 0 1 1-3-3h3v3Zm4 0a3 3 0 1 0 3-3h-3v3ZM10 17a3 3 0 1 0-3 3h3v-3Zm4 0a3 3 0 1 1 3 3h-3v-3Z', key: 'connections' }],
])

// Display metadata only. Tool identifiers, arguments and execution stay unchanged.
const presentations: Record<string, ToolPresentation> = {
  browser_tabs: { title: 'Browser tabs', running: 'Checking browser tabs', complete: 'Browser tabs checked', icon: AppWindow },
  browser_open: { title: 'Page navigation', running: 'Opening page', complete: 'Page opened', icon: Globe },
  browser_history: { title: 'Browser navigation', running: 'Navigating browser', complete: 'Browser navigated', icon: ArrowDownUp },
  browser_snapshot: { title: 'Page inspection', running: 'Checking page', complete: 'Page checked', icon: Monitor },
  browser_click: { title: 'Page interaction', running: 'Clicking page element', complete: 'Page element clicked', icon: MousePointer2 },
  browser_type: { title: 'Text entry', running: 'Entering text', complete: 'Text entered', icon: TextCursorInput },
  browser_fill_form: { title: 'Form entry', running: 'Filling form', complete: 'Form filled', icon: CheckSquare },
  browser_select: { title: 'Option selection', running: 'Selecting option', complete: 'Option selected', icon: ListFilter },
  browser_press_key: { title: 'Keyboard action', running: 'Pressing key', complete: 'Key pressed', icon: Keyboard },
  browser_scroll: { title: 'Page scrolling', running: 'Scrolling page', complete: 'Page scrolled', icon: ArrowDownUp },
  browser_wait: { title: 'Page wait', running: 'Waiting for page', complete: 'Page wait finished', icon: Timer },
  browser_read_text: { title: 'Page reading', running: 'Reading page text', complete: 'Page text read', icon: ScanText },
  browser_screenshot: { title: 'Screenshot', running: 'Taking screenshot', complete: 'Screenshot captured', icon: Camera },
  browser_evaluate: { title: 'Page script', running: 'Running page script', complete: 'Page script finished', icon: Braces },
  web_fetch: { title: 'Web content', running: 'Fetching web content', complete: 'Web content fetched', icon: Globe },
  http_request: { title: 'Website connection', running: 'Contacting website', complete: 'Website contacted', icon: Globe },
  list_files: { title: 'Project files', running: 'Checking project files', complete: 'Project files checked', icon: FolderSearch },
  read_file: { title: 'File reading', running: 'Reading file', complete: 'File read', icon: FileText },
  search_files: { title: 'File search', running: 'Searching files', complete: 'Files searched', icon: FileSearch },
  write_file: { title: 'File writing', running: 'Writing file', complete: 'File written', icon: FilePlus2 },
  edit_file: { title: 'File editing', running: 'Editing file', complete: 'File edited', icon: FilePenLine },
  run_command: { title: 'Command', running: 'Running command', complete: 'Command finished', icon: Terminal },
  run_python: { title: 'Python script', running: 'Running Python script', complete: 'Python script finished', icon: Braces },
  read_files_by_python: { title: 'Data analysis', running: 'Analyzing data files', complete: 'Data analysis finished', icon: Braces },
  schedule_task: { title: 'Task scheduling', running: 'Scheduling task', complete: 'Task scheduled', icon: Clock3 },
}

export function readableToolName(name: string): string {
  const words = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_\-. /]+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Assistant action'
}

export function isMcpTool(name: string): boolean {
  return name === 'call_mcp_tool' || name === 'discover_mcp_tools' || name.includes('__')
}

export function getToolPresentation(toolName: string, args: Record<string, unknown> = {}): ToolPresentation {
  if (isMcpTool(toolName)) {
    const title = toolName === 'discover_mcp_tools' ? 'Find app actions'
      : toolName === 'call_mcp_tool' ? (typeof args.name === 'string' && args.name ? readableToolName(args.name) : 'Use app action')
        : readableToolName(toolName.slice(toolName.indexOf('__') + 2))
    return { title, running: title, complete: title, icon: McpConnectionIcon }
  }
  const title = readableToolName(toolName)
  return Object.hasOwn(presentations, toolName) ? presentations[toolName] : {
    title,
    running: title,
    complete: title,
    icon: Wrench,
  }
}
