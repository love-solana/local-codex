import { useCallback, useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, Loader2, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Field, Input, Segmented } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { agentApi, backendApi } from '@/lib/services'
import type { McpServer, McpStatus } from '@/lib/types'
import { SectionHeader } from './section-header'

interface Draft {
  name: string
  transport: McpServer['transport']
  command: string
  args: string
  env: string
  url: string
  headers: string
}

const EMPTY: Draft = { name: '', transport: 'stdio', command: '', args: '', env: '', url: '', headers: '' }

const PRESETS: { label: string; draft: Draft }[] = [
  {
    label: 'Chrome DevTools',
    draft: { ...EMPTY, name: 'chrome-devtools', command: 'npx', args: '-y\nchrome-devtools-mcp@latest\n--browserUrl=http://127.0.0.1:9222' }
  },
  { label: 'Filesystem', draft: { ...EMPTY, name: 'filesystem', command: 'npx', args: '-y\n@modelcontextprotocol/server-filesystem\nC:\\path\\to\\folder' } },
  { label: 'Fetch', draft: { ...EMPTY, name: 'fetch', command: 'uvx', args: 'mcp-server-fetch' } },
  { label: 'Remote (HTTP)', draft: { ...EMPTY, name: 'remote', transport: 'http', url: 'https://example.com/mcp' } }
]

function parsePairs(text: string, separator: '=' | ':'): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(separator)
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

function toDraft(s: McpServer): Draft {
  return {
    name: s.name,
    transport: s.transport,
    command: s.command,
    args: s.args.join('\n'),
    env: Object.entries(s.env).map(([k, v]) => `${k}=${v}`).join('\n'),
    url: s.url,
    headers: Object.entries(s.headers).map(([k, v]) => `${k}: ${v}`).join('\n')
  }
}

function McpForm({ open, server, onOpenChange, onSaved }: { open: boolean; server: McpServer | null; onOpenChange(open: boolean): void; onSaved(): void }) {
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (open) {
      setDraft(server ? toDraft(server) : EMPTY)
      setError(null)
    }
  }, [open, server])
  const set = (patch: Partial<Draft>): void => setDraft((d) => ({ ...d, ...patch }))

  const save = async (): Promise<void> => {
    const body = {
      name: draft.name.trim(),
      transport: draft.transport,
      command: draft.command.trim(),
      args: draft.args.split(/\r?\n/).map((a) => a.trim()).filter(Boolean),
      env: parsePairs(draft.env, '='),
      url: draft.url.trim(),
      headers: parsePairs(draft.headers, ':')
    }
    try {
      if (server) await backendApi(`/mcp-servers/${server.id}`, { method: 'PATCH', body })
      else await backendApi('/mcp-servers', { method: 'POST', body })
      onSaved()
      onOpenChange(false)
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100vh-48px)] w-[min(600px,calc(100vw-48px))] flex-col gap-4 overflow-y-auto">
        <DialogTitle className="text-base">{server ? 'Edit MCP server' : 'Add MCP server'}</DialogTitle>
        {!server && (
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <Button key={p.label} variant="secondary" size="sm" onClick={() => setDraft(p.draft)}>
                {p.label}
              </Button>
            ))}
          </div>
        )}
        <Field label="Name">
          <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="my-server" />
        </Field>
        <Field label="Transport">
          <Segmented
            value={draft.transport}
            onChange={(transport) => set({ transport })}
            options={[
              { value: 'stdio', label: 'Local command (stdio)' },
              { value: 'http', label: 'Streamable HTTP' },
              { value: 'sse', label: 'SSE' }
            ]}
          />
        </Field>
        {draft.transport === 'stdio' ? (
          <>
            <Field label="Command" hint="npx, uvx, node, python or a full path to an executable.">
              <Input value={draft.command} onChange={(e) => set({ command: e.target.value })} placeholder="npx" spellCheck={false} />
            </Field>
            <Field label="Arguments" hint="One argument per line.">
              <Textarea value={draft.args} onChange={(e) => set({ args: e.target.value })} rows={3} className="font-mono text-xs" spellCheck={false} />
            </Field>
            <Field label="Environment" hint="KEY=value, one per line.">
              <Textarea value={draft.env} onChange={(e) => set({ env: e.target.value })} rows={2} className="font-mono text-xs" spellCheck={false} />
            </Field>
          </>
        ) : (
          <>
            <Field label="URL">
              <Input value={draft.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://example.com/mcp" spellCheck={false} />
            </Field>
            <Field label="Headers" hint="Header: value, one per line (e.g. Authorization: Bearer …).">
              <Textarea value={draft.headers} onChange={(e) => set({ headers: e.target.value })} rows={2} className="font-mono text-xs" spellCheck={false} />
            </Field>
          </>
        )}
        {draft.name === 'chrome-devtools' && (
          <p className="rounded-md bg-muted px-3 py-2 text-[11px] text-muted-foreground">
            To let this server drive the built-in browser, start the app with <code className="font-mono">EBB_REMOTE_DEBUGGING_PORT=9222</code>. The built-in browser tools work without it.
          </p>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="brand" onClick={() => void save()} disabled={!draft.name.trim() || (draft.transport === 'stdio' ? !draft.command.trim() : !draft.url.trim())}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function McpSection() {
  const [servers, setServers] = useState<McpServer[]>([])
  const [status, setStatus] = useState<Record<string, McpStatus>>({})
  const [checking, setChecking] = useState(false)
  const [editing, setEditing] = useState<McpServer | null>(null)
  const [formOpen, setFormOpen] = useState(false)

  const check = useCallback(async () => {
    setChecking(true)
    try {
      const list = await agentApi<McpStatus[]>('/api/mcp/status')
      setStatus(Object.fromEntries(list.map((s) => [s.id, s])))
    } finally {
      setChecking(false)
    }
  }, [])

  const load = useCallback(async () => {
    setServers(await backendApi<McpServer[]>('/mcp-servers'))
    check().catch(() => {})
  }, [check])

  useEffect(() => {
    load().catch(() => {})
  }, [load])

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="MCP servers"
        description="Model Context Protocol servers whose tools are added to every chat and agent run through the AI SDK MCP client."
        action={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void check()} disabled={checking}>
              {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />} Check
            </Button>
            <Button
              variant="brand"
              onClick={() => {
                setEditing(null)
                setFormOpen(true)
              }}
            >
              <Plus /> Add server
            </Button>
          </div>
        }
      />
      {servers.length === 0 && <div className="rounded-xl border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">No MCP servers configured.</div>}
      {servers.map((s) => {
        const st = status[s.id]
        return (
          <div key={s.id} className="flex flex-col gap-2 rounded-xl border bg-background/40 p-4">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold">{s.name}</span>
              <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase">{s.transport}</span>
              {st &&
                (st.ok ? (
                  <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                    <CircleCheck className="size-3.5" /> {st.tools.length} tools
                  </span>
                ) : (
                  <span className="flex min-w-0 items-center gap-1 text-[11px] text-destructive">
                    <CircleAlert className="size-3.5 shrink-0" /> <span className="truncate">{st.error}</span>
                  </span>
                ))}
            </div>
            <code className="truncate font-mono text-[11px] text-muted-foreground">{s.transport === 'stdio' ? [s.command, ...s.args].join(' ') : s.url}</code>
            {st?.ok && st.tools.length > 0 && <p className="line-clamp-2 text-[11px] text-muted-foreground">{st.tools.join(', ')}</p>}
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  checked={s.enabled}
                  onCheckedChange={async (enabled) => {
                    await backendApi(`/mcp-servers/${s.id}`, { method: 'PATCH', body: { enabled } })
                    await load()
                  }}
                  aria-label="Enabled"
                />
                {s.enabled ? 'Enabled' : 'Disabled'}
              </label>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditing(s)
                  setFormOpen(true)
                }}
              >
                <Pencil /> Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={async () => {
                  await backendApi(`/mcp-servers/${s.id}`, { method: 'DELETE' })
                  await load()
                }}
              >
                <Trash2 /> Delete
              </Button>
            </div>
          </div>
        )
      })}
      <McpForm open={formOpen} server={editing} onOpenChange={setFormOpen} onSaved={() => void load()} />
    </div>
  )
}
