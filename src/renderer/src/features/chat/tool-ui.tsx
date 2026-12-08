import { makeAssistantToolUI } from '@assistant-ui/react'
import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui'

interface ScreenshotResult {
  kind: 'image'
  mediaType: string
  data: string
  description: string
}

// Use the same action row and expandable preview as restored browser tool calls.
const ScreenshotToolUI = makeAssistantToolUI<{ tabId?: string }, ScreenshotResult>({
  toolName: 'browser_screenshot',
  render: (props) => <ToolFallback {...props} />,
})

export const toolUIs = <ScreenshotToolUI />
