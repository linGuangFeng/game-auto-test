import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Tasks} from '../lib/tasks.mjs'
import {localTesting,playerSlots,testContext} from '../lib/runtime.mjs'

const tick=()=>new Promise(resolve=>setImmediate(resolve))
const ids=['7300041','7300042']

function fixture(t,env={},concurrency=2) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'game-admin-local-'))
  const previous=process.env
  t.after(()=>{
    process.env=previous
    fs.rmSync(root,{recursive:true,force:true})
  })
  process.env={...Object.fromEntries(Object.entries(previous).filter(([name])=>!/^GAME_TEST_/i.test(name))),...env}
  const settings={profile:'windows',concurrency,sourceRoot:root,projectRoot:root,demos:{CQ9:root,CP:root,BG:root},
    model:'gpt-6.3-astra',effort:'ultra',updateSource:false}
  const catalog={warnings:[],games:ids.map((id,i)=>({id,vendor:'CQ9',name:'测试游戏',originId:String(23+i)})),
    rules:[{id:'CQ-01',vendor:'CQ9',title:'测试规则'}],source:{revision:'r1',ready:true},
    refresh:async()=>{},paths:()=>({...settings,conflicts:[]})}
  const calls=[]
  const queue=new Tasks(root,catalog,()=>settings,async(_,job,log)=>{
    const config=testContext.getStore()
    const call={job,config}
    calls.push(call)
    const playerId=await new Promise(resolve=>{call.finish=resolve})
    call.after=testContext.getStore()
    const message=[config.GAME_TEST_OPERATOR_TOKEN,config.GAME_TEST_PLAYER,'token=fixture-ticket'].join(' ')
    const row={ruleId:'LIVE-SESSION',status:'PASS',playerId,newPlayer:true,actual:message,evidence:[message]}
    log({message,rows:[row]})
    return {results:[row,{ruleId:'CQ-01',status:'PASS',playerId,actual:'符合',evidence:['已核对']}]}
  })
  const start=(gameIds=ids,environment='local')=>queue.make('test',{gameIds,environment,pageTest:true})
  return {queue,calls,settings,start}
}

test('本地 CQ9 只配商户时按游戏准备独立玩家，报告只保留登录返回的数字玩家 ID',async t=>{
  const {queue,calls,start}=fixture(t,{GAME_TEST_LOCAL_OPERATOR_TOKEN:'fixture-local-shop'})
  assert.deepEqual(playerSlots(),[])
  const task=start()
  await tick()
  assert.equal(calls.length,2)
  const accounts=calls.map(c=>c.config.GAME_TEST_PLAYER)
  assert.equal(new Set(accounts).size,2)
  for(const {config,job} of calls) {
    assert.equal(config.GAME_TEST_OPERATOR_TOKEN,'fixture-local-shop')
    assert.equal(config.GAME_TEST_CURRENCY,'')
    assert.equal(config.GAME_TEST_AUTO_PLAYER,'1')
    assert.ok(config.GAME_TEST_PLAYER && config.GAME_TEST_PLAYER.length<=32)
    assert.equal(job.playerSlot,1)
    assert.equal(job.offlineOnly,false)
  }
  calls[0].finish('987654321012345678')
  calls[1].finish('fixture-invalid-id')
  await tick()
  assert.equal(task.verdict,'PASS')
  const detail=queue.detail(task)
  const players=detail.results.filter(r=>r.playerId!==undefined)
  assert.deepEqual(players.map(r=>[r.gameId,r.ruleId,r.playerId,r.newPlayer]),
    [[ids[0],'LIVE-SESSION','987654321012345678',true]])
  const disk=fs.readFileSync(queue.filename(task.id),'utf8')
  assert.deepEqual(JSON.parse(disk).results,JSON.parse(JSON.stringify(detail.results)))
  const all=disk+JSON.stringify([detail,queue.list(),calls.map(c=>c.job)])
  for(const secret of [...accounts,'fixture-local-shop','fixture-ticket','fixture-invalid-id']) {
    assert.ok(!all.includes(secret))
  }
})

test('本地切换商户和币种只影响新批次，原批次在测和待调度游戏及内测凭据相互隔离',async t=>{
  const {queue,calls,start,settings}=fixture(t,{GAME_TEST_OPERATOR_TOKEN:'fixture-inner-shop',
    GAME_TEST_PLAYER:'fixture-inner-player',GAME_TEST_CURRENCY:'USD'},1)
  queue.localConfig=localTesting({operator:'fixture-first-shop',currency:'brl'},queue.localConfig)
  const first=start()
  await tick()
  assert.equal(calls.length,1)
  queue.localConfig=localTesting({operator:'fixture-next-shop',currency:'idr'},queue.localConfig)
  settings.concurrency=4
  const next=start([ids[0]])
  const inner=start([ids[1]],'innertest')
  await tick()
  // 同源批次可交替获得执行位置，按归属批次核对配置。
  const assigned=[first,next,inner].flatMap(task=>calls.filter(c=>path.dirname(c.job.workDir)===path.join(queue.root,'work',task.id)))
  assert.equal(assigned.length,calls.length)
  assert.deepEqual(assigned.map(({config})=>[config.GAME_TEST_OPERATOR_TOKEN,config.GAME_TEST_CURRENCY]),[
    ['fixture-first-shop','BRL'],['fixture-first-shop','BRL'],['fixture-next-shop','IDR'],['fixture-inner-shop','USD']
  ])
  assert.notEqual(assigned[0].config.GAME_TEST_PLAYER,assigned[2].config.GAME_TEST_PLAYER)
  assert.equal(assigned[3].config.GAME_TEST_PLAYER,'fixture-inner-player')
  assert.equal(assigned[3].config.GAME_TEST_AUTO_PLAYER,undefined)
  calls.forEach((call,i)=>call.finish(String(100+i)))
  await tick()
  for(const call of calls) assert.equal(call.after,call.config)
  for(const task of [first,next,inner]) {
    assert.equal(task.status,'finished')
    assert.ok(!fs.readFileSync(queue.filename(task.id),'utf8').includes('fixture-'))
  }
})

const confirmed={ruleId:'LIVE-RECONCILE',status:'PASS',evidence:['核对'],actual:'原局已核账'}
for(const [name,result,verified] of [
  ['原局已核账',{results:[confirmed]},true],
  ['原局仍待核对',{results:[{...confirmed,status:'BLOCKED',actual:'未找到原局'}]},false],
  ['只有登录成功',{results:[{...confirmed,ruleId:'LIVE-SESSION',actual:'登录成功'}]},false],
  ['核对返回操作未确认',{results:[confirmed],uncertain:true},false]
]) {
  test('本地 CQ9 只对原任务和原玩家核账，不重放下注 · '+name,async t=>{
    const {queue,start}=fixture(t,{GAME_TEST_LOCAL_OPERATOR_TOKEN:'fixture-local-shop'})
    const id=ids[1], runs=[]
    queue.execute=async(_,job)=>{
      const config=testContext.getStore()
      runs.push({job,player:config.GAME_TEST_PLAYER,merchant:config.GAME_TEST_OPERATOR_TOKEN})
      if(job.reconcile===true) return result
      return {uncertain:true,results:[
        {ruleId:'LIVE-SESSION',status:'PASS',playerId:'123456',evidence:['登录'],actual:'登录成功'},
        {ruleId:'PAGE-HALT',status:'BLOCKED',evidence:['原局截图'],actual:'操作后断线'}
      ]}
    }
    const task=start([id])
    await tick()
    assert.equal(task.status,'blocked')
    assert.deepEqual(task.unresolvedGameIds,[id])
    assert.equal(task.done,0)
    assert.equal(runs.length,1)
    const binding=task.players[id].binding
    await queue.reconcile(task)
    await tick()
    assert.deepEqual(runs.map(r=>r.job.reconcile===true),[false,true])
    assert.equal(runs[1].job.workDir,runs[0].job.workDir)
    assert.equal(runs[1].job.game.id,id)
    assert.equal(runs[1].player,runs[0].player)
    assert.equal(runs[1].merchant,runs[0].merchant)
    assert.equal(task.players[id].binding,binding)
    assert.deepEqual(queue.list().map(t=>t.id),[task.id])
    assert.deepEqual(task.unresolvedGameIds,verified?[]:[id])
    assert.equal(task.done,verified?1:0)
    if(verified) {
      assert.ok(task.results.some(r=>r.ruleId==='LIVE-RECONCILE' && r.status==='PASS'))
      await assert.rejects(async()=>queue.reconcile(task))
    } else {
      assert.equal(task.status,'blocked')
      assert.ok(task.results.some(r=>r.ruleId==='PAGE-HALT' && r.evidence.includes('原局截图')))
      assert.throws(()=>queue.resume(task))
      assert.throws(()=>queue.retry(task,{}))
    }
    assert.equal(runs.length,2)
  })
}

test('未锁定的任务、其他环境、非页面测试和缺少原玩家绑定的任务不能发起核账',async t=>{
  const {queue,start}=fixture(t,{GAME_TEST_LOCAL_OPERATOR_TOKEN:'fixture-local-shop'})
  const id=ids[0]
  let calls=0
  queue.execute=async()=>{calls++;return {uncertain:true,results:[]}}
  const task=start([id])
  await tick()
  assert.equal(task.status,'blocked')
  for(const change of [{status:'paused'},{type:'repair'},{environment:'innertest'},{pageTest:false},
    {runningGameIds:[id]},{unresolvedGameIds:[]},{players:{}}]) {
    const original={...task}
    Object.assign(task,change)
    await assert.rejects(async()=>queue.reconcile(task))
    Object.assign(task,original)
  }
  assert.equal(calls,1)
})
