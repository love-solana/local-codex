const assert=require('node:assert/strict')
const {test}=require('node:test')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {createRequire}=require('node:module')
const ts=require('typescript')
const root=path.resolve(__dirname,'..')
function context(servers=[]){
  const cache=new Map()
  function load(file){
    file=path.resolve(root,file)
    if(cache.has(file))return cache.get(file)
    const module={exports:{}};const native=createRequire(file)
    const req=id=>{
      if(file.endsWith('mcp.ts') && id==='./backend')return{listMcpServers:async()=>servers}
      if(id.startsWith('.'))return load(path.resolve(path.dirname(file),id+'.ts'))
      return native(id)
    }
    const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2023,esModuleInterop:true}}).outputText
    new Function('require','module','exports',js)(req,module,module.exports);cache.set(file,module.exports);return module.exports
  }
  return{load,mcp:()=>load('agent/src/lib/mcp.ts')}
}
const command=context().load('src/shared/mcp-command.ts')
test('pasted uv command preserves the entire quoted Windows directory',()=>{
  const directory='C:\\Users\\yuser1\\AppData\\Local\\Claude-Data\\claude_pzs8sxrjxfjjc\\Claude Extensions\\ant.dir.cursortouch.windows-mcp'
  assert.deepEqual(command.normalizeMcpCommand(`uv --directory "${directory}" run windows-mcp`),{command:'uv',args:['--directory',directory,'run','windows-mcp']})
  assert.deepEqual(command.normalizeMcpCommand('uvx windows-mcp serve'),{command:'uvx',args:['windows-mcp','serve']})
  assert.deepEqual(command.normalizeMcpCommand('"C:\\Program Files\\uv.exe"',['run','windows-mcp']),{command:'C:\\Program Files\\uv.exe',args:['run','windows-mcp']})
  assert.throws(()=>command.normalizeMcpCommand('uv --directory "not closed'),/quote/)
  assert.deepEqual(command.parseMcpArguments('windows-mcp serve'),['windows-mcp','serve'])
  assert.deepEqual(command.parseMcpArguments('--directory\nC:\\a folder\\project\nrun\nwindows-mcp'),['--directory','C:\\a folder\\project','run','windows-mcp'])
  assert.deepEqual(command.parseMcpArguments('["windows-mcp","serve"]'),['windows-mcp','serve'])
  const values=['C:\\a folder\\','\\\\host\\a share\\','value with "quotes"',"it's literal",'']
  assert.deepEqual(command.splitMcpCommand(values.map(command.quoteMcpArgument).join(' ')),values)
  assert.deepEqual(command.normalizeMcpCommand('C:\\uv.exe run C:\\app.exe'),{command:'C:\\uv.exe',args:['run','C:\\app.exe']})
})
test('stdio launch, concurrency, config changes, process death and diagnostics',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ebb mcp tests '));const log=path.join(dir,'launches.txt')
  const fixture=path.join(dir,'server with spaces.cjs');fs.copyFileSync(path.join(__dirname,'fixtures/mcp-stdio-server.cjs'),fixture)
  const server={id:'local',name:'Local fixture',enabled:true,transport:'stdio',command:process.execPath,args:[fixture,log],env:{},headers:{},url:''}
  const mcp=context([server]).mcp()
  try{
    const status=await Promise.all(Array.from({length:5},()=>mcp.mcpStatus()))
    assert.ok(status.every(s=>s[0].ok));assert.equal(fs.readFileSync(log,'utf8'),'start\n')
    assert.equal(await mcp.callMcpTool('local','echo',{value:'hello'}),'hello')
    await assert.rejects(()=>mcp.callMcpTool('local','crash',{}),/not replayed/)
    assert.equal(fs.readFileSync(log,'utf8').split('call\n').length-1,2)
    assert.equal((await mcp.mcpStatus())[0].ok,true)
    assert.equal(fs.readFileSync(log,'utf8').split('start\n').length-1,2)
    server.args=[fixture,log,'changed'];assert.deepEqual((await mcp.mcpStatus())[0].tools,['updated'])
    server.args=[fixture,log,'fail'];const failed=(await mcp.mcpStatus())[0]
    assert.equal(failed.ok,false);assert.match(failed.error,/Useful startup error/);assert.match(failed.error,/23/)
    server.args=[fixture,log];assert.equal((await mcp.mcpStatus())[0].ok,true)
    server.enabled=false;assert.equal((await mcp.mcpStatus())[0].error,'Disabled')
    server.enabled=true;assert.equal((await mcp.mcpStatus())[0].ok,true)
  }finally{await mcp.closeMcpConnections();fs.rmSync(dir,{recursive:true,force:true})}
})
test('real Windows MCP commands initialize and list tools', {skip:process.env.EBB_TEST_WINDOWS_MCP!=='1',timeout:150000},async()=>{
  const server={id:'windows',name:'Windows MCP',enabled:true,transport:'stdio',command:'uvx',args:['windows-mcp','serve'],env:{},headers:{},url:''}
  const mcp=context([server]).mcp()
  try{
    let status=(await mcp.mcpStatus())[0];assert.equal(status.ok,true,status.error);assert.ok(status.tools.length>0)
    console.log(`uvx: ${status.tools.length} tools discovered`)
    server.command='uv --directory "C:\\Users\\yuser1\\AppData\\Local\\Claude-Data\\claude_pzs8sxrjxfjjc\\Claude Extensions\\ant.dir.cursortouch.windows-mcp" run windows-mcp';server.args=[]
    status=(await mcp.mcpStatus())[0];assert.equal(status.ok,true,status.error);assert.ok(status.tools.length>0)
    console.log(`uv directory: ${status.tools.length} tools discovered`)
  }finally{await mcp.closeMcpConnections()}
})
