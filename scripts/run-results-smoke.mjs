import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'
const root=path.resolve(import.meta.dirname,'..'),output=path.join(root,'out/run-results-verification')
await mkdir(output,{recursive:true})
const server=await createServer({configFile:false,root,cacheDir:path.join(output,'vite-cache'),resolve:{alias:{'@':path.join(root,'src/renderer/src'),'@shared':path.join(root,'src/shared')}},plugins:[react(),tailwindcss(),{name:'run-results-fixture',configureServer(server){server.middlewares.use('/run-results-preview',async(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml('/run-results-preview','<!doctype html><html><body><div id="root"></div><script type="module" src="/scripts/fixtures/run-results.tsx"></script></body></html>'))})}}],server:{host:'127.0.0.1',port:0,watch:{ignored:['**/out/**']}}})
let browser
try{
  await server.listen()
  browser=await chromium.launch({executablePath:process.env.TOOL_UI_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true})
  const page=await browser.newPage({viewport:{width:1000,height:1000}}),errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/run-results-preview`)
  await page.getByRole('heading',{name:'Result summary',exact:true}).waitFor()
  assert.equal(await page.getByText('18 sec',{exact:true}).isVisible(),true)
  await page.getByText('What happened',{exact:true}).click()
  await page.getByText('Page opened',{exact:true}).waitFor()
  await page.getByText('Page element clicked',{exact:true}).waitFor()
  assert.equal(await page.getByText('[e1] button Show result',{exact:true}).isVisible(),false)
  await page.screenshot({path:path.join(output,'completed.png'),animations:'disabled'})
  await page.getByText('Page checked',{exact:true}).click()
  await page.locator('summary:visible').filter({hasText:'Technical details'}).click()
  await page.getByText('[e1] button Show result',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Failed',exact:true}).click()
  await page.getByRole('region',{name:'Run problem',exact:true}).waitFor()
  assert.equal(await page.getByText('HTTP 503: connection temporarily unavailable',{exact:true}).isVisible(),false)
  await page.getByText('Error details',{exact:true}).click()
  await page.getByText('HTTP 503: connection temporarily unavailable',{exact:true}).waitFor()
  await page.screenshot({path:path.join(output,'failed.png'),animations:'disabled'})
  await page.getByRole('button',{name:'Running',exact:true}).click()
  await page.getByText('Your task is still running.',{exact:false}).waitFor()
  assert.equal(await page.getByText('Page opened',{exact:true}).count(),0)
  await page.getByRole('button',{name:'Table',exact:true}).click()
  await page.getByRole('cell',{name:'Example customer',exact:true}).waitFor()
  await page.setViewportSize({width:390,height:850})
  assert.ok(await page.locator('article').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
  await page.screenshot({path:path.join(output,'narrow-table.png'),animations:'disabled'})
  await page.getByRole('button',{name:'Persian',exact:true}).click()
  await page.getByText('گزارش آماده است.',{exact:true}).waitFor()
  assert.equal(await page.getByRole('region',{name:'Result summary'}).locator('[dir=auto]').evaluate(el=>getComputedStyle(el).direction),'rtl')
  assert.deepEqual(errors,[])
  console.log('PASS: friendly step names, formatted results, hidden technical data, failure/running states, narrow table and Persian text.')
}finally{await browser?.close();await server.close()}
