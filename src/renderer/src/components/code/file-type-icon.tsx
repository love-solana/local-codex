import type { IconType } from 'react-icons'
import { SiPython, SiTypescript, SiJavascript, SiReact, SiRust, SiC, SiCplusplus, SiOpenjdk, SiJson, SiGit, SiHtml5, SiCss, SiGo } from 'react-icons/si'
import { FileCode2 } from 'lucide-react'
import { codeLanguage } from './source-code'

const icons: Record<string, [IconType, string]> = {
  python: [SiPython, '#e5bd50'], typescript: [SiTypescript, '#3178c6'], javascript: [SiJavascript, '#e5cd50'],
  tsx: [SiReact, '#61dafb'], jsx: [SiReact, '#61dafb'], rust: [SiRust, '#df9b75'], c: [SiC, '#7da5dd'],
  cpp: [SiCplusplus, '#659ad2'], java: [SiOpenjdk, '#e99658'], json: [SiJson, '#dca85b'],
  markup: [SiHtml5, '#e87b50'], css: [SiCss, '#8d9eff'], go: [SiGo, '#42b9d0'],
}

export function FileTypeIcon({ name }: { name: string }) {
  const match = name.split(/[\\/]/).at(-1)?.startsWith('.git') ? [SiGit, '#e97855'] as const : icons[codeLanguage(name)]
  const Icon = match?.[0] ?? FileCode2
  return <Icon aria-hidden="true" className="size-3.5 shrink-0" style={{ color: match?.[1] ?? 'var(--muted-foreground)' }} />
}
