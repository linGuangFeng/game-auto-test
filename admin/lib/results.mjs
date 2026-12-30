import {clean,key} from './runtime.mjs'
import {mergeResources,distinctIssues} from './findings.mjs'

export const probeId=/^(?:LIVE|REPLAY|PAGE|PERF)-[\w.-]+$/
export const screenshotName=/^[\w-]+\.(?:png|jpg)$/
const outcomes=new Set(['PASS','FAIL','BLOCKED','NA','UNTESTED'])
export const verdict=(t,results=t.results)=>{
  const values=results.map(r=>r.status)
  if(values.includes('FAIL')) return 'FAIL'
  if(values.includes('BLOCKED') || (t.audit && t.audit.revision!==t.revision)) return 'BLOCKED'
  if(!values.includes('PASS')) return 'UNTESTED'
  return t.filter || values.includes('UNTESTED')?'PARTIAL':'PASS'
}

export const testSummary=(t,rows=t.results,bugs=t.bugs)=>{
  const counts=new Map()
  for(const r of rows) {
    const state=r.ruleId.startsWith('PERF-') && r.status==='PASS' && !r.metrics?.some(m=>m.limit!=null)?'SAMPLED':r.status
    counts.set(state,(counts.get(state)||0)+1)
  }
  const summary=['PASS','FAIL','BLOCKED','UNTESTED','NA','SAMPLED'].map((k,i)=>['通过','失败检查','阻塞','未测','不适用','已采样'][i]+' '+(counts.get(k)||0)).join(' · ')
  return summary+' · 独立问题 '+bugs.length
}

export function testRows(t,game,rules,result) {
  const gameId=game.id
  const rows=[]
  const supplied=Array.isArray(result.results)?result.results:[]
  const capture=(rule,r)=>{
    let status=outcomes.has(r?.status)?r.status:'BLOCKED'
    const evidence=Array.isArray(r?.evidence)?r.evidence.map(x=>clean(x,1500)).filter(Boolean):[]
    if(rule.scope?.page && !t.pageTest) {
      status='UNTESTED'
      r={actual:'本轮未勾选页面测试。'}
    }
    if(status==='PASS' && !evidence.length) status='BLOCKED'
    if(status==='NA' && (!r.actual || !evidence.length)) status='UNTESTED'
    const screenshots=Array.isArray(r?.screenshots)?r.screenshots.filter(f=>typeof f==='string' && screenshotName.test(f)):[]
    const metrics=Array.isArray(r?.metrics)?r.metrics.filter(m=>m?.name && Number.isFinite(m.value)).map(m=>({
      name:clean(m.name,120),value:m.value,unit:clean(m.unit,32),limit:Number.isFinite(m.limit)?m.limit:undefined
    })):[]
    rows.push({gameId,ruleId:rule.id,group:clean(r?.group||rule.group||'其他',80),screenshots,metrics,title:clean(rule.title||r?.title||rule.id,300),status,
      ...(rule.id==='LIVE-SESSION' && /^\d+$/.test(r?.playerId)?{playerId:r.playerId,newPlayer:r.newPlayer===true}:{}),
      expected:clean(r?.expected||rule.title),actual:clean(r?.actual||result.summary||'没有收到本项证据'),evidence})
  }
  for(const rule of rules) capture(rule,supplied.find(r=>r.ruleId===rule.id))
  for(const r of supplied) if(probeId.test(r.ruleId)) capture({id:r.ruleId},r)
  return rows
}

export function recordTest(t,game,rules,result) {
  const gameId=game.id
  const rows=mergeResources(testRows(t,game,rules,result))
  if(result.repairSnapshot) {
    t.repairSnapshots??={}
    t.repairSnapshots[gameId]=result.repairSnapshot
  }
  t.preview=t.preview.filter(row=>row.gameId!==gameId)
  t.results.push(...rows)
  t.gameVerdicts[gameId]=verdict(t,rows)
  const issues=Array.isArray(result.bugs)?[...result.bugs]:[]
  const linked=new Set(issues.map(b=>b.ruleId))
  for(const row of rows) {
    if(row.status!=='FAIL' || linked.has(row.ruleId)) continue
    const category=row.ruleId.startsWith('PERF-')?'性能异常':row.ruleId==='PAGE-RESOURCE'?'归因待核':'原因待核'
    issues.push({ruleId:row.ruleId,title:row.title,detail:row.actual,category,row})
  }
  const bugs=[]
  for(const b of issues) {
    const scope=['common','game'].includes(b.scope)?b.scope:'unknown'
    const row=b.row||rows.find(r=>r.ruleId===b.ruleId && r.status==='FAIL' && r.evidence.length)
    const confirmed=b.confirmed===true && !!b.detail && !!row && !probeId.test(b.ruleId)
    const demo=b.demo===true
    bugs.push({gameId,id:key(),ruleId:clean(b.ruleId,100),group:row?.group||'其他',
      category:clean(b.category||'原因待核',80),evidence:row?.evidence||[],title:clean(b.title,300),detail:clean(b.detail,5000),scope,confirmed,demo,
      status:scope==='common'?'公共逻辑，需评估':!confirmed||scope!=='game'?'待核实':demo && game.vendor==='CP'?'待勾选同步修复':'待修复',repairTaskId:'',note:''})
  }
  t.bugs.push(...distinctIssues(bugs))
}
