import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {launchBrowser} from '../../runner/browser/cdp.mjs'

async function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'admin-maintenance-'))
  const file=name=>path.join(root,name)
  const write=(name,text)=>fs.writeFileSync(file(name),text)
  let child
  t.after(async()=>{
    if(child && child.exitCode===null && child.signalCode===null) {
      const exit=once(child,'exit')
      child.kill()
      await exit
    }
    assert.equal(path.dirname(root),os.tmpdir())
    fs.rmSync(root,{recursive:true,maxRetries:4})
  })
  for(const name of ['admin/server.mjs','admin/service.mjs','admin/lib','admin/src','runner/catalog/checks.mjs',
    'runner/ai/project-inspection.mjs','runner/ai/codex.mjs','runner/ai/stop.mjs']) {
    fs.cpSync(new URL('../../'+name,import.meta.url),file(name),{recursive:true})
  }
  const profile=process.platform==='win32'?'windows':'macos'
  fs.mkdirSync(file('config'))
  write('config/'+profile+'.json',JSON.stringify({profile,model:'test',effort:'high',sourceRoot:root,
    projectRoot:root,demos:{CQ9:root,CP:root,BG:root},concurrency:1,updateSource:false}))
  // 真实 HTTP、调度和服务重启。替换外部源码扫描和实测，不连接 SVN、模型或游戏。
  const catalog=`export class Catalog {
    games=[{id:'1',vendor:'CQ9',name:'样例',originId:'1'}]
    rules=[{id:'CQ-01',vendor:'CQ9',title:'样例'}]
    source={revision:'r1',ready:true,message:'版本一'}
    warnings=[]
    async refresh(){}
    paths(s){return {...s,conflicts:[]}}
  }`
  write('admin/lib/catalog.mjs',catalog)
  // 仅替换临时副本的 CLI 入口。实际执行参数、规则、结果解析和服务交接均走正式代码。
  fs.copyFileSync(file('runner/ai/codex.mjs'),file('runner/ai/test-cli.mjs'))
  write('runner/ai/codex.mjs',`
    export {codexEnvironment,networkFailure,TaskError} from './test-cli.mjs'
    export const executable=()=>[process.execPath,'fixture.mjs']
  `)
  write('runner/ai/index.mjs',`
    import fs from 'node:fs'
    import {setTimeout as delay} from 'node:timers/promises'
    let input=''
    for await(const chunk of process.stdin) input+=chunk
    const job=JSON.parse(input)
    const start=Date.now()
    fs.writeFileSync('started','')
    while(!fs.existsSync('finish') && Date.now()-start<8000) await delay(25)
    const paused=fs.existsSync(job.stopFile)
    const actual=process.env.GAME_TEST_CURRENCY
    console.log(JSON.stringify({type:'result',paused,results:[{ruleId:'CQ-01',status:'PASS',actual,evidence:['OK']}]}))
  `)
  const listener=createServer().listen(0,'127.0.0.1')
  await once(listener,'listening')
  const port=listener.address().port
  await new Promise(resolve=>listener.close(resolve))
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('GAME_TEST_')))
  child=spawn(process.execPath,['admin/server.mjs'],{cwd:root,windowsHide:true,
    env:{...env,GAME_ADMIN_HOST:'127.0.0.1',GAME_ADMIN_PORT:String(port)}})
  let logs=''
  for(const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{logs+=chunk})
  const request=(url,body)=>fetch('http://127.0.0.1:'+port+url,body===undefined?{}:{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)
  })
  async function post(url,body={}) {
    const response=await request(url,body)
    assert.equal(response.status,200,logs)
    return response.json()
  }
  async function until(check) {
    for(let i=0;i<180;i++) {
      const response=await request('/api/state').catch(()=>null)
      if(response?.ok) {
        const state=await response.json()
        if(check(state)) return state
      }
      await delay(50)
    }
    assert.fail('等待服务状态超时 '+logs)
  }
  await until(s=>s.source.message==='版本一')
  return {file,write,request,post,until,catalog,port}
}

test('刷新静态资源、交接本机服务及原批次，手停与新版加载失败不误启动',async t=>{
  const {file,write,request,post,until,catalog}=await fixture(t)
  for(const asset of ['index.html','app.js','style.css']) {
    const url=asset==='index.html'?'/':'/'+asset
    const original=await (await request(url)).text()
    write('admin/src/main/resources/static/'+asset,original+' updated')
    const res=await request(url)
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert.equal(await res.text(),original+' updated')
  }
  const restart='/api/maintenance/restart'
  await post('/api/local-testing',{operator:'fixture-first-shop',currency:'BRL'})
  const start=()=>post('/api/tasks',{gameIds:['1'],environment:'local',pageTest:true})
  const batch=await start()
  const work='work/'+batch.id+'/1/'
  await until(()=>fs.existsSync(file(work+'started')))
  await post('/api/local-testing',{operator:'fixture-second-shop',currency:'EUR'})
  const stopped=await start()
  write('admin/lib/catalog.mjs',catalog.replace('版本一','版本二'))
  const change=await post(restart)
  assert.equal((await request(restart,{})).status,409)
  assert.equal((await request('/api/tasks',{gameIds:['1']})).status,409)
  await post('/api/tasks/'+stopped.id+'/stop')
  write(work+'finish','')
  const ready=await until(s=>s.maintenance.id===change.id && s.tasks.find(t=>t.id===batch.id)?.done===1)
  assert.equal(ready.source.message,'版本二')
  assert.equal(ready.maintenance.status,'ready')
  assert.deepEqual(ready.maintenance.resumed,[batch.id])
  assert.equal(ready.tasks.find(t=>t.id===stopped.id).status,'paused')
  assert.equal(ready.preparation.local.currencyCode,'EUR')
  const report=await (await request('/api/tasks/'+batch.id)).json()
  assert.equal(report.results[0].actual,'BRL')
  assert.ok(!JSON.stringify(report).includes('fixture-first-shop'))
  write('admin/lib/catalog.mjs','invalid module')
  const failed=await post(restart)
  const kept=await until(s=>s.maintenance.id===failed.id && s.maintenance.status==='failed')
  assert.equal(kept.source.message,'版本二')
  assert.deepEqual(kept.maintenance.resumed,[])
})

test('项目巡检在页面配置次数、记录修复、重启交接、停止不限次计划',async t=>{
  const {file,write,request,post,until,port}=await fixture(t)
  fs.mkdirSync(file('rules'))
  write('AGENTS.md','项目入口标记')
  write('rules/project-inspection.md','第一版巡检规则')
  write('fixture.mjs',`
    import fs from 'node:fs'
    import assert from 'node:assert/strict'
    let prompt=''
    for await(const chunk of process.stdin) prompt+=chunk
    assert.ok(process.argv.includes('--ephemeral') && process.argv.includes('workspace-write'))
    assert.ok(prompt.includes('项目入口标记') && !prompt.includes('external-prompt'))
    const first=prompt.includes('第一版巡检规则')
    if(!first) assert.ok(prompt.includes('新版巡检规则') && prompt.includes('上次遗留项'))
    console.log(JSON.stringify({type:'turn.started'}))
    console.log(JSON.stringify({type:'item.started',item:{type:'command_execution',command:'private-command'}}))
    const target='admin/lib/catalog.mjs'
    if(first) fs.writeFileSync(target,fs.readFileSync(target,'utf8').replace('版本一','巡检修复'))
    const result={summary:'检查已结束',findings:['缺少回显 <b>示例</b>'],fixes:first?['修复了结果回显']:[],
      files:first?[target]:[],verification:['检查通过 token=private-value'],pending:['上次遗留项'],
      restartRequired:true,verified:first || prompt.includes('仅页面修改')}
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}}))
    console.log(JSON.stringify({type:'turn.completed'}))
  `)
  const browser=await launchBrowser(path.dirname(file('fixture.mjs')))
  try {
    const page=await browser.tab()
    await page.send('Page.navigate',{url:'http://127.0.0.1:'+port+'/#/inspection'})
    const waiting=await page.evaluate(async()=>{
      for(let i=0;i<100&&!document.querySelector('[data-action="newInspection"]');i++) await new Promise(r=>setTimeout(r,40))
      const byId=id=>document.getElementById(id)
      const defaults=[byId('planMinutes').value,byId('planAlignToHour').checked]
      const initial=byId('inspectionStatus').innerText
      byId('planMinutes').value='90'
      document.querySelector('[data-action="newInspection"]').click()
      document.querySelector('[data-action="startInspection"]').click()
      for(let i=0;i<100&&!document.querySelector('[data-action="stopInspection"]');i++) await new Promise(r=>setTimeout(r,40))
      return {defaults,initial,scheduled:byId('inspectionStatus').innerText}
    })
    assert.deepEqual(waiting.defaults,['30',true])
    assert.match(waiting.initial,/当前巡检状态[\s\S]*未启动[\s\S]*下次巡检时间[\s\S]*未安排/)
    const plan=await until(s=>s.inspection.status==='waiting')
    assert.equal(plan.inspection.count,0)
    assert.match(waiting.scheduled,/等待首次巡检/)
    assert.ok(waiting.scheduled.includes(new Date(plan.inspection.nextAt).toTimeString().slice(0,8)))
    const configured=await page.evaluate(async()=>{
      document.querySelector('[data-action="stopInspection"]').click()
      const byId=id=>document.getElementById(id)
      for(let i=0;i<100&&!byId('planMinutes');i++) await new Promise(r=>setTimeout(r,40))
      const minutes=byId('planMinutes')
      minutes.value='40'
      const clock=Date.now
      Date.now=()=>new Date(2026,0,10,13,10).getTime()
      minutes.dispatchEvent(new Event('input',{bubbles:true}))
      const preview=document.querySelector('#inspectionStatus .inspection-timing small').textContent
      document.querySelector('[data-action="newInspection"]').click()
      const dialog=[byId('inspectionUnlimited').checked,byId('inspectionMinutes').value,byId('inspectionAlignToHour').checked]
      byId('inspectionAlignToHour').click()
      const immediate=document.querySelector('#dialog .inspection-timing small').textContent
      Date.now=clock
      byId('inspectionUnlimited').click()
      byId('inspectionLimit').value='1'
      document.querySelector('[data-action="startInspection"]').click()
      return {preview,dialog,immediate}
    })
    assert.deepEqual(configured.dialog,[true,'40',true])
    assert.match(configured.preview,/13:40 → 14:20 → 15:00/)
    assert.match(configured.immediate,/13:10 → 13:50 → 14:30/)
    const first=await until(s=>s.source.message==='巡检修复' && s.maintenance.status==='ready')
    assert.equal(first.inspection.status,'completed')
    assert.equal(first.inspection.intervalMinutes,40)
    assert.equal(first.inspection.alignToHour,false)
    const details=await page.evaluate(async()=>{
      const el=()=>document.querySelector('#inspectionLogs details')
      for(let i=0;i<180&&!el()?.textContent.includes('管理服务已重启');i++) await new Promise(r=>setTimeout(r,50))
      el()?.querySelector('summary').click()
      return el()?.innerText
    })
    assert.match(details,/修复了结果回显/)
    assert.match(details,/管理服务已重启/)
    assert.match(details,/<b>示例<\/b>/)
    assert.doesNotMatch(details,/private-command|private-value/)
    write('rules/project-inspection.md','新版巡检规则')
    await post('/api/inspection/start',{limit:null,intervalMinutes:1,alignToHour:false,prompt:'external-prompt'})
    const next=await until(s=>s.inspection.status==='waiting')
    assert.equal(next.maintenance.id,first.maintenance.id)
    const log=await (await request('/api/inspection/logs')).json()
    assert.equal(log.total,2)
    assert.ok(log.entries[0].pending.some(item=>item.includes('未触发安全重启')))
    assert.equal((await post('/api/inspection/stop')).status,'stopped')
    write('rules/project-inspection.md','新版巡检规则，仅页面修改')
    await post('/api/inspection/start',{limit:1,intervalMinutes:1,alignToHour:false})
    const unchanged=await until(s=>s.inspection.status==='completed')
    assert.equal(unchanged.maintenance.id,first.maintenance.id)
    const last=await (await request('/api/inspection/logs')).json()
    assert.ok(last.entries[0].pending.some(item=>item.includes('与运行版本一致')))
  } finally {await browser.close()}
})

test('巡检网络失败在原轮次内最多恢复一次，执行命令或写入后不重试',async t=>{
  const {file,write,request,post,until}=await fixture(t)
  fs.mkdirSync(file('rules'))
  write('AGENTS.md','项目入口')
  write('rules/project-inspection.md','测试恢复')
  write('fixture.mjs',`
    import fs from 'node:fs'
    let prompt=''
    for await(const chunk of process.stdin) prompt+=chunk
    const {round}=JSON.parse(prompt.trim().split('\\n').at(-1))
    const {scenario,calls}=JSON.parse(fs.readFileSync('attempts.json','utf8'))
    calls.push({id:round.id,number:round.number})
    fs.writeFileSync('attempts.json',JSON.stringify({scenario,calls}))
    const send=event=>console.log(JSON.stringify(event))
    send({type:'turn.started'})
    if(scenario==='recover' && calls.length===2) {
      const result={summary:'本轮核对成功',findings:[],fixes:[],verification:[],pending:[],files:[],
        restartRequired:false,verified:false}
      send({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}})
      send({type:'turn.completed'})
    } else {
      if(scenario==='command_execution') send({type:'item.started',item:{type:scenario,command:'private-command'}})
      if(scenario==='file_change') send({type:'item.completed',item:{type:scenario}})
      if(scenario==='malformed') console.log('invalid JSON')
      if(scenario==='transient') send({type:'error',message:'reconnecting private-error'})
      else send({type:'turn.failed',error:{message:'stream disconnected before completion private-error'}})
      process.exitCode=1
    }
  `)
  let total=0
  for(const [scenario,attempts] of [['recover',2],['command_execution',1],['file_change',1],['malformed',1],
    ['transient',1],['repeat',2]]) {
    write('attempts.json',JSON.stringify({scenario,calls:[]}))
    await post('/api/inspection/start',{limit:1,intervalMinutes:1,alignToHour:false})
    const {inspection}=await until(s=>s.inspection.status==='completed')
    assert.equal(inspection.count,1)
    const log=await (await request('/api/inspection/logs')).json()
    assert.equal(log.total,++total)
    const entry=log.entries[0]
    assert.equal(entry.status,scenario==='recover'?'completed':'failed',scenario)
    const {calls}=JSON.parse(fs.readFileSync(file('attempts.json'),'utf8'))
    assert.deepEqual(calls,Array(attempts).fill({id:entry.id,number:1}),scenario)
    if(scenario==='recover') assert.match(entry.checks.join(' '),/恢复|重试/)
    assert.doesNotMatch(JSON.stringify(entry),/private-command|private-error/)
  }
})
