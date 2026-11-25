import { makeAssistantToolUI } from '@assistant-ui/react'
import { Camera } from 'lucide-react'
import { ToolActivityIcon } from '@/components/assistant-ui/elements/tool-activity-icon'

interface ScreenshotResult {
  kind: 'image'
  mediaType: string
  data: string
  description: string
}

const ScreenshotToolUI = makeAssistantToolUI<{ tabId?: string }, ScreenshotResult>({
  toolName: 'browser_screenshot',
  render: ({ result, status }) => {
    if (!result?.data) {
      return (
        <div className="my-1.5 flex items-center gap-2 text-xs text-muted-foreground">
          <ToolActivityIcon toolName="browser_screenshot" running={status.type === 'running'} />
          {status.type === 'running' ? 'Taking a screenshot…' : 'Screenshot unavailable'}
        </div>
      )
    }
    return (
      <figure className="my-2">
        <img src={`data:${result.mediaType};base64,${result.data}`} alt={result.description} className="max-h-72 rounded-lg border object-contain" />
        <figcaption className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Camera className="size-3" /> {result.description}
        </figcaption>
      </figure>
    )
  }
})

export const toolUIs = <ScreenshotToolUI />
