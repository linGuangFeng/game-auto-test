import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {launchBrowser} from '../../runner/browser/cdp.mjs'

test('报告筛选保留同一规则各次明细的展开状态，并展示本批问题的派修历史',async t=>{
  const game={id:'123',name:'测试',vendor:'CQ9'}
  const task={id:'test',gameIds:[game.id],type:'test',environment:'local',status:'finished',done:1,total:1,
    verdict:'FAIL',logs:[],repairs:[],bugs:[{gameId:game.id,title:'资源缺失',status:'修复中',repairTaskId:'second',repairHistory:['first']}],
    results:['第一次','第二次'].map(title=>({gameId:game.id,ruleId:'PAGE-HALT',status:'BLOCKED',title,evidence:[]}))}
  const state={games:[game],rules:[],tasks:[task],settings:{},source:{ready:true}}
  const root=new URL('../src/main/resources/static/',import.meta.url)
  const server=createServer((req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname
    if(path==='/api/state') return res.end(JSON.stringify(state))
    if(path==='/api/tasks/test') return res.end(JSON.stringify(task))
    const file={'/':'index.html','/app.js':'app.js','/style.css':'style.css'}[path]
    if(!file) return res.writeHead(404).end()
    res.end(readFileSync(new URL(file,root)))
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{server.closeAllConnections();server.close()})
  const dir=mkdtempSync(join(tmpdir(),'admin-report-'))
  let browser
  t.after(async()=>{
    await browser?.close()
    assert.equal(dirname(dir),tmpdir())
    rmSync(dir,{recursive:true,maxRetries:4})
  })
  browser=await launchBrowser(dir)
  const page=await browser.tab()
  await page.send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/#/tasks/test'})
  const result=await page.evaluate(async()=>{
    const rows=()=>Array.from(document.querySelectorAll('details.result'))
    for(let i=0;i<100 && !rows().length;i++) await new Promise(resolve=>setTimeout(resolve,30))
    if(!rows().length) return {error:document.body.innerText}
    rows()[0].open=true
    document.querySelector('[data-action="outcome"][data-value="BLOCKED"]').click()
    const open=rows().map(r=>r.open)
    const tab=document.querySelector('[data-action="tab"][data-value="fix"]')
    tab.click()
    return {open,label:tab.textContent,links:Array.from(document.querySelectorAll('#reportBody a'),a=>a.hash)}
  })
  assert.equal(result.error,undefined)
  assert.deepEqual(result.open,[true,false])
  assert.match(result.label,/ 1$/)
  assert.deepEqual(result.links,['#/tasks/first','#/tasks/second'])
})
