import spawn from 'cross-spawn'
import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { MCPTransport } from '@ai-sdk/mcp'
import { normalizeMcpCommand } from '../../../src/shared/mcp-command'

export function mcpEnvironment(overrides: Record<string,string>): Record<string,string> {
  const env:Record<string,string>={}
  for(const [key,value] of Object.entries({...process.env,...overrides})) {
    if(typeof value!=='string')continue
    // Windows environment keys are case insensitive; avoid PATH/Path collisions.
    const existing=Object.keys(env).find(k=>process.platform==='win32' && k.toLowerCase()===key.toLowerCase())
    if(existing)delete env[existing]
    env[key]=value
  }
  return env
}

export function resolveMcpExecutable(command: string, env: Record<string,string>): string {
  if(process.platform!=='win32' || /[\\/]/.test(command))return command
  const get=(key:string)=>Object.entries(env).find(([k])=>k.toLowerCase()===key.toLowerCase())?.[1] ?? ''
  const dirs=get('PATH').split(';').map(s=>s.replace(/^"|"$/g,''))
  // GUI apps may inherit an older PATH than a newly opened terminal.
  if(get('USERPROFILE'))dirs.push(path.join(get('USERPROFILE'),'.local','bin'))
  if(get('APPDATA'))dirs.push(path.join(get('APPDATA'),'npm'))
  const extensions=path.extname(command) ? [''] : (get('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';')
  for(const dir of dirs.filter(Boolean))for(const ext of extensions) {
    const candidate=path.join(dir,command+ext)
    if(existsSync(candidate))return candidate
  }
  return command // Preserve spawn's ENOENT diagnostic for an actually missing executable.
}

/** A hidden stdio child, with bounded diagnostics and explicit lifecycle events. */
export class LocalMcpTransport implements MCPTransport {
  onclose?: MCPTransport['onclose']
  onerror?: MCPTransport['onerror']
  onmessage?: MCPTransport['onmessage']
  readonly supportsProtocolVersionDiscovery=false
  closed=false
  stderr=''
  exit?: string
  private child?: ChildProcess
  private buffer=''
  constructor(private config:{command:string;args:string[];env:Record<string,string>}){}
  async start():Promise<void> {
    const config=normalizeMcpCommand(this.config.command,this.config.args)
    const env=mcpEnvironment(this.config.env)
    const command=resolveMcpExecutable(config.command,env)
    return new Promise((resolve,reject)=>{
      const child=spawn(command,config.args,{env,stdio:['pipe','pipe','pipe'],windowsHide:true})
      this.child=child
      const decoder=new StringDecoder('utf8')
      child.once('spawn',resolve)
      child.on('error',error=>{this.exit=error.message;reject(error);this.onerror?.(error)})
      child.once('close',(code,signal)=>{this.exit??=`Process exited ${signal ? `with signal ${signal}` : `with code ${code}`}`;this.closed=true;this.child=undefined;this.onclose?.()})
      child.stderr?.setEncoding('utf8')
      child.stderr?.on('data',(chunk:string)=>{this.stderr=(this.stderr+chunk).slice(-8000)})
      child.stdout?.on('data',(chunk:Buffer)=>{
        this.buffer+=decoder.write(chunk)
        if(this.buffer.length>64*1024*1024){this.onerror?.(new Error('MCP response exceeded 64 MB'));void this.close();return}
        let end:number
        while((end=this.buffer.indexOf('\n'))>=0){
          const line=this.buffer.slice(0,end).trim();this.buffer=this.buffer.slice(end+1)
          if(!line)continue
          try {
            const message=JSON.parse(line)
            if(message.jsonrpc!=='2.0')throw new Error('Expected a JSON-RPC 2.0 message')
            this.onmessage?.(message)
          } catch { this.onerror?.(new Error('The server wrote non-MCP data to stdout. Logs must go to stderr.')) }
        }
      })
      child.stdout?.on('error',e=>this.onerror?.(e))
      child.stdin?.on('error',e=>this.onerror?.(e))
    })
  }
  async send(message:Parameters<MCPTransport['send']>[0]):Promise<void> {
    const input=this.child?.stdin
    if(this.closed || !input || input.destroyed)throw new Error(this.exit ?? 'MCP process is not connected')
    await new Promise<void>((resolve,reject)=>input.write(JSON.stringify(message)+'\n',error=>error ? reject(error) : resolve()))
  }
  async close():Promise<void> {
    if(this.closed)return
    this.closed=true
    const child=this.child
    if(!child)return
    child.stdin?.end()
    // Allow graceful stdio EOF, then kill a server that did not exit.
    await new Promise<void>(resolve=>{
      let done=false
      const finish=()=>{if(done)return;done=true;clearTimeout(timer);resolve()}
      const timer=setTimeout(()=>{
        if(process.platform==='win32' && child.pid){
          const killer=spawn('taskkill.exe',['/pid',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'})
          killer.once('error',()=>child.kill())
        } else child.kill('SIGKILL')
        finish()
      },1000)
      child.once('close',finish)
    })
  }
}
