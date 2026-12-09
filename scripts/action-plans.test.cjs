const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const ts = require('typescript')
const root = path.resolve(__dirname,'..')
let calls = []
const cache = new Map()
function load(file) {
  file=path.resolve(root,file)
  if(cache.has(file))return cache.get(file)
  const mod={exports:{}};const native=createRequire(file)
  const req=name=>{
    if(name==='./tool-impl')return {runTool:async(name,args)=>{calls.push({name,args});if(args.code==='fail')return {exit_code:1,stderr:'Failed'};return {exit_code:0,stdout:'1'}}}
    if(name==='./mcp')return {callMcpTool:async(serverId,name,args)=>{calls.push({serverId,name,args});return JSON.stringify({rows:[{id:7,name:'record'}]})}}
    if(name.startsWith('.'))return load(path.relative(root,path.resolve(path.dirname(file),name+'.ts')))
    return native(name)
  }
  const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText
  new Function('require','module','exports',js)(req,mod,mod.exports);cache.set(file,mod.exports);return mod.exports
}
const {resolveBindings,validatePlan,actionPlanSchema}=load('agent/src/lib/action-plan.ts')
const {executeActionPlan,supportedAction}=load('agent/src/lib/action-runner.ts')
const binding=(step,path='')=>({$from:{step,path}})
test('bindings preserve value types, arrays and escaped JSON Pointer keys',()=>{
  const r=new Map([['a',{'a/b':{'~key':[42,false,null]}}]])
  assert.deepEqual(resolveBindings({values:binding('a','/a~1b/~0key')},r),{values:[42,false,null]})
  assert.throws(()=>resolveBindings(binding('missing'),r),/earlier step/)
  assert.throws(()=>resolveBindings(binding('a','/constructor'),r),/Missing binding/)
  assert.throws(()=>resolveBindings(binding('a','/missing'),r),/Missing binding/)
})
test('plan rejects duplicates, forward references, recursive schedules and stale browser refs',()=>{
  const base={steps:[{id:'a',tool:'http_request',args:{url:'https://example.com'}}],output:{format:'json',source:binding('a')}}
  validatePlan(actionPlanSchema.parse(base),supportedAction)
  for(const patch of [
    {steps:[...base.steps,...base.steps]},
    {steps:[{...base.steps[0],args:{url:binding('later')}}]},
    {steps:[{...base.steps[0],tool:'schedule_task'}]},
    {steps:[{...base.steps[0],tool:'browser_click',args:{ref:'e12'}}]},
    {output:{format:'json',source:binding('missing')}}
  ])assert.throws(()=>validatePlan({...base,...patch},supportedAction))
})
test('MCP JSON results bind into later built-in tools with no model dependency',async()=>{
  calls=[]
  const result=await executeActionPlan({steps:[{id:'mcp',tool:'call_mcp_tool',args:{serverId:'server',name:'query',arguments:{}}},{id:'save',tool:'write_file',args:{path:'result.txt',content:binding('mcp','/rows/0/name')}}],output:{format:'json',source:binding('mcp','/rows')}},{projectPath:root},new AbortController().signal)
  assert.equal(result.ok,true);assert.equal(calls.length,2);assert.equal(calls[1].args.content,'record');assert.deepEqual(result.details.display.value,[{id:7,name:'record'}])
})
test('a failed action stops subsequent effects and retains completed step results',async()=>{
  calls=[]
  const result=await executeActionPlan({steps:[{id:'first',tool:'run_python',args:{code:'print(1)',result:{exit_code:0,stdout:'1'}}},{id:'fail',tool:'run_python',args:{code:'fail'}},{id:'never',tool:'run_python',args:{code:'print(3)'}}],output:{format:'text',source:binding('first','/stdout')}},{projectPath:root},new AbortController().signal)
  assert.equal(result.ok,false);assert.equal(calls.length,2);assert.equal(result.details.steps.length,2);assert.equal(result.details.steps[0].status,'succeeded');assert.equal(result.details.steps[1].status,'failed')
})
test('abort before a plan prevents any tool calls',async()=>{
  calls=[];const c=new AbortController();c.abort()
  const result=await executeActionPlan({steps:[{id:'a',tool:'browser_tabs',args:{}}],output:{format:'json',source:binding('a')}},{},c.signal)
  assert.equal(result.ok,false);assert.equal(calls.length,0)
})
