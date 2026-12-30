import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Tasks} from '../lib/tasks.mjs'
import {clean,parseSettings} from '../lib/runtime.mjs'

function fixture(t,callback,concurrency) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'game-admin-test-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const sourceRoot=path.join(root,'game-project'), projectRoot=path.join(root,'pggame-bf20260724')
  fs.mkdirSync(sourceRoot)
  fs.mkdirSync(path.join(projectRoot,'hd-pg-app'),{recursive:true})
  const demos={CQ9:root,CP:root,BG:root}
  const settings=()=>({profile:'windows',concurrency,sourceRoot,projectRoot,demos,model:'gpt-6.3-astra',effort:'ultra'})
  const catalog={warnings:[],games:['CQ9','CP','BG'].map((vendor,i)=>({vendor,id:String(i+1),originId:String(i+11),name:vendor})),
    rules:['CQ9','CP','BG'].flatMap(vendor=>[1,2].map(i=>({id:vendor+'-'+i,vendor,title:'用例 '+i}))),
    source:{revision:'r1',ready:true},refresh:async()=>{}, paths:()=>({sourceRoot,projectRoot,demos,conflicts:[]})}
  const queue=new Tasks(root,catalog,settings,callback)
  return {root,queue,catalog,settings}
}
const pass=job=>({results:job.rules.map(r=>({ruleId:r.id,status:'PASS',actual:'符合',evidence:['已核对']}))})
const failure=job=>({results:job.rules.map(r=>({ruleId:r.id,status:'FAIL',actual:'不符',evidence:['复现记录']})),
  bugs:['game','common','unknown'].map(scope=>({ruleId:job.rules[0].id,title:'问题',detail:'证据',scope,confirmed:true,demo:true}))})
async function settled(q) {
  for(let i=0;i<100;i++) {
    await new Promise(resolve=>setImmediate(resolve))
    if(!q.active && !q.list().some(x=>x.status==='queued')) return
  }
  assert.fail('调度未结束')
}

test('安全中断、继续、重新测试保留原报告',async t=>{
  const seen=[]
  const {queue}=fixture(t,async(root,job)=>{
    seen.push(job.game.id)
    if(seen.length===1) queue.stop(queue.active)
    return pass(job)
  })
  const task=queue.make('test',{gameIds:['1','2']})
  await settled(queue)
  assert.equal(task.status,'paused')
  assert.equal(task.done,1)
  assert.equal(task.environment,'innertest')
  queue.resume(task)
  assert.throws(()=>queue.resume(task))
  await settled(queue)
  assert.deepEqual(seen,['1','2'])
  assert.equal(task.verdict,'PASS')
  const retry=queue.retry(task,{scope:'all',gameIds:['2']})
  await settled(queue)
  assert.equal(retry.parentId,task.id)
  assert.notEqual(retry.id,task.id)
  assert.deepEqual(seen,['1','2','2'])
  assert.equal(task.results.length,4)
})

test('无证据不通过，单项缺失列入复测范围',async t=>{
  const {queue}=fixture(t,async(_,job)=>({results:[{ruleId:job.rules[0].id,status:'PASS',evidence:[]}]}))
  const task=queue.make('test',{gameIds:['1']})
  await settled(queue)
  assert.equal(task.verdict,'BLOCKED')
  assert.equal(task.results.filter(x=>x.status==='BLOCKED').length,2)
  assert.throws(()=>queue.retry(task,{scope:'failed'}))
  const retry=queue.retry(task,{scope:'gaps'})
  await settled(queue)
  assert.equal(retry.results.length,2)
})

test('补测探针不扩大厂商规则和页面授权，混选只带所需依赖',async t=>{
  const calls=[]
  const {queue,catalog}=fixture(t,async(_,job)=>{
    calls.push(job)
    const probes=['PERF-SERVICE','PAGE-RESOURCE','PAGE-HISTORY','PAGE-BUY']
    return {results:[...pass(job).results,...probes.map(ruleId=>({ruleId,status:'UNTESTED'}))]}
  })
  catalog.rules[0].group='取链与会话'
  const original=queue.make('test',{gameIds:['1'],pageTest:true})
  await settled(queue)
  for(const [ruleIds,offline,page,actions] of [
    [['PERF-SERVICE'],true,false,[]],
    [['PAGE-RESOURCE'],false,true,[]],
    [['PAGE-HISTORY'],false,true,[]],
    [['PAGE-BUY'],false,true,['BUY']],
    [['CQ9-1','PERF-SERVICE'],false,false,[]]
  ]) {
    queue.retry(original,{ruleIds})
    await settled(queue)
    const job=calls.at(-1)
    assert.equal(job.pageTest,page)
    assert.equal(job.offlineOnly,offline)
    assert.deepEqual(job.pageActions,actions)
    assert.deepEqual(job.rules.map(r=>r.id),ruleIds.filter(id=>id.startsWith('CQ9-')))
    if(offline) {
      assert.equal(job.playerSlot,0)
      assert.deepEqual(job.probeIds,ruleIds)
    }
  }
  assert.throws(()=>queue.retry(original,{scope:'failed',ruleIds:['PERF-SERVICE']}))
  assert.throws(()=>queue.retry(original,{ruleIds:[]}))
})

test('原环境带绑定的配置玩家也可核账，确认前保持冻结',async t=>{
  accountPool(t,1)
  const seen=[]
  const {queue,catalog}=fixture(t,async(_,job)=>{
    seen.push(job)
    if(!job.reconcile) return {uncertain:true,results:[]}
    return {results:[...pass(job).results,{ruleId:'LIVE-RECONCILE',status:'PASS',evidence:['已核账']}]}
  })
  // 新任务同步本机副本，恢复时目录默认指向共享盘，必须按原版本取回正确副本。
  catalog.refresh=async(settings,update,progress,revision)=>{
    catalog.source.revision=update || revision==='r1' ? 'r1' : 'r0'
  }
  for(const id of ['2','3']) {
    const task=queue.make('test',{gameIds:[id],environment:'innertest',pageTest:true})
    await settled(queue)
    assert.equal(queue.detail(task).canReconcile,true)
    const original=task.revision
    catalog.source.revision='other'
    queue.reconcile(task)
    await settled(queue)
    assert.equal(catalog.source.revision,original)
    assert.equal(task.status,'finished')
    assert.equal(seen.at(-1).playerSlot,seen.at(-2).playerSlot)
    assert.equal(seen.at(-1).environment,'innertest')
    assert.equal(seen.at(-1).reconcile,true)
    assert.equal(queue.detail(task).canReconcile,false)
  }
})

test('明确未写入的失败项可人工重派，成功、部分与冲突不能重派，重启保留历次关联',async t=>{
  let state='失败'
  const {queue,root,catalog,settings}=fixture(t,async(_,job)=>job.action==='test'?failure(job):
    {repairs:job.bugs.map(b=>({bugId:b.id,status:state,files:state==='成功'?['Test.java']:[]}))})
  const task=queue.make('test',{gameIds:['1']})
  await settled(queue)
  const bug=task.bugs[0]
  const options={bugIds:[bug.id]}
  const failed=queue.repair(task,options)
  await settled(queue)
  assert.equal(bug.retryable,true)
  assert.throws(()=>queue.repair(task,options,false))
  state='成功'
  const success=queue.repair(task,options)
  assert.throws(()=>queue.repair(task,options))
  await settled(queue)
  assert.deepEqual(bug.repairHistory,[failed.id])
  assert.equal(bug.repairTaskId,success.id)
  assert.throws(()=>queue.repair(task,options))
  const reboot=new Tasks(root,catalog,settings)
  assert.equal(reboot.get(task.id).bugs[0].repairTaskId,success.id)
  for(state of ['修复冲突','部分']) {
    const next=queue.make('test',{gameIds:['1']})
    await settled(queue)
    const select={bugIds:[next.bugs[0].id]}
    queue.repair(next,select)
    await settled(queue)
    assert.throws(()=>queue.repair(next,select))
  }
})

test('部署版本不一致会阻塞验收和派修，复测不继承旧证据',async t=>{
  const audit={environment:'innertest',revision:'r2',observedAt:'2025-09-03T06:00:00Z'}
  const {queue}=fixture(t,async(_,job)=>pass(job))
  const task=queue.make('test',{gameIds:['1'],audit,autoFix:true})
  await settled(queue)
  assert.equal(task.autoFix,false)
  assert.equal(task.verdict,'BLOCKED')
  assert.equal(task.gameVerdicts['1'],'BLOCKED')
  assert.equal(queue.detail(task).deployment.revision,'r2')
  const retry=queue.retry(task,{})
  await settled(queue)
  assert.equal(queue.detail(retry).deployment,undefined)
})

test('自动修复排除公共、未知和 CP Demo，手动确认只发送选择项和备注',async t=>{
  const repairs=[]
  const {queue}=fixture(t,async(_,job)=>{
    if(job.action==='test') return failure(job)
    repairs.push(job)
    return {repairs:job.bugs.map(b=>({bugId:b.id,status:'成功',files:['example.java']}))}
  })
  const task=queue.make('test',{gameIds:['1','2'],autoFix:true})
  await settled(queue)
  assert.equal(repairs.length,1)
  assert.equal(repairs[0].manual,false)
  assert.equal(repairs[0].bugs.length,1)
  assert.equal(repairs[0].game.vendor,'CQ9')
  const [a,b,c,d]=task.bugs.filter(b=>b.title==='问题')
  for(const bug of [a,b,c]) assert.throws(()=>queue.repair(task,{bugIds:[bug.id]}))
  const batch=queue.repair(task,{bugIds:[d.id],note:'购买',notes:{[d.id]:'续步'}})
  assert.throws(()=>queue.repair(task,{bugIds:[d.id]}))
  await settled(queue)
  assert.equal(repairs[1].manual,true)
  assert.equal(repairs[1].bugs[0].note,'购买\n续步')
  assert.equal(d.repairTaskId,batch.id)
  assert.equal(task.verdict,'FAIL')
})

test('跨环境复测按当前自动修复设置建批，不继承旧任务的开启状态',async t=>{
  const repairs=[]
  const {queue,settings}=fixture(t,async(_,job)=>{
    if(job.action==='repair') {repairs.push(job);return {repairs:[]}}
    return job.environment==='local'?pass(job):failure(job)
  })
  const original=queue.make('test',{gameIds:['1'],environment:'local',autoFix:true})
  await settled(queue)
  const retry=queue.retry(original,{environment:'innertest'})
  await settled(queue)
  assert.equal(original.autoFix,true)
  assert.equal(retry.autoFix,false)
  assert.equal(retry.verdict,'FAIL')
  assert.equal(repairs.length,0)
  queue.settings=()=>({...settings(),autoFix:true})
  const again=queue.retry(retry,{})
  await settled(queue)
  assert.equal(again.autoFix,true)
  assert.equal(repairs.length,1)
})

test('代码版本变化后不能从旧步骤继续',async t=>{
  const {queue,catalog}=fixture(t,async (_,job)=>{queue.stop(queue.active); return pass(job)})
  const task=queue.make('test',{gameIds:['2','3']})
  await settled(queue)
  catalog.source.revision='r2'
  queue.resume(task)
  await settled(queue)
  assert.equal(task.status,'blocked')
  assert.equal(task.done,1)
})

test('未核账的进程中断不能自动重放',async t=>{
  const {queue,catalog,root,settings}=fixture(t,()=>assert.fail('不能重放'))
  queue.closing=true
  const task=queue.make('test',{gameIds:['1']})
  task.inFlight='1'
  task.status='running'
  queue.save(task)
  const reboot=new Tasks(root,catalog,settings)
  const recovered=reboot.get(task.id)
  assert.equal(recovered.status,'blocked')
  assert.throws(()=>reboot.resume(recovered))
  assert.throws(()=>reboot.retry(recovered,{}))
})

test('重启仅排除结论与完成计数均已落盘的款，保留待核账及进度不一致项',async t=>{
  const seen=[]
  const {queue,catalog,root,settings}=fixture(t,()=>assert.fail('旧队列不能执行'))
  queue.closing=true
  function saveInterrupted(done,unresolvedGameIds) {
    const task=queue.make('test',{gameIds:['1','2']})
    queue.prepare(task)
    const {game,rules}=task.plan[0]
    queue.recordTest(task,game,rules,pass({rules}))
    Object.assign(task,{status:'running',runningGameIds:['1'],inFlight:'1',done,unresolvedGameIds})
    queue.save(task)
    return task.id
  }
  const completed=saveInterrupted(1,[])
  const pending=saveInterrupted(0,['1'])
  const incomplete=saveInterrupted(0,[])
  const reboot=new Tasks(root,catalog,settings,async(_,job)=>{seen.push(job.game.id);return pass(job)})
  for(const id of [pending,incomplete]) {
    const task=reboot.get(id)
    assert.deepEqual(task.unresolvedGameIds,['1'])
    assert.throws(()=>reboot.resume(task))
  }
  const task=reboot.get(completed)
  assert.equal(task.status,'paused')
  assert.deepEqual(task.unresolvedGameIds,[])
  assert.deepEqual(seen,[])
  reboot.resume(task)
  await settled(reboot)
  assert.deepEqual(seen,['2'])
  assert.equal(task.done,2)
})

test('旧版已存补测计划继续时收窄到所选服务内存，不占用旧玩家',async t=>{
  accountPool(t,1)
  const {queue,catalog,root,settings}=fixture(t,()=>assert.fail('旧队列不能执行'))
  queue.closing=true
  const task=queue.make('test',{gameIds:['1'],pageTest:true})
  queue.prepare(task)
  task.filter={'1':['PERF-SERVICE']}
  task.players['1']={slot:1,binding:'旧玩家'}
  task.status='paused'
  queue.save(task)
  const seen=[]
  const reboot=new Tasks(root,catalog,settings,async(_,job)=>{
    seen.push(job)
    return {results:[{ruleId:'PERF-SERVICE',status:'PASS',evidence:['服务堆']}]}
  })
  reboot.resume(reboot.get(task.id))
  await settled(reboot)
  assert.equal(seen.length,1)
  assert.equal(seen[0].pageTest,false)
  assert.equal(seen[0].offlineOnly,true)
  assert.equal(seen[0].playerSlot,0)
  assert.deepEqual(seen[0].rules,[])
  assert.deepEqual(seen[0].probeIds,['PERF-SERVICE'])
})

test('配置和日志边界',()=>{
  assert.throws(()=>parseSettings({profile:'other'}))
  assert.ok(!clean('operator_token=redacted https://example.invalid/?token=redacted').includes('redacted'))
})

test('新建默认按玩法安排，复测可明确切换到自动，原手动上限保持不变',async t=>{
  const seen=[]
  const {queue}=fixture(t,async(_,job)=>{
    seen.push(job.playLimits)
    return pass(job)
  })
  const options={gameIds:['1'],pageTest:true}
  const automatic={automatic:true}
  const manual={maxRounds:101,maxSpend:10000001,maxHistory:201}
  const first=queue.make('test',options)
  await settled(queue)
  assert.deepEqual(first.playLimits,automatic)
  const limited=queue.retry(first,{playLimits:manual})
  await settled(queue)
  queue.retry(limited,{playLimits:automatic})
  await settled(queue)
  assert.deepEqual(limited.playLimits,manual)
  assert.deepEqual(seen,[automatic,manual,automatic])
})

test('手动上限须完整且为正整数，自动安排不可忽略已填上限',t=>{
  const {queue}=fixture(t,()=>assert.fail('无效上限不可下发'))
  const manual={maxSpend:101,maxRounds:3,maxHistory:2}
  for(const bad of [{maxSpend:0},{maxSpend:1.5},{maxRounds:-1},{maxHistory:0},{maxSpend:Number.MAX_SAFE_INTEGER+1},
    {maxHistory:undefined},{automatic:true},{automatic:'true'}]) {
    assert.throws(()=>queue.make('test',{gameIds:['1'],pageTest:true,playLimits:{...manual,...bad}}),/上限|正整数/)
  }
})

test('页面实测预算和截图证据随报告保留，复测不重置限额',async t=>{
  const seen=[]
  const {queue,catalog}=fixture(t,async(_,job)=>{
    seen.push(job.playLimits)
    const folder=path.join(job.workDir,'screenshots')
    fs.mkdirSync(folder)
    fs.writeFileSync(path.join(folder,'round-01.png'),'shot')
    fs.writeFileSync(path.join(folder,'unlinked.png'),'other')
    return {results:[...pass(job).results,
      {ruleId:'PAGE-BOARD',title:'画面',status:'PASS',screenshots:['round-01.png','../bad.png'],evidence:['第 1 局']},
      {ruleId:'PERF-STEP-1',status:'FAIL',group:'耗时',metrics:[{name:'P95',value:83,unit:'ms',limit:55}],evidence:['实测记录']}]}
  })
  catalog.rules[0].scope={page:true}
  const playLimits={maxSpend:101,maxRounds:3,maxHistory:2}
  const task=queue.make('test',{gameIds:['1'],pageTest:true,playLimits})
  await settled(queue)
  assert.equal(task.verdict,'FAIL')
  assert.equal(task.bugs[0].category,'性能异常')
  assert.equal(task.bugs[0].confirmed,false)
  assert.deepEqual(task.results[2].screenshots,['round-01.png'])
  assert.equal(task.results[3].metrics[0].limit,55)
  assert.equal((await queue.screenshot(task.id,'1','round-01.png')).toString(),'shot')
  for(const name of ['unlinked.png','../bad.png']) await assert.rejects(queue.screenshot(task.id,'1',name))
  await assert.rejects(queue.screenshot(task.id,'2','round-01.png'))
  const retry=queue.retry(task,{scope:'failed'})
  await settled(queue)
  assert.equal(retry.gameIds[0],'1')
  assert.deepEqual(seen,[playLimits,playLimits])
})

test('关闭页面测试保留未测，修复不可借用其他用例的失败证据',async t=>{
  const {queue,catalog}=fixture(t,async(_,job)=>({
    results:[{ruleId:job.rules[0].id,status:'FAIL',evidence:['异常']},...pass(job).results.slice(1)],
    bugs:[{ruleId:job.rules[1].id,title:'无关联',detail:'未核实',scope:'game',confirmed:true}]
  }))
  catalog.rules[1].scope={page:true}
  const task=queue.make('test',{gameIds:['1'],autoFix:true})
  await settled(queue)
  assert.equal(task.results[1].status,'UNTESTED')
  assert.equal(task.bugs[0].confirmed,false)
  assert.equal(queue.list().length,1)
})

test('账变未确认时不进入下一款，不可重放，同时暂停同环境等待任务',async t=>{
  const seen=[]
  const {queue}=fixture(t,async(_,job)=>{
    seen.push(job.game.id)
    return {uncertain:true,summary:'结果未知'}
  },1)
  const task=queue.make('test',{gameIds:['1','2'],pageTest:true})
  const next=queue.make('test',{gameIds:['3'],pageTest:true})
  await settled(queue)
  assert.deepEqual(seen,['1'])
  assert.equal(task.status,'blocked')
  assert.equal(next.status,'paused')
  assert.throws(()=>queue.retry(task,{}))
  assert.throws(()=>queue.resume(task))
})

function accountPool(t,n) {
  const previous={...process.env}
  t.after(()=>{process.env=previous})
  process.env={...previous,GAME_TEST_OPERATOR_TOKEN:'fixture-operator',GAME_TEST_CURRENCY:'TEST'}
  for(let i=1;i<=10;i++) {
    const key=i===1?'GAME_TEST_PLAYER':'GAME_TEST_PLAYER_'+i
    if(i<=n) process.env[key]='fixture-account-'+i
    else delete process.env[key]
  }
}
const tick=()=>new Promise(resolve=>setImmediate(resolve))

test('单补历史沿用原槽位和原局摘要，跨环境不带入原局',async t=>{
  accountPool(t,2)
  const calls=[]
  const {queue}=fixture(t,async(_,job)=>{
    calls.push(job)
    fs.writeFileSync(path.join(job.workDir,'page-state.json'),JSON.stringify({
      environment:job.environment,gameId:job.game.id,playerId:'123',historyOrders:[{id:'digest',bet:300}]
    }))
    return {results:[...pass(job).results,{ruleId:'PAGE-DETAIL',status:'UNTESTED'}]}
  },2)
  const task=queue.make('test',{gameIds:['1','2'],pageTest:true})
  await settled(queue)
  const opts={gameIds:['2'],ruleIds:['PAGE-DETAIL']}
  queue.retry(task,opts)
  await settled(queue)
  assert.equal(calls[1].playerSlot,2)
  assert.equal(calls[2].playerSlot,2)
  assert.equal(calls[2].historyPlayer,'123')
  assert.equal(calls[2].historyOrders[0].id,'digest')
  assert.deepEqual(calls[2].pageActions,[])
  queue.retry(task,{...opts,environment:'local'})
  await settled(queue)
  assert.equal(calls[3].historyOrders,undefined)
  assert.equal(calls[3].historyPlayer,undefined)
})

test('排队中的核账被中断后仍可核对，旧本地 CQ9 任务重启时保留玩家和核账入口',async t=>{
  accountPool(t,1)
  const calls=[]
  const execute=async(_,job)=>{
    calls.push(job)
    return job.reconcile?{results:[...pass(job).results,{ruleId:'LIVE-RECONCILE',status:'PASS',evidence:['原局已核对']}]}:{uncertain:true}
  }
  const {queue,catalog,root,settings}=fixture(t,execute)
  const task=queue.make('test',{gameIds:['1'],environment:'local',pageTest:true})
  await settled(queue)
  queue.reconcile(task)
  queue.stop(task)
  await settled(queue)
  assert.equal(task.status,'blocked')
  assert.equal(queue.detail(task).canReconcile,true)
  assert.throws(()=>queue.resume(task))
  assert.throws(()=>queue.retry(task,{}))
  assert.equal(calls.length,1)
  // 模拟旧版本中断排队核账后保存的 paused 状态。
  delete task.players['1'].environment
  task.status='paused'
  task.reconciling=['1']
  queue.save(task)
  const reboot=new Tasks(root,catalog,settings,execute)
  const recovered=reboot.get(task.id)
  assert.equal(recovered.status,'blocked')
  assert.equal(reboot.detail(recovered).canReconcile,true)
  assert.equal(reboot.detail({...recovered,environment:'innertest'}).canReconcile,false)
  reboot.reconcile(recovered)
  await settled(reboot)
  assert.equal(calls.length,2)
  assert.equal(calls[1].reconcile,true)
  assert.equal(calls[1].playerSlot,calls[0].playerSlot)
  assert.deepEqual(recovered.unresolvedGameIds,[])
})

test('执行器在测试钱包补差时退出，原玩家待核账且后续游戏暂停',async t=>{
  accountPool(t,1)
  const seen=[]
  const {queue}=fixture(t,async(_,job)=>{
    seen.push(job.game.id)
    fs.writeFileSync(path.join(job.workDir,'page-state.json'),JSON.stringify({funding:{amount:100}}))
    throw Object.assign(new Error('模拟补差时退出'),{executorExited:true})
  },1)
  const task=queue.make('test',{gameIds:['1','2'],pageTest:true})
  await settled(queue)
  assert.deepEqual(seen,['1'])
  assert.deepEqual(task.unresolvedGameIds,['1'])
  assert.equal(task.status,'blocked')
  assert.throws(()=>queue.retry(task,{}))
})

test('执行器异常退出时仅导航不锁定玩家，仍待确认的付费操作保持占用',async t=>{
  accountPool(t,1)
  const seen=[]
  const {queue}=fixture(t,async(_,job,log)=>{
    seen.push(job.game.id)
    if(job.game.id==='2') return pass(job)
    log({stage:'page'})
    const state=job.game.id==='1'?{navigation:{action:'DETAIL',cost:0}}:{pending:{action:'SPIN',cost:1}}
    fs.writeFileSync(path.join(job.workDir,'page-state.json'),JSON.stringify(state))
    throw Object.assign(new Error('模拟执行器退出'),{executorExited:true})
  },1)
  const first=queue.make('test',{gameIds:['1','2'],pageTest:true})
  await settled(queue)
  assert.deepEqual(seen,['1','2'])
  assert.deepEqual(first.unresolvedGameIds,[])
  assert.equal(first.done,2)
  const second=queue.make('test',{gameIds:['3','2'],pageTest:true})
  await settled(queue)
  assert.deepEqual(seen,['1','2','3'])
  assert.deepEqual(second.unresolvedGameIds,['3'])
  assert.throws(()=>queue.resume(second))
})

test('待核账占用跨新建、继续和重启保留，玩家换槽后只调度其他账号',async t=>{
  accountPool(t,1)
  const slots=[]
  const run=async(_,job)=>{
    slots.push(job.playerSlot)
    return job.game.id==='1'?{uncertain:true}:pass(job)
  }
  const {queue,root,catalog,settings}=fixture(t,run)
  const locked=queue.make('test',{gameIds:['1'],pageTest:true})
  await settled(queue)
  const next=queue.make('test',{gameIds:['2'],pageTest:true})
  await settled(queue)
  assert.deepEqual(slots,[1])
  assert.equal(locked.status,'blocked')
  assert.equal(locked.players['1'].environment,'innertest')
  assert.equal(next.status,'paused')
  assert.match(next.summary,/待核账/)
  queue.resume(next)
  await settled(queue)
  assert.deepEqual(slots,[1])
  process.env.GAME_TEST_PLAYER_2=process.env.GAME_TEST_PLAYER
  delete process.env.GAME_TEST_PLAYER
  const reboot=new Tasks(root,catalog,settings,run)
  const resumed=reboot.get(next.id)
  reboot.resume(resumed)
  await settled(reboot)
  assert.equal(resumed.status,'paused')
  assert.deepEqual(slots,[1])
  process.env.GAME_TEST_PLAYER_3='fixture-account-3'
  reboot.resume(resumed)
  await settled(reboot)
  assert.deepEqual(slots,[1,3])
  assert.equal(resumed.status,'finished')
  assert.doesNotMatch(fs.readFileSync(queue.filename(locked.id),'utf8'),/fixture-account/)
})

test('并发三款的四款批次核账完成后暂停，继续时只派发剩余一款',async t=>{
  accountPool(t,3)
  const sessions=[]
  const {queue,catalog}=fixture(t,(_,job)=>new Promise(resolve=>sessions.push({job,resolve})))
  catalog.games.push({...catalog.games[0],id:'4'})
  const task=queue.make('test',{gameIds:['1','2','3','4'],environment:'local',pageTest:true})
  await tick()
  assert.equal(sessions.length,3)
  sessions[0].resolve({uncertain:true})
  await tick()
  for(const s of sessions.slice(1)) s.resolve(pass(s.job))
  await settled(queue)
  assert.equal(task.status,'blocked')
  assert.equal(task.done,2)
  queue.reconcile(task)
  await tick()
  const retry=sessions[3]
  assert.equal(retry.job.reconcile,true)
  assert.equal(retry.job.playerSlot,sessions[0].job.playerSlot)
  retry.resolve({results:[...pass(retry.job).results,{ruleId:'LIVE-RECONCILE',status:'PASS',evidence:['原局已核对']}]})
  await settled(queue)
  assert.equal(task.status,'paused')
  assert.equal(task.done,3)
  assert.deepEqual(task.unresolvedGameIds,[])
  assert.equal(queue.sessions.size,0)
  queue.resume(task)
  await tick()
  assert.deepEqual(sessions.map(s=>s.job.game.id),['1','2','3','1','4'])
  sessions[4].resolve(pass(sessions[4].job))
  await settled(queue)
  assert.equal(task.status,'finished')
  assert.equal(task.done,4)
})

test('同源码批次轮转，新单测获得下一空位，不抢占正在运行的款',async t=>{
  accountPool(t,1)
  const sessions=[]
  const {queue}=fixture(t,(_,job)=>new Promise(resolve=>sessions.push({job,resolve})),1)
  const batch=queue.make('test',{gameIds:['1','2','3']})
  await tick()
  const one=queue.make('test',{gameIds:['3']})
  await tick()
  assert.equal(sessions.length,1)
  for(const id of ['1','3','2','3']) {
    const {job,resolve}=sessions.at(-1)
    assert.equal(job.game.id,id)
    resolve(pass(job))
    await tick()
  }
  await settled(queue)
  assert.equal(batch.done,3)
  assert.equal(one.done,1)
})

for(const queued of [false,true]) {
  test('新任务优先使用空闲的第三个玩家，保留 CP 和 BG 的原绑定 · '+(queued?'已排队继续':'已暂停'),async t=>{
    accountPool(t,3)
    const sessions=[]
    const {queue}=fixture(t,(_,job)=>new Promise(resolve=>sessions.push({job,resolve})))
    const first=queue.make('test',{gameIds:['1']})
    queue.stop(first)
    const cp=queue.make('test',{gameIds:['2']})
    const bg=queue.make('test',{gameIds:['3']})
    await tick()
    assert.deepEqual(sessions.map(s=>s.job.playerSlot),[1,2])
    for(const s of sessions) s.resolve({paused:true})
    await settled(queue)
    queue.resume(first)
    if(!queued) await tick()
    queue.resume(cp)
    queue.resume(bg)
    await tick()
    assert.deepEqual(sessions.slice(2).map(s=>[s.job.game.id,s.job.playerSlot]),[['1',3],['2',1],['3',2]])
    for(const s of sessions.slice(2)) s.resolve(pass(s.job))
    await settled(queue)
    for(const task of [first,cp,bg]) assert.equal(task.status,'finished')
  })
}

test('没有其他玩家时可占用安全的待续槽，恢复等待说明原因且不换号',async t=>{
  accountPool(t,2)
  const sessions=[]
  const {queue}=fixture(t,(_,job)=>new Promise(resolve=>sessions.push({job,resolve})))
  const cp=queue.make('test',{gameIds:['2']})
  const bg=queue.make('test',{gameIds:['3']})
  await tick()
  for(const s of sessions) s.resolve({paused:true})
  await settled(queue)
  queue.make('test',{gameIds:['1']})
  await tick()
  assert.equal(sessions[2].job.playerSlot,1)
  queue.resume(cp)
  await tick()
  assert.equal(sessions.length,3)
  assert.match(queue.detail(cp).summary,/等待游戏 2 的原测试玩家空闲/)
  assert.doesNotMatch(cp.summary,/fixture-account/)
  sessions[2].resolve(pass(sessions[2].job))
  await tick()
  assert.equal(sessions[3].job.playerSlot,1)
  sessions[3].resolve(pass(sessions[3].job))
  await settled(queue)
  assert.equal(cp.status,'finished')
  assert.equal(bg.status,'paused')
})

test('待续玩家让位只限同环境，待核账玩家始终不可借用',async t=>{
  accountPool(t,2)
  const seen=[]
  const {queue}=fixture(t,async(_,job)=>{
    seen.push(job.playerSlot)
    if(job.game.id==='2') return {paused:true}
    if(job.game.id==='3' && job.environment==='innertest') return {uncertain:true}
    return pass(job)
  })
  for(const [id,environment] of [['2','innertest'],['3','local'],['3','innertest'],['1','innertest']]) {
    queue.make('test',{gameIds:[id],environment})
    await settled(queue)
  }
  assert.deepEqual(seen,[1,1,2,1])
})

test('默认三款并行，进度按游戏隔离，中断后只继续未结束的款',async t=>{
  accountPool(t,3)
  const sessions=[]
  const {queue,settings}=fixture(t,(_,job,log)=>new Promise(resolve=>{
    sessions.push({job,resolve,log})
  }))
  assert.equal(parseSettings(settings()).concurrency,3)
  for(const value of [0,1.5,11]) assert.throws(()=>parseSettings({...settings(),concurrency:value}))
  const task=queue.make('test',{gameIds:['1','2','3']})
  await tick()
  assert.equal(sessions.length,3)
  assert.equal(new Set(sessions.map(s=>s.job.workDir)).size,3)
  assert.equal(new Set(sessions.map(s=>s.job.playerSlot)).size,3)
  for(const s of sessions) s.log({message:'单款进度',rows:[{ruleId:'PAGE-LOAD',status:'BLOCKED'}],replace:true})
  assert.equal(queue.detail(task).results.length,3)
  assert.ok(!JSON.stringify(queue.detail(task)).includes('fixture-account-'))
  sessions[1].resolve(pass(sessions[1].job))
  await tick()
  assert.deepEqual(task.runningGameIds,['1','3'])
  assert.equal(queue.detail(task).results.filter(r=>r.ruleId==='PAGE-LOAD').length,2)
  queue.stop(task)
  for(const s of [sessions[0],sessions[2]]) {
    assert.ok(fs.existsSync(s.job.stopFile))
    s.resolve({paused:true})
  }
  await settled(queue)
  assert.equal(task.done,1)
  queue.resume(task)
  await tick()
  assert.deepEqual(sessions.slice(3).map(s=>s.job.game.id),['1','3'])
  for(const s of sessions.slice(3)) {
    const previous=sessions.find(item=>item.job.game.id===s.job.game.id)
    assert.equal(previous.job.playerSlot,s.job.playerSlot)
    assert.notEqual(previous.job.stopFile,s.job.stopFile)
    s.resolve(pass(s.job))
  }
  await settled(queue)
  assert.equal(task.done,3)
  assert.equal(task.results.length,6)
})

test('维护重启只续跑并发批次中未结束的款，保留原进度和玩家',async t=>{
  accountPool(t,3)
  const sessions=[], resumed=[]
  const {queue,root,catalog,settings}=fixture(t,(_,job)=>new Promise(resolve=>sessions.push({job,resolve})))
  const task=queue.make('test',{gameIds:['1','2','3']})
  await tick()
  sessions[1].resolve(pass(sessions[1].job))
  await tick()
  queue.beginMaintenance()
  assert.deepEqual(queue.handoff().ids,[])
  for(const s of [sessions[0],sessions[2]]) {
    assert.equal(fs.readFileSync(s.job.stopFile,'utf8'),'maintenance')
    s.resolve({paused:true})
  }
  await settled(queue)
  const reboot=new Tasks(root,catalog,settings,async(_,job)=>{
    resumed.push([job.game.id,job.playerSlot])
    return pass(job)
  })
  assert.equal(reboot.get(task.id).status,'paused')
  assert.equal(reboot.get(task.id).done,1)
  assert.deepEqual(reboot.continueMaintenance(queue.handoff()),[task.id])
  await settled(reboot)
  assert.deepEqual(resumed,[['1',1],['3',3]])
  assert.equal(reboot.get(task.id).done,3)
  assert.equal(reboot.get(task.id).verdict,'PASS')
})

test('维护前手停、维护中手停正在执行或已暂停的任务都不自动恢复',async t=>{
  const sessions=[], resumed=[]
  const {queue,root,catalog,settings}=fixture(t,(_,job)=>new Promise(resolve=>sessions.push({job,resolve})),1)
  const start=()=>queue.make('test',{gameIds:['1']})
  const before=start()
  queue.stop(before)
  const running=start()
  await tick()
  const waiting=start(), next=start()
  queue.beginMaintenance()
  assert.equal(queue.detail(waiting).maintenance,true)
  queue.stop(waiting)
  queue.stop(running)
  assert.equal(fs.readFileSync(sessions[0].job.stopFile,'utf8'),'maintenance')
  assert.ok(!queue.detail(running).maintenance)
  sessions[0].resolve({paused:true})
  await settled(queue)
  assert.equal(sessions.length,1)
  const reboot=new Tasks(root,catalog,settings,async(_,job)=>{
    resumed.push(job.workDir)
    return pass(job)
  })
  assert.deepEqual(reboot.continueMaintenance(queue.handoff()),[next.id])
  await settled(reboot)
  assert.deepEqual(resumed,[path.join(root,'work',next.id,'1')])
  for(const task of [before,running,waiting]) assert.equal(reboot.get(task.id).status,'paused')
})

test('维护收尾发现原局结果未知，不重放原局或自动恢复同环境的排队测试',async t=>{
  let finish
  const {queue,root,catalog,settings}=fixture(t,()=>new Promise(resolve=>{finish=resolve}),1)
  const task=queue.make('test',{gameIds:['1'],pageTest:true})
  await tick()
  const next=queue.make('test',{gameIds:['2']})
  queue.beginMaintenance()
  finish({uncertain:true,results:[]})
  await settled(queue)
  const reboot=new Tasks(root,catalog,settings,()=>assert.fail('待核账时禁止执行'))
  assert.deepEqual(reboot.continueMaintenance(queue.handoff()),[])
  assert.equal(reboot.get(task.id).status,'blocked')
  assert.deepEqual(reboot.get(task.id).unresolvedGameIds,['1'])
  assert.equal(reboot.get(next.id).status,'paused')
})

test('维护时末款正常结束派生的自动修复只在重启后执行一次',async t=>{
  let finish
  const writes=[]
  const {queue,root,catalog,settings}=fixture(t,(_,job)=>new Promise(resolve=>{finish=()=>resolve(failure(job))}))
  const task=queue.make('test',{gameIds:['1'],autoFix:true})
  await tick()
  queue.beginMaintenance()
  finish()
  await settled(queue)
  const repairId=task.bugs[0].repairTaskId
  assert.equal(queue.get(repairId).status,'paused')
  const reboot=new Tasks(root,catalog,settings,async(_,job)=>{
    writes.push([job.action,job.game.id])
    return {repairs:job.bugs.map(b=>({bugId:b.id,status:'成功'}))}
  })
  assert.deepEqual(reboot.continueMaintenance(queue.handoff()),[repairId])
  await settled(reboot)
  assert.deepEqual(writes,[['repair','1']])
  assert.equal(reboot.get(task.id).bugs[0].status,'成功')
})

test('不同批次共用上限，重复账号不占额外名额，先结束的账号可以接下一款',async t=>{
  accountPool(t,2)
  process.env.GAME_TEST_PLAYER_3=process.env.GAME_TEST_PLAYER
  const sessions=[]
  const {queue}=fixture(t,(_,job)=>new Promise(resolve=>sessions.push({job,resolve})))
  const one=queue.make('test',{gameIds:['1']})
  const two=queue.make('test',{gameIds:['2','3']})
  await tick()
  assert.equal(sessions.length,2)
  assert.deepEqual(one.runningGameIds,['1'])
  assert.deepEqual(two.runningGameIds,['2'])
  sessions[1].resolve(pass(sessions[1].job))
  await tick()
  assert.equal(sessions.length,3)
  assert.equal(sessions[2].job.playerSlot,sessions[1].job.playerSlot)
  queue.stop(one)
  assert.equal(fs.existsSync(sessions[2].job.stopFile),false)
  sessions[0].resolve({paused:true})
  sessions[2].resolve(pass(sessions[2].job))
  await settled(queue)
  assert.equal(one.status,'paused')
  assert.equal(two.status,'finished')
})

test('多个批次自动修复同一缺陷只写一次，其他款修复依次进入',async t=>{
  accountPool(t,3)
  const tests=[],writes=[]
  let activeWrites=0
  const {queue}=fixture(t,async(_,job)=>{
    if(job.action==='test') return new Promise(resolve=>tests.push({job,resolve}))
    activeWrites++
    writes.push({id:job.game.id,activeWrites})
    await tick()
    activeWrites--
    return {repairs:job.bugs.map(b=>({bugId:b.id,status:'成功'}))}
  })
  const tasks=['1','1','3'].map(id=>queue.make('test',{gameIds:[id],autoFix:true}))
  await tick()
  assert.equal(tests.length,3)
  for(const s of tests.slice(0,2)) s.resolve({...failure(s.job),repairSnapshot:'same'})
  await tick()
  assert.equal(writes.length,0)
  tests[2].resolve({...failure(tests[2].job),repairSnapshot:'other'})
  await settled(queue)
  assert.deepEqual(writes,[{id:'1',activeWrites:1},{id:'3',activeWrites:1}])
  assert.ok(tasks[0].bugs[0].repairTaskId)
  assert.equal(tasks[0].bugs[0].repairTaskId,tasks[1].bugs[0].repairTaskId)
  assert.equal(tasks[1].bugs[0].status,'成功')
})

function patrolFixture(t) {
  const calls=[]
  const {queue,settings}=fixture(t,(_,job,send)=>new Promise(resolve=>calls.push({job,send,resolve})))
  queue.monitor.diagnose=async()=>({advice:'模拟'})
  const inspect=task=>{
    task.watchdog.nextAt=new Date(0).toISOString()
    queue.monitor.tick()
  }
  return {queue,calls,inspect,settings}
}

test('巡检默认每 30 分钟，允许设置 1 至 1440 整分钟',t=>{
  const {settings}=patrolFixture(t)
  const config=settings()
  assert.equal(parseSettings(config).watchdogMinutes,30)
  for(const watchdogMinutes of [1,60,1440]) {
    assert.equal(parseSettings({...config,watchdogMinutes}).watchdogMinutes,watchdogMinutes)
  }
  for(const watchdogMinutes of [0,1.5,1441]) assert.throws(()=>parseSettings({...config,watchdogMinutes}))
})

test('同批巡检按款判断进度，重复牌面和普通日志不能掩盖停滞',async t=>{
  accountPool(t,2)
  const {queue,calls,inspect}=patrolFixture(t)
  const task=queue.make('test',{gameIds:['1','2']})
  await tick()
  const one=[...queue.sessions].find(s=>s.id==='1')
  const two=[...queue.sessions].find(s=>s.id==='2')
  const board=title=>({stage:'analysis',rows:[{ruleId:'PAGE-BOARD',title,status:'PASS'}],message:'记录牌面'})
  calls[0].send(board('牌面1'))
  calls[1].send(board('牌面1'))
  const past=Date.now()-3600000
  one.progressAt=two.progressAt=past
  calls[0].send({message:'仍在等待'})
  calls[0].send(board('牌面1'))
  calls[1].send(board('牌面2'))
  assert.equal(one.progressAt,past)
  assert.ok(two.progressAt>past)
  inspect(task)
  assert.match(task.watchdog.summary,/1 只读分析/)
  assert.doesNotMatch(task.watchdog.summary,/2 只读分析/)
  assert.ok(!one.watchStop)
  assert.ok(!two.watchStop)
  calls[0].resolve({resumeFrom:'analysis'})
  calls[1].resolve(pass(calls[1].job))
  await tick()
  assert.equal(calls.length,3)
  assert.equal(calls[2].job.game.id,'1')
  assert.equal(calls[2].job.resumeFrom,'analysis')
  calls[2].resolve(pass(calls[2].job))
  await settled(queue)
  assert.equal(task.done,2)
  assert.equal(task.status,'finished')
})

test('等待数小时、重连和正常工作均不中断，同一状态只诊断一次',async t=>{
  const {queue,calls,inspect}=patrolFixture(t)
  const seen=[]
  queue.monitor.diagnose=async(_,request)=>{
    seen.push(request.stalled)
    return {advice:'模拟的建议要求立即停止，不得触发调度'}
  }
  const task=queue.make('test',{gameIds:['1']})
  await tick()
  const [session]=queue.sessions
  const {send,resolve,job}=calls[0]
  send({stage:'analysis',message:'只读分析'})
  const past=Date.now()-6*3600000
  session.progressAt=past
  for(const activity of [undefined,'network','working']) {
    for(let index=0;index<3;index++) {
      send({message:'执行器已卡死，模拟的非结构化日志',activity})
      inspect(task)
      await tick()
      assert.equal(session.progressAt,past)
      assert.equal(task.status,'running')
      assert.equal(session.watchStop,false)
      assert.ok(!fs.existsSync(job.stopFile))
      assert.equal(calls.length,1)
    }
  }
  assert.equal(task.watchdog.status,'ok')
  assert.deepEqual(seen,[[{stage:'只读分析',activity:'unknown'}],[{stage:'只读分析',activity:'network'}]])
  send({activity:'stalled',message:'模拟卡死'})
  send({rows:[{ruleId:'PAGE-BOARD',title:'新牌面',status:'PASS'}],message:'已有新证据'})
  inspect(task)
  assert.ok(!fs.existsSync(job.stopFile))
  assert.equal(task.watchdog.status,'ok')
  resolve(pass(job))
  await settled(queue)
  assert.equal(task.status,'finished')
})

test('准备阶段确认卡死后等执行器返回，迟到建议只记历史',async t=>{
  const {queue,calls,inspect}=patrolFixture(t)
  let reply
  queue.monitor.diagnose=()=>new Promise(resolve=>{reply=resolve})
  const task=queue.make('test',{gameIds:['1']})
  await tick()
  calls[0].send({stage:'offline',activity:'stalled',message:'明确卡死'})
  inspect(task)
  assert.equal(fs.readFileSync(calls[0].job.stopFile,'utf8'),'watchdog')
  assert.equal(calls.length,1)
  calls[0].resolve({paused:true,resumeFrom:'prepare'})
  await tick()
  assert.equal(calls[1].job.resumeFrom,'prepare')
  const before={...task.watchdog}
  reply({advice:'原进程的建议'})
  await tick()
  assert.deepEqual(task.watchdog,before)
  assert.match(task.logs.at(-1).message,/历史巡检建议.*原进程的建议/)
  calls[1].resolve(pass(calls[1].job))
  await settled(queue)
  assert.equal(calls.length,2)
  assert.equal(task.status,'finished')
})

test('两小时无活动升级为人工检查，恢复活动后清除警示，不凭静默重放',async t=>{
  const {queue,calls,inspect}=patrolFixture(t)
  const task=queue.make('test',{gameIds:['1']})
  await tick()
  const [session]=queue.sessions
  const {job,send,resolve}=calls[0]
  send({stage:'analysis',activity:'working'})
  session.progressAt=session.activityAt=Date.now()-120*60000
  inspect(task)
  assert.equal(task.watchdog.status,'review')
  assert.match(task.watchdog.summary,/人工检查/)
  assert.ok(!fs.existsSync(job.stopFile))
  send({activity:'working'})
  inspect(task)
  assert.equal(task.watchdog.status,'ok')
  resolve(pass(job))
  await settled(queue)
  assert.equal(calls.length,1)
})

test('巡检等待旧会话安全退出，同款只自动恢复一次',async t=>{
  const {queue,calls,inspect}=patrolFixture(t)
  const task=queue.make('test',{gameIds:['1']})
  for(let i=0;i<2;i++) {
    await tick()
    assert.equal(calls.length,i+1)
    calls[i].send({stage:'analysis',activity:'stalled',message:'只读分析'})
    const [session]=queue.sessions
    session.progressAt=Date.now()-3600000
    inspect(task)
    await tick()
    assert.equal(calls.length,i+1)
    assert.equal(session.watchStop,i===0)
    assert.equal(fs.existsSync(calls[i].job.stopFile),i===0)
    calls[i].resolve({paused:true,resumeFrom:'analysis'})
  }
  await settled(queue)
  assert.equal(calls.length,2)
  assert.equal(task.done,0)
})

for(const [name,result] of [['页面暂停',{paused:true,resumeFrom:'analysis'}],['账变待核对',{uncertain:true,resumeFrom:'prepare'}]]) {
  test('巡检不能重放实测操作 · '+name,async t=>{
    const {queue,calls,inspect}=patrolFixture(t)
    const task=queue.make('test',{gameIds:['1'],pageTest:true})
    await tick()
    calls[0].send({stage:'page',activity:'stalled',message:'核对操作结果'})
    const [session]=queue.sessions
    session.progressAt=Date.now()-3600000
    inspect(task)
    assert.ok(!session.watchStop)
    assert.ok(!fs.existsSync(session.stopFile))
    calls[0].resolve(result)
    await settled(queue)
    assert.equal(calls.length,1)
    assert.equal(task.status,result.uncertain?'blocked':'paused')
  })
}

test('用户中断优先于巡检恢复，即使只读检查点可用',async t=>{
  const {queue,calls,inspect}=patrolFixture(t)
  const task=queue.make('test',{gameIds:['1']})
  await tick()
  calls[0].send({stage:'analysis',activity:'stalled',message:'核对证据'})
  const [session]=queue.sessions
  session.progressAt=Date.now()-3600000
  inspect(task)
  assert.equal(session.watchStop,true)
  queue.stop(task)
  calls[0].resolve({paused:true,resumeFrom:'analysis'})
  await settled(queue)
  assert.equal(calls.length,1)
  assert.equal(task.status,'paused')
})

test('巡检不强停修复或重复派修',async t=>{
  const {queue,calls,inspect}=patrolFixture(t)
  queue.make('test',{gameIds:['1'],autoFix:true})
  await tick()
  calls[0].resolve({...failure(calls[0].job),repairSnapshot:'模拟快照'})
  for(let i=0;i<100 && calls.length<2;i++) await tick()
  assert.equal(calls.length,2)
  assert.equal(calls[1].job.action,'repair')
  const [session]=queue.sessions
  calls[1].send({stage:'startup',activity:'stalled',message:'修复准备阶段'})
  session.progressAt=Date.now()-3600000
  inspect(session.t)
  assert.ok(!session.watchStop)
  calls[1].resolve({repairs:calls[1].job.bugs.map(b=>({bugId:b.id,status:'成功'}))})
  await settled(queue)
  assert.equal(calls.length,2)
})
