import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useOverlay } from '@/features/workspace/use-overlay'
import { backendApi } from '@/lib/services'
import type { Project } from '@/lib/types'
import { useChatData } from './chat-store'

interface ProjectInstructionsDialogProps {
  project: Project | null
  open: boolean
  onOpenChange(open: boolean): void
}

export function ProjectInstructionsDialog({ project, open, onOpenChange }: ProjectInstructionsDialogProps) {
  const loadProjects = useChatData((s) => s.loadProjects)
  const [name, setName] = useState('')
  const [instructions, setInstructions] = useState('')
  const [saving, setSaving] = useState(false)
  useOverlay(open)

  useEffect(() => {
    if (open && project) {
      setName(project.name)
      setInstructions(project.instructions ?? '')
    }
  }, [open, project])

  const save = async (): Promise<void> => {
    if (!project) return
    setSaving(true)
    try {
      await backendApi(`/projects/${project.id}`, { method: 'PATCH', body: { name: name.trim() || project.name, instructions } })
      await loadProjects()
      onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex w-[min(620px,calc(100vw-48px))] flex-col gap-4">
        <div>
          <DialogTitle className="text-base">Project settings</DialogTitle>
          <DialogDescription>{project?.path}</DialogDescription>
        </div>
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Instructions" hint="Added to every chat, agent run and automation in this project — coding conventions, how to run tests, things to avoid.">
          <Textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={8}
            placeholder={'Use pnpm, not npm.\nRun `pnpm test` after changes.\nNever edit files under generated/.'}
          />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="brand" onClick={() => void save()} disabled={saving}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
