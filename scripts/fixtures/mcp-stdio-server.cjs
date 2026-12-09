const fs=require('node:fs')
const readline=require('node:readline')
const [log,mode='normal']=process.argv.slice(2)
fs.appendFileSync(log,'start\n')
if(mode==='fail'){console.error('Useful startup error: missing dependency');process.exit(23)}
if(mode==='noisy'){console.error('diagnostic '.repeat(2000))}
readline.createInterface({input:process.stdin}).on('line',line=>{
  const msg=JSON.parse(line)
  if(!('id' in msg))return
  let result
  if(msg.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1.0'}}
  else if(msg.method==='tools/list')result={tools:[{name:mode==='changed'?'updated':'echo',inputSchema:{type:'object',properties:{value:{type:'string'}}}}]}
  else if(msg.method==='tools/call'){
    fs.appendFileSync(log,'call\n')
    if(msg.params.name==='crash')process.exit(7)
    result={content:[{type:'text',text:msg.params.arguments?.value ?? 'ok'}]}
  }else {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Unknown method'}})+'\n');return}
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result})+'\n')
})
