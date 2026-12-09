/** Tokenize a pasted command without executing a shell or expanding variables. */
export function splitMcpCommand(text: string): string[] {
  const args: string[] = []
  let word = '', quote = '', started = false
  for (let i=0;i<text.length;i++) {
    const c=text[i]
    if (c==='\n' || c==='\r' || c==='\0') throw new Error('Commands must be on one line.')
    if(c==='\\' && quote!=="'") {
      let end=i
      while(text[end]==='\\')end++
      const count=end-i
      if(text[end]==='"') {
        word+='\\'.repeat(Math.floor(count/2))
        if(count%2)word+='"'
        else quote=quote==='"' ? '' : '"'
        i=end;started=true;continue
      }
      word+='\\'.repeat(count);i=end-1;started=true;continue
    }
    if (quote) { if(c===quote)quote='';else word+=c;started=true }
    else if(c==='"' || c==="'") {quote=c;started=true}
    else if(/\s/.test(c)) {if(started){args.push(word);word='';started=false}}
    else {word+=c;started=true}
  }
  if(quote)throw new Error('A quote is not closed. Put paths containing spaces inside matching quotes.')
  if(started)args.push(word)
  return args
}

export function normalizeMcpCommand(command: string, args: string[] = []): { command: string; args: string[] } {
  const raw=command.trim()
  // An unquoted full executable path is also valid in the dedicated Command field.
  const parts=/^(?:[A-Za-z]:[\\/]|\/|\\\\).+\.(?:exe|com|cmd|bat)$/i.test(raw) && !/\.(?:exe|com|cmd|bat)\s/i.test(raw) ? [raw] : splitMcpCommand(raw)
  if(parts[0]==='&')parts.shift() // PowerShell's invocation prefix is not an executable.
  if(!parts[0])throw new Error('Enter an executable or a complete command.')
  return {command:parts[0],args:[...parts.slice(1),...args]}
}

export function parseMcpArguments(text: string): string[] {
  if(text.trim().startsWith('[')) {
    const value:unknown=JSON.parse(text)
    if(!Array.isArray(value) || value.some(v=>typeof v!=='string'))throw new Error('Arguments JSON must be an array of strings.')
    return value
  }
  if(!/[\r\n]/.test(text))return splitMcpCommand(text)
  return text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>/^(".*"|'.*')$/.test(s) ? splitMcpCommand(s)[0] : s)
}

export function displayMcpCommand(command: string, args: string[]): string {
  return [command,...args].map(quoteMcpArgument).join(' ')
}
export function quoteMcpArgument(s:string):string {
  return !s || /[\s"']/.test(s) ? '"'+s.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"' : s
}
