import {
  AppWindow, ArrowDownUp, Braces, Camera, CheckSquare, Clock3,
  FilePenLine, FilePlus2, FileSearch, FileText, FolderSearch, Globe,
  Keyboard, ListFilter, MousePointer2, ScanText, Monitor, Terminal,
  TextCursorInput, Timer, Wrench, type LucideIcon,
} from 'lucide-react'

interface ToolPresentation {
  title: string
  running: string
  complete: string
  icon: LucideIcon
}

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

export function getToolPresentation(toolName: string): ToolPresentation {
  return Object.hasOwn(presentations, toolName) ? presentations[toolName] : {
    title: 'Assistant action',
    running: 'Working on action',
    complete: 'Action completed',
    icon: Wrench,
  }
}
