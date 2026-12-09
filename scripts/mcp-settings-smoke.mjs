import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'
const root=path.resolve(import.meta.dirname,'..')
const output=path.join(root,'out/mcp-verification')
await mkdir(output,{recursive:true})
const records=[]
const server=await createServer({configFile:false,root,cacheDir:path.join(output,'vite-cache'),resolve:{alias:{'@':path.join(root,'src/renderer/src'),'@shared':path.join(root,'src/shared')}},plugins:[react(),tailwindcss(),{name:'mcp-settings-fixture',configureServer(server){server.middlewares.use(async(req,res,next)=>{
  const url=new URL(req.url,'http://test').pathname
  const json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value))}
  if(url==='/mcp-servers' && req.method==='GET')return json(records)
  if(url==='/mcp-servers' && req.method==='POST'){
    let text='';for await(const chunk of req)text+=chunk
    const record={id:crypto.randomUUID(),enabled:true,...JSON.parse(text)};records.push(record);return json(record)
  }
  if(url==='/api/mcp/status')return json(records.map(s=>({id:s.id,name:s.name,ok:false,tools:[],error:'Process exited with code 23\nUseful startup error: missing dependency'})))
  if(url==='/mcp-preview'){res.setHeader('Content-Type','text/html');return res.end(await server.transformIndexHtml(url,'<!doctype html><html><body><div id="root"></div><script type="module" src="/scripts/fixtures/mcp-settings.tsx"></script></body></html>'))}
  next()
})}}],server:{host:'127.0.0.1',port:0,watch:{ignored:['**/out/**']}}})
let browser
try{
  await server.listen()
  browser=await chromium.launch({executablePath:process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
  const page=await browser.newPage({viewport:{width:1100,height:850}})
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/mcp-preview`)
  await page.getByRole('button',{name:'Connect app',exact:true}).click()
  await page.getByLabel('Name',{exact:true}).fill('Windows MCP')
  const directory='C:\\Users\\yuser1\\AppData\\Local\\Claude-Data\\claude_pzs8sxrjxfjjc\\Claude Extensions\\ant.dir.cursortouch.windows-mcp'
  await page.getByLabel('Command',{exact:true}).fill(`uv --directory "${directory}" run windows-mcp`)
  await page.getByRole('button',{name:'Save',exact:true}).click()
  await page.getByRole('dialog').waitFor({state:'hidden'})
  assert.equal(records[0].command,'uv');assert.deepEqual(records[0].args,['--directory',directory,'run','windows-mcp'])
  await page.getByText('Connection failed',{exact:true}).waitFor()
  await page.getByText('Connection details',{exact:true}).click()
  await page.getByText(/Useful startup error/).waitFor()
  await page.screenshot({path:path.join(output,'diagnostics.png'),animations:'disabled'})
  await page.getByRole('button',{name:'Connect app',exact:true}).click()
  await page.getByRole('button',{name:'Windows',exact:true}).click()
  await page.getByRole('button',{name:'Save',exact:true}).click()
  await page.getByRole('dialog').waitFor({state:'hidden'})
  assert.equal(records[1].command,'uvx');assert.deepEqual(records[1].args,['windows-mcp','serve'])
  await page.getByRole('button',{name:'Connect app',exact:true}).click()
  await page.getByLabel('Name',{exact:true}).fill('Invalid quotes')
  await page.getByLabel('Command',{exact:true}).fill('uv --directory "broken')
  await page.getByRole('button',{name:'Save',exact:true}).click()
  await page.getByText(/A quote is not closed/).waitFor()
  assert.equal(records.length,2)
  assert.deepEqual(errors,[])
  console.log('PASS: full quoted command save, Windows MCP preset, expandable startup diagnostics, invalid quote validation.')
}finally{await browser?.close();await server.close()}
