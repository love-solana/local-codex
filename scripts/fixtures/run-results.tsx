import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { RunResult } from '@/features/schedules/run-result'
import type { JobRun } from '@/lib/types'
import '@/styles/globals.css'

const base:JobRun={id:'run',job_id:'task',status:'succeeded',trigger:'schedule',started_at:'2026-12-09T10:00:00Z',finished_at:'2026-12-09T10:00:18Z',error:null,thread_id:'chat',output:'The report is ready.\n\n## Result summary\n\n- **Status:** Completed\n- **Records found:** 86\n- **Preview:** 10 records are available.\n\n[Open the report](https://example.com/report)',details:{mode:'AIAgent',parts:[{type:'tool-browser_open',state:'output-available',input:{url:'https://example.com/report'},output:{url:'https://example.com/report'}},{type:'tool-browser_snapshot',state:'output-available',input:{},output:'[e1] button Show result'},{type:'tool-browser_click',state:'output-available',input:{ref:'e1'},output:{clicked:true}},{type:'tool-browser_read_text',state:'output-available',input:{},output:'The report is ready.'}]}}
const cases:Record<string,JobRun>={
  Completed:base,
  Failed:{...base,status:'failed',error:'HTTP 503: connection temporarily unavailable',output:null},
  Running:{...base,status:'running',finished_at:null,output:null,details:{mode:'AIAgent',parts:[{type:'tool-browser_open',state:'input-available',input:{url:'https://example.com/report'}}]}},
  Table:{...base,details:{mode:'ActionsRunOnly',steps:[{id:'fetch_data',tool:'http_request',status:'succeeded',output:{rows:2}}],display:{format:'table',title:'Saved report',value:[{order_id:1251,customer_name:'Example customer',status:'Pending'},{order_id:1252,customer_name:'Another customer',status:'Pending'}]}}},
  Persian:{...base,output:'گزارش آماده است.\n\n## نتیجه\n\n- **وضعیت:** تکمیل شد\n- **تعداد رکوردها:** ۸۶\n\nاطلاعات از صفحه خوانده شده است.'}
}
document.documentElement.classList.add('dark')
function Preview(){const [selected,setSelected]=useState('Completed');return <TooltipProvider><main className="mx-auto max-w-3xl p-4"><nav className="mb-4 flex flex-wrap gap-2">{Object.keys(cases).map(name=><button key={name} className="rounded border px-3 py-1 text-sm" onClick={()=>setSelected(name)}>{name}</button>)}</nav><article className="rounded-2xl border bg-card p-4 sm:p-6"><h1 className="mb-1 text-lg font-semibold">Task result</h1><p className="mb-5 text-sm text-muted-foreground">Daily report</p><RunResult run={cases[selected]}/></article></main></TooltipProvider>}
createRoot(document.getElementById('root')!).render(<Preview/> )
