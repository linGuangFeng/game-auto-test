import fs from 'node:fs'
import path from 'node:path'
import {clean,ensure,key,now,read,save} from './runtime.mjs'

const size=20
const fields={findings:'发现',fixes:'修复',verification:'验证',pending:'待办',files:'变更文件'}
const labels={completed:'完成',failed:'失败',interrupted:'中断'}
const line=value=>clean(value).replace(/[\r\n]+/g,' ').trim()

// 整点只在开启计划时对齐一次。跨小时、运行耗时和服务重启都不改变原来的节拍。
function scheduledAt({startedAt,alignToHour,intervalMinutes},earliest) {
  const start=new Date(startedAt)
  const base=alignToHour?start.setMinutes(0,0,0):start.getTime()
  const step=intervalMinutes*60000
  return new Date(base+Math.ceil((earliest-base)/step)*step).toISOString()
}

function report(result) {
  const data={summary:line(result.summary)}
  for(const field of Object.keys(fields)) {
    data[field]=Array.isArray(result[field])?result[field].map(line).filter(Boolean):[]
  }
  return data
}

export class Inspection {
  constructor(root,execute,diagnose) {
    this.dir=path.join(root,'logs/project-inspection')
    this.file=path.join(this.dir,'plan.json')
    this.execute=execute
    this.diagnose=diagnose
    this.plan={status:'idle',limit:null,intervalMinutes:30,alignToHour:true,count:0,nextAt:'',startedAt:'',progress:'',health:null,version:0}
    this.entries=[]
    this.pages=0
    this.suspended=true
  }

  get busy() {return ['running','stopping'].includes(this.plan.status)}
  state() {
    const plan={...this.plan}
    // 最后一轮仍要检查执行器，但没有下一轮巡检。
    if(plan.status==='running' && plan.count!==plan.limit) plan.nextAt=scheduledAt(plan,Date.now()+1)
    return plan
  }
  page(n) {return path.join(this.dir,'history',n+'.json')}

  // 当前页和唤醒时间一起原子保存。满页后只归档一次，分页查询按需读取旧页。
  commit(changes,entries=this.entries,pages=this.pages) {
    const plan={...this.plan,...changes,version:this.plan.version+1}
    save(this.file,{plan,entries,pages})
    this.plan=plan
    this.entries=entries
    this.pages=pages
  }

  logs(offset=0) {
    ensure(Number.isSafeInteger(offset) && offset>=0,'巡检日志偏移量必须是非负整数')
    const entries=this.entries.slice(offset,offset+size)
    const skip=Math.max(0,offset-this.entries.length)
    let start=skip%size
    for(let i=this.pages-Math.floor(skip/size);i>0 && entries.length<size;i--) {
      entries.push(...read(this.page(i)).slice(start,start+size-entries.length))
      start=0
    }
    return {entries,total:this.pages*size+this.entries.length}
  }

  open() {
    const saved=read(this.file)
    if(saved) {
      this.plan={alignToHour:true,health:null,...saved.plan}
      this.entries=saved.entries
      this.pages=saved.pages
    }
    this.suspended=false
    if(this.busy) this.finish('interrupted',{summary:'管理服务在巡检结束前退出，请先核实本轮结果，未自动重跑'})
    else {
      const time=Date.now()
      if(this.plan.status==='waiting' && Date.parse(this.plan.nextAt)<time) {
        this.commit({nextAt:scheduledAt(this.plan,time)})
      }
      this.arm()
    }
    return this.state()
  }

  suspend() {
    this.suspended=true
    clearTimeout(this.timer)
  }

  start({limit,intervalMinutes,alignToHour=true}) {
    ensure(!this.suspended && !this.busy && this.plan.status!=='waiting','已有巡检计划或管理服务正在维护',409)
    ensure(limit===null || (Number.isSafeInteger(limit) && limit>0),'巡检次数须为正整数或不限')
    ensure(Number.isInteger(intervalMinutes) && intervalMinutes>=1 && intervalMinutes<=1440,'巡检间隔须为 1 至 1440 整分钟')
    ensure(typeof alignToHour==='boolean','按整点对齐须为开关值')
    const plan={limit,intervalMinutes,alignToHour,count:0,startedAt:now(),health:null}
    const nextAt=scheduledAt(plan,Date.parse(plan.startedAt))
    if(nextAt===plan.startedAt) this.begin(plan)
    else {
      this.commit({...plan,status:'waiting',nextAt,progress:'等待首次巡检'})
      this.arm()
    }
    return this.state()
  }

  stop() {
    ensure(this.busy || this.plan.status==='waiting','没有正在执行的巡检计划',409)
    this.commit({status:this.busy?'stopping':'stopped',nextAt:'',progress:this.busy?'本轮结束后停止':'已停止'})
    clearTimeout(this.timer)
    return this.state()
  }

  arm() {
    clearTimeout(this.timer)
    if(this.suspended || !['waiting','running'].includes(this.plan.status)) return
    const time=Date.now()
    const due=this.plan.status==='running'?scheduledAt(this.plan,time+1):this.plan.nextAt
    this.timer=setTimeout(()=>{
      if(this.suspended) return
      if(this.plan.status==='running') {
        this.check()
        this.arm()
        return
      }
      if(this.plan.status!=='waiting') return
      try {this.begin(this.plan)}
      catch(e) {this.interrupt(e)}
    },Math.max(1,Date.parse(due)-time))
    this.timer.unref()
  }

  check() {
    const job=this.job
    const {activity,at}=job
    let processState
    try {processState=job.probe?.()} catch {}
    const quiet=Date.now()-at
    const minutes=Math.floor(quiet/60000)
    let status='warning',summary
    if(processState==='closing') summary='执行器已进入收尾，等待确认退出和结果'
    else if(processState==='drained') summary='原进程已退出，已关闭滞留的输出流，正在核对结果'
    else if(processState!=='alive') summary='无法确认执行器状态，保留现场继续核查'
    else if(activity==='network') summary='执行器报告网络重连，等待连接恢复'
    else if(activity==='error') summary='执行器报告异常，正在跟踪后续处理'
    else if(activity==='working' && minutes<Math.min(120,this.plan.intervalMinutes)) {
      status='ok'
      summary='执行器存活且有新进展，本次不重复启动'
    } else summary='执行器存活，'+minutes+' 分钟没有新进展，继续核查'
    if(minutes>=120) {
      status='review'
      summary+='。至少两小时无新活动，请人工核对现场'
    }
    this.logCheck(status,summary)
    if(status==='ok' || processState==='closing' || processState==='drained' || !this.diagnose ||
      job.diagnosing || job.diagnosed===activity) return
    job.diagnosed=activity
    this.inspect(job,{stage:this.plan.progress,activity,minutes,processState:processState||'unknown'})
  }

  // 诊断只拿脱敏阶段与活动分类，不参与停止或重试决策。新进展和换轮都会使旧建议失效。
  async inspect(job,snapshot) {
    const stamp=job.events
    job.diagnosing=true
    let advice
    try {advice=line((await this.diagnose(snapshot)).advice)} catch {}
    job.diagnosing=false
    if(this.job!==job || this.suspended || this.plan.status!=='running' || job.events!==stamp) return
    const {status,summary}=this.plan.health
    this.logCheck(status,summary+'。'+(advice?'只读排查建议 · '+advice:'只读诊断暂不可用，保留现场继续检查'))
  }

  logCheck(status,summary) {
    const entry=this.entries[0]
    const health={status,summary,checkedAt:now()}
    const checks=[...entry.checks,new Date(health.checkedAt).toLocaleString('zh-CN',{hour12:false})+' · '+summary].slice(-20)
    try {
      this.record({...entry,checks},{health},'执行器检查',['- '+summary])
      return true
    } catch {
      // 旧进程可能仍在写入，记录失败不能释放运行中的互斥状态。
      this.plan.health={...health,status:'review',summary:'执行器检查记录保存失败，请核对日志目录。'+summary}
      this.plan.version++
      return false
    }
  }

  interrupt(error) {
    this.plan={...this.plan,status:'interrupted',nextAt:'',progress:'巡检记录保存失败，已停止调度。'+line(error.message),
      version:this.plan.version+1}
  }

  begin(plan) {
    const previous=this.entries[0]??null
    const round={id:key(),number:plan.count+1,startedAt:now()}
    const entry={...round,status:'running',finishedAt:'',checks:[],...report({})}
    let entries=this.entries,pages=this.pages
    if(entries.length===size) {
      save(this.page(++pages),entries)
      entries=[]
    }
    this.commit({...plan,status:'running',count:round.number,nextAt:'',progress:'正在巡检',health:null},[entry,...entries],pages)
    this.arm()
    this.run({...round,previous}).catch(error=>this.interrupt(error))
  }

  async run(round) {
    const job=this.job={at:Date.now(),activity:'startup',events:0}
    const progress=(message,activity='working')=>{
      if(this.plan.status!=='running' || this.job!==job) return
      if(activity==='working' || activity!==job.activity) {
        job.diagnosed=null
        job.events++
      }
      job.activity=activity
      job.at=Date.now()
      const next=line(message)
      if(this.plan.progress===next) return
      this.plan.progress=next
      this.plan.version++
    }
    let result
    try {
      result=await this.execute(round,progress,probe=>{job.probe=probe})
    } catch(error) {
      if(error?.retryable && !round.recovery && !this.suspended && this.plan.status==='running' &&
        this.logCheck('recovering','原执行器已失败退出，未调用工具，正在同轮自动重试一次')) {
        return this.run({...round,recovery:true})
      }
      if(error?.uncertain) this.logCheck('review','工具可能已执行或事件不完整，未重放。请保留现场并核对实际改动')
      else if(round.recovery) this.logCheck('review','恢复未成功，停止本轮重试，请检查执行器与现场')
      return this.finish('failed',{summary:error?.message||'巡检执行失败'})
    }
    if(round.recovery) this.logCheck('recovered','新执行器已返回完整结果，本轮恢复成功')
    this.finish('completed',result)
  }

  finish(status,result) {
    this.job=null
    clearTimeout(this.timer)
    const entry={...this.entries[0],...report(result),status,finishedAt:now()}
    const {count,limit}=this.plan
    const stopped=this.plan.status==='stopping'
    const next=stopped?'stopped':status==='interrupted'?'interrupted':count===limit?'completed':'waiting'
    const nextAt=next==='waiting'?scheduledAt(this.plan,Date.parse(entry.finishedAt)+1):''
    const lines=[entry.summary]
    for(const [field,label] of Object.entries(fields)) {
      for(const item of entry[field]) lines.push('- '+label+' · '+item)
    }
    this.record(entry,{status:next,nextAt,progress:stopped?'已停止':entry.summary},labels[status],lines)
    this.arm()
  }

  note(id,message,failed=false) {
    const entry=this.entries[0]
    const field=failed?'pending':'verification'
    const text=line(message)
    if(!entry || entry.id!==id || this.busy || !text || entry[field].includes(text)) return false
    this.record({...entry,[field]:[...entry[field],text]}, {},'维护结果',['- '+fields[field]+' · '+text])
    return true
  }

  record(entry,changes,label,lines) {
    const entries=[entry,...this.entries.slice(1)]
    this.commit(changes,entries)
    const date=new Date()
    const month=date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')
    const heading='## '+date.toISOString()+' 管理页巡检第 '+entry.number+' 轮 · '+label+' · '+entry.id
    try {
      fs.appendFileSync(path.join(this.dir,month+'.md'),['',heading,'',...lines,''].join('\n'),{mode:0o600})
    } catch(e) {
      entry.pending.push('月度巡检记录追加失败，请检查日志目录。'+line(e.message))
      this.commit({})
    }
  }
}
