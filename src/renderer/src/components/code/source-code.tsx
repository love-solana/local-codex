import { memo, useMemo } from 'react'
import { Prism, normalizeTokens, type Token } from 'prism-react-renderer'
import { extraGrammars } from './extra-grammars'

Object.assign(Prism.languages, extraGrammars)

const aliases: Record<string, string> = {
  py: 'python', ts: 'typescript', tsx: 'tsx', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  rs: 'rust', h: 'c', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp', sh: 'bash', shell: 'bash',
  yml: 'yaml', md: 'markdown', html: 'markup', xml: 'markup', svg: 'markup', jsonc: 'json',
}

export function codeLanguage(name: string) {
  const value = name.toLowerCase().split(/[\\/]/).at(-1) ?? ''
  const extension = value.includes('.') ? value.split('.').at(-1)! : value
  return aliases[extension] ?? extension
}

export function tokenizeCode(code: string, language: string): Token[][] {
  const grammar = Prism.languages[codeLanguage(language)]
  // Keep large previews and unknown languages readable without blocking on tokenization.
  if (!grammar || code.length > 160_000) return code.split(/\r\n|\n|\r/).map((content) => [{ types: ['plain'], content }])
  return normalizeTokens(Prism.tokenize(code, grammar)).map((line) => line.map((token) => token.empty ? { ...token, content: '' } : token))
}

export function CodeLine({ tokens, changed }: { tokens: Token[]; changed?: { start: number; end: number } }) {
  let position = 0
  return <>{tokens.map((token, index) => {
    const start = position
    position += token.content.length
    const from = changed ? Math.max(0, changed.start - start) : token.content.length
    const to = changed ? Math.min(token.content.length, changed.end - start) : 0
    return <span key={index} className={`token ${token.types.join(' ')}`}>{from < to ? <>{token.content.slice(0, from)}<span className="diff-word rounded-[2px]">{token.content.slice(from, to)}</span>{token.content.slice(to)}</> : token.content}</span>
  })}</>
}

export const SourceCode = memo(function SourceCode({ code, language = '', lineNumbers = false, className = '' }: { code: string; language?: string; lineNumbers?: boolean; className?: string }) {
  const lines = useMemo(() => tokenizeCode(code, language), [code, language])
  return <pre dir="ltr" data-language={codeLanguage(language)} className={`source-code overflow-auto font-mono text-xs leading-6 ${className}`}><code>{lines.map((tokens, index) => <span key={index} className="source-line">{lineNumbers && <span aria-hidden="true" className="source-line-number">{index + 1}</span>}<CodeLine tokens={tokens} />{index < lines.length - 1 ? '\n' : ''}</span>)}</code></pre>
})
