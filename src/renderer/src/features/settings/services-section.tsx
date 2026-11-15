import { useEffect, useState } from 'react'
import { RotateCw, ScrollText } from 'lucide-react'
import type { ServiceName } from '@shared/ipc'
import { Button } from '@/components/ui/button'
import { useServiceList } from '@/lib/services'
import { cn } from '@/lib/utils'
import { SectionHeader } from './section-header'

export function ServicesSection() {
  const services = useServiceList()
  const [logsFor, setLogsFor] = useState<ServiceName | null>(null)
  const [logs, setLogs] = useState<string[]>([])

  useEffect(() => {
    if (!logsFor) return
    let alive = true
    const load = (): void => {
      window.desktop.services.logs(logsFor).then((lines) => alive && setLogs(lines))
    }
    load()
    const timer = setInterval(load, 2000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [logsFor])

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="Local services"
        description="The app runs a Rust API (SQLite + cron scheduler), a Node agent service (AI SDK agents and workflows) and a Python worker. They listen on 127.0.0.1 only, with fresh tokens every launch."
      />
      <div className="divide-y rounded-xl border">
        {services.map((s) => (
          <div key={s.name} className="flex items-center gap-3 px-4 py-3">
            <span className={cn('size-2 shrink-0 rounded-full', s.state === 'running' ? 'bg-emerald-400' : s.state === 'error' ? 'bg-destructive' : 'bg-amber-400')} />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-medium">{s.label}</div>
              <div className="truncate text-[11px] text-muted-foreground">
                {s.state === 'running' ? `${s.url} · pid ${s.pid ?? '?'}` : (s.error ?? 'Starting…')}
              </div>
            </div>
            <Button variant={logsFor === s.name ? 'secondary' : 'ghost'} size="sm" onClick={() => setLogsFor(logsFor === s.name ? null : s.name)}>
              <ScrollText /> Logs
            </Button>
            <Button variant="ghost" size="sm" onClick={() => window.desktop.services.restart(s.name)}>
              <RotateCw /> Restart
            </Button>
          </div>
        ))}
      </div>
      {logsFor && (
        <pre className="max-h-72 overflow-auto rounded-lg border bg-background p-3 font-mono text-[11px] leading-relaxed text-muted-foreground select-text">
          {logs.length ? logs.join('\n') : 'No output yet.'}
        </pre>
      )}
    </div>
  )
}
