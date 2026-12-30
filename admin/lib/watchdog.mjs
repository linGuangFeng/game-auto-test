import fs from 'node:fs'
import os from 'node:os'
import {now, runner} from './runtime.mjs'

const minute=60000
const reviewAfter=120*minute
const stages={startup:'启动',offline:'离线检查',live:'接口实测',page:'页面实测',analysis:'只读分析',
  repair:'修复评估',review:'复核差异',write:'写入核对',recorded:'记录修复结果'}
const checkpoints={startup:'prepare',offline:'prepare',analysis:'analysis'}
const activities={network:'网络重试中',working:'执行器仍在工作',stalled:'执行器已报告卡死',unknown:'暂无新进展'}
const iso=ms=>new Date(ms).toISOString()

// 定时器属于管理服务。批次只留最近一次状态，进度证据和停止信号按执行器隔离。
export class Watchdog {
  constructor(owner,diagnose=runner) {
    this.owner=owner
    this.diagnose=diagnose
    this.inspecting=new Set()
  }

  get interval() {return (this.owner.settings().watchdogMinutes??30)*minute}

  begin(t) {
    t.lastProgressAt=now()
    t.watchdog={checkedAt:'',nextAt:iso(Date.now()+this.interval),status:'ok',summary:'等待首次巡检'}
    this.arm()
  }

  reschedule() {
    for(const t of this.owner.items.values()) if(t.status==='running') {
      t.watchdog.nextAt=iso(Date.now()+this.interval)
      this.owner.touch(t)
    }
    this.arm()
  }

  arm() {
    clearTimeout(this.timer)
    if(this.owner.closing) return
    let next=Infinity
    for(const t of this.owner.items.values()) if(t.status==='running' && t.watchdog?.nextAt) {
      next=Math.min(next,Date.parse(t.watchdog.nextAt))
    }
    if(Number.isFinite(next)) {
      this.timer=setTimeout(()=>this.tick(),Math.max(1,next-Date.now()))
      this.timer.unref()
    }
  }

  progress(job,event) {
    let changed=false
    if(event.stage && event.stage!==job.stage) {
      job.stage=event.stage
      changed=true
    }
    if(job.stage==='page' && event.pageProgress && !job.seen.has(event.pageProgress)) {
      job.seen.add(event.pageProgress)
      changed=true
    }
    for(const row of event.rows||[]) {
      const key=JSON.stringify([row.ruleId,row.title,row.status])
      if(job.seen.has(key)) continue
      job.seen.add(key)
      changed=true
    }
    if(changed) {
      job.progressAt=Date.now()
      job.t.lastProgressAt=iso(job.progressAt)
      job.activity=undefined
      job.inspected=undefined
    }
    // 活动信号不冒充已完成的业务步骤，也不从日志或诊断文本推断卡死。
    if(['network','working','stalled'].includes(event.activity)) {
      if(job.activity!==event.activity) job.inspected=undefined
      job.activity=event.activity
      job.activityAt=Date.now()
    }
  }

  tick() {
    const time=Date.now()
    if(this.owner.closing) return
    for(const t of this.owner.items.values()) {
      if(t.status!=='running' || !t.watchdog?.nextAt || Date.parse(t.watchdog.nextAt)>time) continue
      const w=t.watchdog
      w.checkedAt=iso(time)
      w.nextAt=iso(time+this.interval)
      const jobs=[...this.owner.sessions].filter(j=>j.t===t)
      const stale=jobs.filter(j=>j.activity==='stalled' || j.activity==='network' || j.watchStop ||
        time-j.progressAt>=this.interval)
      const preparing=!t.plan && !jobs.length
      if(!stale.length) {
        w.status=preparing && time-Date.parse(t.lastProgressAt)>=this.interval?'warning':'ok'
        w.summary=jobs.length?'执行中 '+jobs.length+' 款，均有进展 · 已完成 '+t.done+'/'+t.total+' 款'
          :preparing?'源码准备中 · '+this.owner.catalog.source.message+'，等待当前操作返回，不重复同步':'等待空闲执行位置或测试玩家'
        this.owner.log(t,'巡检 · '+w.summary,false)
        continue
      }

      const notes=[], subjects=[]
      w.status='ok'
      for(const job of stale) {
        const activity=job.activity==='working' && time-job.activityAt>=this.interval?'unknown':job.activity||'unknown'
        const stage=stages[job.stage]||'未知阶段'
        let note=job.id+' '+stage+' · '+activities[activity]
        if(activity==='unknown') note+='（'+Math.floor((time-job.progressAt)/minute)+' 分钟）'
        if(activity!=='working' && w.status==='ok') w.status='warning'
        // 巡检周期只决定观察频率。安全阶段明确卡死才请求退出，退出后仍须核对检查点。
        if(activity==='stalled' && t.type==='test' && Object.hasOwn(checkpoints,job.stage) &&
            !job.watchStop && !t.recoveries?.[job.id]) {
          try {
            fs.writeFileSync(job.stopFile,'watchdog',{flag:'wx'})
            job.watchStop=true
          } catch {
            note+='，无法发送暂停信号'
          }
        }
        if(job.watchStop) {
          if(w.status!=='review') w.status='recovering'
          note+='，等待原进程安全退出并核对检查点'
        }
        if(time-Math.max(job.progressAt,job.activityAt||0)>=reviewAfter) {
          // 静默可以升级告警，但不能据此认定卡死或重放操作。
          w.status='review'
          note+='，至少两小时无进展和活动信号，请人工检查执行器与现场'
        } else if(!job.watchStop && activity!=='working') note+='，继续观察，未中断'
        notes.push(note)
        if(activity!=='working' && job.inspected?.activity!==activity) subjects.push({job,stage,activity})
      }
      w.summary=notes.join('、')
      this.owner.log(t,'巡检 · '+w.summary,false)
      if(subjects.length && !this.inspecting.has(t)) this.inspect(t,subjects)
    }
    this.arm()
  }

  // 诊断只接收阶段和活动分类。临时 CLI 不参与调度决策。
  async inspect(t,subjects) {
    this.inspecting.add(t)
    const watch=t.watchdog
    const stamp=watch.checkedAt
    const stalled=subjects.map(({job,stage,activity})=>{
      job.inspected={stage,activity}
      return job.inspected
    })
    let advice
    try {
      const result=await this.diagnose(this.owner.root,{action:'inspect',workDir:os.tmpdir(),
        model:t.model,effort:t.effort,stalled},()=>{})
      advice=result.advice
    } catch {
      advice='临时诊断不可用，继续按执行器检查点处理'
    } finally {
      this.inspecting.delete(t)
    }
    if(!this.owner.closing && t.watchdog===watch && advice) {
      const current=t.status==='running' && subjects.every(({job},i)=>
        this.owner.sessions.has(job) && job.inspected===stalled[i])
      this.owner.log(t,(current?'巡检建议':'历史巡检建议（'+stamp+'）')+' · '+advice,t.status!=='running')
    }
  }

  recover(job,result) {
    const {t,id}=job
    if(t.type!=='test' || t.status!=='running' || this.owner.closing || result.uncertain) return false
    const retry=t.recoveries?.[id]
    const w=t.watchdog
    if(Object.hasOwn(checkpoints,job.stage) && result.resumeFrom===checkpoints[job.stage] &&
        (job.watchStop || !result.paused) && !retry) {
      t.recoveries??={}
      t.recoveries[id]=result.resumeFrom
      w.checkedAt=now()
      w.status='recovering'
      w.summary=id+' 原执行器已退出，换新会话恢复'+(result.resumeFrom==='analysis'?'只读分析，复用已保存的实测证据':'实测前的准备步骤')
      this.owner.log(t,'巡检 · '+w.summary,false)
      return true
    }
    if(job.watchStop || retry) {
      const failed=result.paused || result.resumeFrom || !result.results
      w.status=failed?'blocked':'ok'
      w.summary=id+(failed?' 未能安全自动恢复，已保留进度，不再自动重试':' 执行器已返回，测试结论见报告')
      this.owner.log(t,'巡检 · '+w.summary,false)
    }
    return false
  }
}
