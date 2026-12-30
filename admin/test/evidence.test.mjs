import test from 'node:test'
import assert from 'node:assert/strict'
import {importAudit,auditRows} from '../lib/audit.mjs'
import {distinctIssues,mergeResources} from '../lib/findings.mjs'
import {recordTest} from '../lib/results.mjs'

const game={id:'123',vendor:'BG'}
const sample={
  'LIVE-WALLET':{before:900,bet:200,award:60,tax:10,after:750,debits:1,settlements:1},
  'LIVE-LOG':{target:6,actual:4,logged:4,bound:true},
  'LIVE-MQ':{bytes:900,gameResultBytes:300,allSiBytes:100,voteLogsBytes:20,consumed:true,restored:true},
  'LIVE-COUNTRY':{countries:['BR','CL','BR'],currencies:['BRL','CLP','BRL'],verified:true},
  'LIVE-POOL':{expected:50,scanned:50,errors:0,duplicates:0,hit:true}
}
const evidence=(checks=sample)=>({revision:'r123',observedAt:'2026-01-01T12:00:00Z',environment:'local',games:[{gameId:game.id,checks}]})
const read=input=>importAudit(input,'local',[game.id])
const entry={game,probeIds:Object.keys(sample)}
const task={environment:'local',revision:'r123'}

test('部署证据采集时间须带时区，不按运行机所在地推断',()=>{
  const at=observedAt=>read({...evidence(),observedAt})
  assert.throws(()=>at('2026-01-01T12:00:00'),/采集时间/)
  assert.equal(at('2026-01-01T20:00:00+08:00').observedAt,at('2026-01-01T12:00:00Z').observedAt)
})

test('外部证据按环境、游戏和版本隔离，只有已核实的结构化样本能进入报告',()=>{
  const input=evidence()
  input.secret='private_fixture'
  const audit=read(input)
  assert.ok(!JSON.stringify(audit).includes('private_fixture'))
  const rows=auditRows({...task,audit},entry)
  assert.equal(rows.length,5)
  assert.ok(rows.every(r=>r.status==='PASS' && r.evidence[0].includes('r123')))
  assert.ok(auditRows(task,entry).every(r=>r.status==='UNTESTED' && r.actual.includes('未核实')))
  assert.ok(auditRows({...task,audit,revision:'r124'},entry).every(r=>r.status==='BLOCKED'))
  assert.throws(()=>read({...input,environment:'innertest'}))
  assert.throws(()=>read({...input,games:[{gameId:'321',checks:sample}]}))
  assert.throws(()=>read(evidence({'LIVE-WALLET':{status:'PASS'}})))
  const changed=structuredClone(sample)
  changed['LIVE-WALLET'].settlements=2
  changed['LIVE-LOG'].logged=6
  changed['LIVE-MQ'].consumed=false
  changed['LIVE-COUNTRY'].countries[1]='BR'
  changed['LIVE-POOL'].scanned=49
  assert.ok(auditRows({...task,audit:read(evidence(changed))},entry).every(r=>r.status==='BLOCKED'))
})

test('同一资源指纹多次失败归为一个问题，保留规则、网络记录和截图，不跨游戏或不同路径合并',()=>{
  const t={preview:[],results:[],bugs:[],gameVerdicts:{}}
  const rule={id:'BG-22',title:'页面'}
  const asset=(i,hash='aabbccddee00')=>({ruleId:'PAGE-RESOURCE',status:'FAIL',title:'资源异常',actual:'应答 '+i,
    evidence:['local · 2026-04-11','page-network-'+i+'.json','加载 · Image HTTP 404 font.png #'+hash],screenshots:['pic-'+i+'.png']})
  const rows=[{ruleId:rule.id,status:'FAIL',actual:'页面缺图',evidence:['PAGE-RESOURCE · FAIL · 图片异常']},asset(1),asset(2),asset(3)]
  const bugs=[{ruleId:rule.id,title:'font.png HTTP 404',detail:'缺图'}]
  recordTest(t,game,[rule],{results:rows,bugs})
  assert.equal(t.bugs.length,1)
  assert.equal(t.results.length,2)
  assert.equal(t.results[1].occurrences,3)
  assert.equal(t.results[1].screenshots.length,3)
  assert.ok(t.bugs[0].evidence.includes('page-network-2.json'))
  const different=[asset(1),asset(2,'001122334455'),{...asset(1),gameId:'different'}]
  assert.equal(mergeResources(different).length,3)
  assert.equal(distinctIssues([...bugs.map(b=>({...b,evidence:rows[0].evidence})),...different]).length,4)
})
