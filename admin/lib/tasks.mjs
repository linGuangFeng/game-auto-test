import fs from 'node:fs'
import path from 'node:path'
import {Watchdog} from './watchdog.mjs'
import {canReconcile,pauseQueued,restoreInterrupted,pendingPlayerSlots} from './recovery.mjs'
import {testScope} from '../../runner/catalog/checks.mjs'
import {mergeResources,distinctIssues} from './findings.mjs'
import {probeId,screenshotName,verdict,testSummary,testRows,recordTest} from './results.mjs'
import {importAudit,auditRows} from './audit.mjs'
import {ensure, clean, key, now, read, save, parseSettings, accountAt, localPlayer, localTesting, playerBinding, playerSlots, testContext, runner} from './runtime.mjs'

const busy=new Set(['queued','running','stopping'])
const pageLimits=({automatic,maxRounds,maxSpend,maxHistory}={})=>{
  const noLimits=maxRounds===undefined && maxSpend===undefined && maxHistory===undefined
  ensure(automatic===undefined || automatic===noLimits,'测试模式与手动上限不一致')
  if(noLimits) return {automatic:true}
  for(const [value,title] of [[maxRounds,'付费局数'],[maxSpend,'累计实扣（千分单位）'],[maxHistory,'历史详情数']]) {
    ensure(Number.isSafeInteger(value) && value>=1,title+'必须为安全范围内的正整数')
  }
  return {maxRounds,maxSpend,maxHistory}
}
const canFix=(b,manual=false)=>b.confirmed && b.scope==='game' && (!b.repairTaskId || (manual && b.retryable))
const message=e=>clean(e.message||e,600)

function planGame(game,available,ids,pageTest) {
  const rules=ids?.length?available.filter(r=>ids.includes(r.id)):available
  ensure(ids?.length?ids.every(x=>probeId.test(x) || rules.some(r=>r.id===x)):rules.length,'缺少适用规则 '+game.id)
  return {game,rules,...testScope(rules,ids,pageTest)}
}

const historyOnly=entry=>entry.page && !entry.pageActions.length &&
  entry.probeIds.some(x=>x==='PAGE-DETAIL' || x==='PAGE-HISTORY')

// 已入组但尚未分派的续测也是 running。只给仍绑定原配置玩家的未完成款让位。
function resumeSlots(tasks) {
  const reserved={local:new Set(),innertest:new Set()}
  for(const t of tasks) {
    if(t.type!=='test' || !['paused','queued','running'].includes(t.status)) continue
    for(const [id,{slot,binding}] of Object.entries(t.players)) {
      if(t.gameVerdicts[id] || t.runningGameIds.includes(id)) continue
      if(binding===playerBinding(t.id,slot,process.env)) reserved[t.environment].add(slot)
    }
  }
  return reserved
}

export function summary(t) {
  const {logs,results,settings,plan,selected,preview,players,duplicates,repairSnapshots,targets,recoveries,audit,...out}=t
  const deployment=audit && {revision:audit.revision,observedAt:audit.observedAt}
  return {...out,deployment,canReconcile:canReconcile(t),bugs:distinctIssues(t.bugs).map(({evidence,...b})=>b)}
}

export class Tasks {
  constructor(root,catalog,settings,execute=runner,performance=()=>({})) {
    this.root=root
    this.catalog=catalog
    this.settings=settings
    this.execute=execute
    this.performance=performance
    this.version=0
    this.monitor=new Watchdog(this)
    this.items=new Map()
    this.reports=path.join(root,'reports')
    this.active=null
    this.sessions=new Set()
    this.localConfig=process.env.GAME_TEST_LOCAL_OPERATOR_TOKEN
      ?localTesting({operator:process.env.GAME_TEST_LOCAL_OPERATOR_TOKEN}):process.env
    this.batchConfig=new WeakMap()
    fs.mkdirSync(this.reports,{recursive:true})
    for (const folder of fs.readdirSync(this.reports)) {
      if (!/^[a-f0-9-]{18}$/.test(folder)) continue
      const task=read(this.filename(folder))
      if(!task) continue
      task.players??={}
      task.preview??=[]
      task.runningGameIds??=[]
      task.unresolvedGameIds??=[]
      this.items.set(task.id,task)
      if(busy.has(task.status)) {
        restoreInterrupted(task)
        this.log(task,task.summary)
      } else if(task.status==='paused' && task.reconciling?.length) {
        pauseQueued(task,'已中断，等待继续')
        this.log(task,task.summary)
      }
    }
    // 恢复确认修复与原报告间的关联，避免重启后重复派单。
    for(const t of this.items.values()) if(t.type==='repair') this.linkRepair(t)
  }

  filename(id) {return path.join(this.reports,id,'report.json')}
  get(id) {
    const task=this.items.get(id)
    ensure(task,'找不到任务',404)
    return task
  }
  list() {return Array.from(this.items.values(),t=>this.describe(t)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))}
  describe(t) {
    const out=summary(t)
    if(this.maintenance?.has(t)) out.maintenance=true
    return out
  }
  detail(t) {
    let results=t.results
    if(t.preview?.length) {
      // 核账会再次上报原局证据。页面同一规则可有多步，按证据区分，核账失败仍保留原报告。
      if(t.reconciling?.length) {
        const item=row=>JSON.stringify([row.gameId,row.ruleId,row.ruleId.startsWith('PAGE-')?row.evidence:null])
        const shown=new Set(t.preview.map(item))
        results=results.filter(row=>!shown.has(item(row)))
      }
      results=[...results,...t.preview]
    }
    const detail={...this.describe(t),bugs:distinctIssues(t.bugs),logs:t.logs,results:mergeResources(results)}
    if(t.type==='test' && t.done===t.total && !t.inFlight && !busy.has(t.status)) {
      detail.summary=testSummary(t,detail.results,detail.bugs)
    }
    return detail
  }
  async screenshot(id,gameId,name) {
    const t=this.get(id)
    const linked=screenshotName.test(name) && this.detail(t).results.some(r=>r.gameId===gameId && r.screenshots?.includes(name))
    ensure(linked,'截图不存在',404)
    const file=path.join(this.root,'work',id,gameId,'screenshots',name)
    const [root,actual,stat]=await Promise.all([
      fs.promises.realpath(this.root),fs.promises.realpath(file),fs.promises.lstat(file)
    ]).catch(()=>[])
    ensure(stat?.isFile() && stat.nlink===1 && actual===path.join(root,'work',id,gameId,'screenshots',name),'截图不存在',404)
    return fs.promises.readFile(file)
  }
  touch(t) {
    this.version++
    t.updatedAt=new Date(Math.max(Date.now(),(Date.parse(t.updatedAt)||0)+1)).toISOString()
    if(t.status!=='running' && t.watchdog?.nextAt) {
      t.watchdog.nextAt=''
      this.monitor.arm()
    }
  }
  save(t) {
    this.touch(t)
    save(this.filename(t.id),t)
  }
  log(t,text,persist=true) {
    const entry={time:now(),message:clean(text,1200)}
    t.logs.push(entry)
    if(t.logs.length>800) t.logs.shift()
    if(persist) this.save(t)
    else this.touch(t)
  }
  make(type,options,parentId='',selected=[]) {
    const gameIds=Array.from(new Set((options.gameIds || []).map(String)))
    ensure(gameIds.length && gameIds.every(id=>this.catalog.games.some(g=>g.id===id)),'请选择当前目录中的游戏')
    const environment=options.environment||'innertest'
    ensure(['innertest','local'].includes(environment),'只允许内测或本地环境')
    const config=type==='repair'?this.get(parentId).settings:this.settings()
    const settings=parseSettings({...config,model:options.model??config.model,effort:options.effort??config.effort})
    const pageTest=type==='test' && options.pageTest===true
    if(pageTest) ensure(options.playLimits===undefined || (options.playLimits && typeof options.playLimits==='object' && !Array.isArray(options.playLimits)),'测试上限格式无效')
    const t={id:key(),parentId,type,createdAt:now(),environment,gameIds,
      audit:importAudit(options.audit,environment,gameIds),
      pageTest,playLimits:pageTest?pageLimits(options.playLimits):undefined,autoFix:type==='test' && (options.autoFix??settings.autoFix)===true,
      model:settings.model,effort:settings.effort,settings,selected,performance:this.performance(),manual:options.manual===true,
      status:'queued',summary:'等待执行',done:0,total:gameIds.length,revision:'',
      verdict:'UNTESTED',gameVerdicts:{},logs:[],results:[],bugs:[],repairs:[],
      filter:options.filter??null,plan:null,inFlight:'',players:{},runningGameIds:[],unresolvedGameIds:[],preview:[]}
    if(type==='test' && environment==='local') this.batchConfig.set(t,this.localConfig)
    this.log(t,type==='repair'?'已建立修复批次':'已建立测试批次，等待源码检查')
    this.items.set(t.id,t)
    // 最后一款测试在维护收尾时仍可能派生自动修复，留到重启后执行。
    if(this.maintenance) this.pauseForRestart(t)
    setImmediate(()=>this.drain())
    return t
  }

  stop(t) {
    // 维护中点“保持暂停”只撤销续跑资格，不打断正在结算的原局。
    if(this.maintenance?.delete(t)) {
      t.summary=t.status==='stopping'?'等待当前操作安全收尾，维护后保持暂停':'已手动中断，维护后保持暂停'
      this.log(t,t.summary)
      return t
    }
    ensure(busy.has(t.status),'当前任务不可中断',409)
    if(t.status==='queued') pauseQueued(t,'已中断，等待继续')
    else {
      t.status='stopping'
      t.summary='已请求中断，等待当前操作到达可暂停步骤'
      for(const job of this.sessions) if(job.t===t) fs.writeFileSync(job.stopFile,'stop')
    }
    this.log(t,t.summary)
    return t
  }

  resume(t) {
    ensure(t.status==='paused' && !t.inFlight,'当前任务无法继续',409)
    if(t.type==='test' && t.environment==='local' && !this.batchConfig.has(t)) this.batchConfig.set(t,this.localConfig)
    t.status='queued'
    t.summary='等待从已确认进度继续'
    this.log(t,t.summary)
    setImmediate(()=>this.drain())
    return t
  }

  reconcile(t) {
    ensure(canReconcile(t),'仅可在原环境核对待确认的原局及原玩家',409)
    t.reconciling=[...t.unresolvedGameIds]
    if(t.environment==='local' && !this.batchConfig.has(t)) this.batchConfig.set(t,this.localConfig)
    t.status='queued'
    t.summary='等待核对原局注单与钱包，仅补查历史'
    this.log(t,t.summary)
    setImmediate(()=>this.drain())
    return t
  }

  retry(t,{scope='all',gameIds,ruleIds,environment=t.environment,pageTest=t.pageTest,playLimits=t.playLimits,audit}) {
    ensure(t.type==='test','请在原始测试报告中发起复测')
    ensure(['all','failed','gaps'].includes(scope),'重测范围无效')
    ensure(!busy.has(t.status) && !t.inFlight,'该任务仍在执行或状态待核对，不能立即重测',409)
    let ids=t.gameIds.filter(id=>!gameIds?.length||gameIds.includes(id))
    const filter={}
    if(ruleIds!==undefined) ensure(Array.isArray(ruleIds) && ruleIds.length,'请选择重测项')
    if(scope!=='all' || ruleIds) {
      for(const id of ids) {
        const rows=t.results.filter(r=>r.gameId===id && (!ruleIds || ruleIds.includes(r.ruleId)))
        const rules=rows.filter(r=>scope==='all' || (scope==='failed'?r.status==='FAIL':['BLOCKED','UNTESTED'].includes(r.status)))
        if(rules.length) filter[id]=[...new Set(rules.map(r=>r.ruleId))]
      }
      ids=ids.filter(id=>filter[id] || (!ruleIds && scope==='gaps' && !t.gameVerdicts[id]))
    }
    ensure(ids.length,'该范围没有可重新测试的项目')
    return this.make('test',{gameIds:ids,filter:scope==='all' && !ruleIds?null:filter,environment,audit,
      model:t.model,effort:t.effort,pageTest,playLimits},t.id)
  }

  repair(t,{bugIds,note='',notes={}},manual=true) {
    ensure(t.type==='test' && Array.isArray(bugIds) && bugIds.length,'请选择要修复的问题')
    ensure(!t.audit || t.audit.revision===t.revision,'部署版本与源码不符，请核实版本后复测',409)
    const selected=Array.from(new Set(bugIds)).map(id=>{
      const b=t.bugs.find(x=>x.id===id)
      ensure(b&&canFix(b,manual),'只能修复已确认、尚未派单或上次明确未写入的单款问题',409)
      const game=this.catalog.games.find(g=>g.id===b.gameId)
      ensure(manual || !(b.demo && game?.vendor==='CP'),'CP Demo 修复需在报告中勾选')
      return {...b,note:clean([note,notes?.[id]].filter(Boolean).join('\n'),2000)}
    })
    // 同一版本、同一款、同一规则且标题与详情一致的并发报告，只派单一次。
    // 其他问题仍各自复核，不凭相同标题推断同源。
    const identity=(parent,b)=>JSON.stringify([parent.revision,parent.repairSnapshots?.[b.gameId],
      parent.settings.projectRoot,parent.settings.demos,parent.settings.extraDirs,
      b.gameId,b.ruleId,b.title,b.detail,b.demo])
    const pending=new Map()
    for(const task of this.items.values()) {
      if(task.type!=='repair' || !(busy.has(task.status) || task.status==='paused')) continue
      const parent=this.items.get(task.parentId)
      if(parent) for(const b of task.selected) pending.set(identity(parent,b),{task,bugId:b.id})
    }
    const dispatch=[], links=[]
    for(const b of selected) {
      const k=identity(t,b)
      const match=pending.get(k)
      if(!match) {
        dispatch.push(b)
        pending.set(k,{bugId:b.id})
      } else {
        ensure(!manual,'同一问题已有修复排队或执行中，请先查看修复记录',409)
        links.push({...match,duplicateId:b.id})
      }
    }
    const task=dispatch.length?this.make('repair',{gameIds:dispatch.map(b=>b.gameId),environment:t.environment,manual,
      model:t.model,effort:t.effort},t.id,dispatch):null
    const changed=new Set()
    if(task) changed.add(task)
    for(const link of links) {
      const target=link.task || task
      target.duplicates??=[]
      target.duplicates.push({parentId:t.id,id:link.duplicateId,bugId:link.bugId})
      changed.add(target)
    }
    for(const target of changed) {
      if(target.duplicates?.length) this.save(target)
      this.linkRepair(target)
    }
    return task || links[0].task
  }

  linkRepair(t) {
    const changed=new Set()
    const targets=t.selected.map(b=>({parentId:t.parentId,id:b.id,bugId:b.id,note:b.note,previous:b.repairTaskId}))
    for(const selected of targets.concat(t.duplicates||[])) {
      const parent=this.items.get(selected.parentId)
      const b=parent?.bugs.find(x=>x.id===selected.id)
      if(!b) continue
      if(b.repairTaskId && b.repairTaskId!==t.id) {
        if(!t.manual || !b.retryable || b.repairTaskId!==selected.previous) continue
        b.repairHistory=[...(b.repairHistory||[]),b.repairTaskId]
      }
      const item=t.repairs.find(x=>x.bugId===selected.bugId)
      const status=item?.status ??
        ({queued:'修复排队中',running:'修复中',paused:'已中断',blocked:'修复阻塞',failed:'修复失败'}[t.status]||'待核对')
      const retryable=['blocked','failed'].includes(t.status) && !t.inFlight && !t.unresolvedGameIds.length &&
        ['失败','修复失败','修复阻塞'].includes(item?.status) && item.files?.length===0
      if(b.repairTaskId!==t.id || b.status!==status || !!b.retryable!==retryable) {
        Object.assign(b,{status,repairTaskId:t.id,note:selected.note??b.note,retryable})
        changed.add(parent)
      }
    }
    for(const parent of changed) this.save(parent)
  }

  reschedule() {this.monitor.reschedule()}

  // 清单只存在于本次服务交接中。普通启动或异常退出绝不扫描暂停任务续跑。
  beginMaintenance() {
    this.closing=true
    this.maintenance=new Set()
    clearTimeout(this.monitor.timer)
    for(const t of this.items.values()) {
      if(t.status==='queued' || t.status==='running') this.pauseForRestart(t)
    }
  }

  pauseForRestart(t) {
    if(!t.reconciling) this.maintenance.add(t)
    if(t.status==='queued') pauseQueued(t,'管理服务维护，已暂停排队')
    else {
      t.status='stopping'
      t.summary='管理服务维护，等待本局或本款修复安全收尾'
      for(const job of this.sessions) if(job.t===t && !job.watchStop) {
        const temp=job.stopFile+'.tmp'
        fs.writeFileSync(temp,'maintenance')
        fs.renameSync(temp,job.stopFile)
      }
    }
    this.log(t,t.summary)
  }

  handoff() {
    const ids=[], configs=new Map()
    for(const t of this.items.values()) {
      const config=this.batchConfig.get(t)
      if(config) configs.set(t.id,config===process.env?null:config)
      if(this.maintenance.has(t) && t.status==='paused' && !t.inFlight && !t.unresolvedGameIds.length) ids.push(t.id)
    }
    return {ids,configs,local:this.localConfig===process.env?null:this.localConfig}
  }

  continueMaintenance({ids,configs,local}) {
    this.closing=false
    this.maintenance=null
    if(local) this.localConfig=local
    for(const [id,config] of configs) this.batchConfig.set(this.get(id),config??process.env)
    const resumed=[]
    for(const id of ids) {
      const t=this.get(id)
      if(t.status!=='paused' || t.inFlight || t.unresolvedGameIds.length) continue
      // 报告目录按随机任务号读取，恢复原来的调度顺序。
      this.items.delete(id)
      this.items.set(id,t)
      this.resume(t)
      resumed.push(id)
    }
    return resumed
  }

  stopAll() {
    clearTimeout(this.monitor.timer)
    for(const t of this.items.values()) if(busy.has(t.status)) this.stop(t)
  }

  begin(t) {
    t.status='running'
    this.monitor.begin(t)
    t.summary='检查源码、目录与执行范围'
    this.log(t,t.summary)
    if(t.type==='repair') this.linkRepair(t)
  }

  prepare(t) {
    const s=this.catalog
    if(t.plan) {
      ensure(t.revision===s.source.revision,'继续时源码版本已变化，请新建复测批次')
      // 旧版已暂停的补测计划可能仍包含全部规则。沿用原快照，仅按原选择收窄后续操作。
      if(t.filter && !t.reconciling) t.plan=t.plan.map(entry=>{
        const ids=t.filter[entry.game.id]
        if(!ids?.length || entry.probeIds || t.gameVerdicts[entry.game.id]) return entry
        return planGame(entry.game,entry.rules,ids,t.pageTest)
      })
      return
    }
    t.revision=s.source.revision
    if(t.audit && t.audit.revision!==t.revision) {
      t.autoFix=false
      this.log(t,'部署版本 '+t.audit.revision+' 与源码 '+t.revision+' 不一致，本批不派修，导入证据不参与验收',false)
    }
    t.plan=t.gameIds.map(id=>{
      const game=s.games.find(g=>g.id===id)
      ensure(game,'当前源码中未找到游戏 '+id)
      const rules=s.rules.filter(r=>r.vendor===game.vendor && (!game.ruleIds || game.ruleIds.includes(r.id)))
      return planGame(game,rules,t.filter?.[id],t.pageTest)
    })
    if(t.plan.every(entry=>entry.page===false)) t.pageTest=false
    this.log(t,'已固定源码 '+t.revision+'，共 '+t.total+' 款')
  }

  // 整组共用同一份只读源码和规则。换目录、再次同步或写修复前必须先等所有游戏退出。
  async drain() {
    if(this.active) {this.wake?.();return}
    if(this.catalog.source.updating || this.closing) return
    const queued=()=>[...this.items.values()].find(task=>task.status==='queued')
    const first=queued()
    if(!first) return
    this.active=first
    const group=new Set([first])
    let last
    const update=first.settings.updateSource && !first.plan
    const sourceKey=s=>JSON.stringify([s.sourceRoot,s.projectRoot,s.demos,s.extraDirs,s.updateSource])
    try {
      this.begin(first)
      await this.catalog.refresh(first.settings,update,()=>{
        first.lastProgressAt=now()
        this.touch(first)
      },first.plan ? first.revision : '')
      ensure(this.catalog.source.ready,this.catalog.source.message+'。'+(this.catalog.warnings[0]||''))
      const paths=await this.catalog.paths(first.settings)
      const targets={projectRoot:paths.projectRoot,demos:paths.demos}
      first.targets??=targets
      this.prepare(first)
      for(;;) {
        for(const t of group) {
          if(t.runningGameIds.length || (t.status==='running' && t.done<t.total && t.reconciling?.length!==0)) continue
          this.finish(t)
          group.delete(t)
        }
        const limit=first.type==='test'?(this.settings().concurrency??3):1
        if(!this.closing && this.sessions.size<limit) {
          const t=queued()
          if(first.type==='test' && t?.type==='test' && sourceKey(first.settings)===sourceKey(t.settings)
              && (update || !t.settings.updateSource || t.plan) && (!t.plan || t.revision===this.catalog.source.revision)) {
            try {
              this.begin(t)
              t.targets??=targets
              this.prepare(t)
              group.add(t)
            } catch(e) {
              t.status='blocked'
              t.summary=message(e)
              this.log(t,t.summary)
              continue
            }
          }
          // 共用同一份源码时按批次轮转，刚获分配的批次排到等待批次之后。
          if(group.delete(last)) group.add(last)
          const next=this.nextGame(group)
          if(next) {
            last=next.t
            this.startGame(next,paths)
            continue
          }
          if(group.has(t)) continue
        }
        if(!this.sessions.size) {
          // 所有可用玩家均被待核账任务占用，已无执行器能唤醒调度。
          for(const t of group) {
            if(t.unresolvedGameIds.length) this.finish(t)
            else {
              t.status='paused'
              t.summary='测试玩家仍有待核账操作，已暂停。请核对完成后继续'
              this.log(t,t.summary)
            }
          }
          break
        }
        // 新任务、调整上限和单款结束均唤醒调度，无需等待同批最慢的一款。
        await new Promise(resolve=>{this.wake=resolve})
        this.wake=null
      }
    } catch(e) {
      await Promise.allSettled([...this.sessions].map(job=>job.promise))
      for(const t of group) {
        t.status='blocked'
        t.summary=message(e)
        this.log(t,t.summary)
        if(t.type==='repair') this.linkRepair(t)
      }
    } finally {
      this.active=null
      this.wake=null
      setImmediate(()=>this.drain())
    }
  }

  nextGame(group) {
    const taken=new Set([...this.sessions].map(job=>job.account))
    const slots=playerSlots(process.env)
    const pending=pendingPlayerSlots(this.items.values(),slots)
    const configured=slots.length && process.env.GAME_TEST_OPERATOR_TOKEN && process.env.GAME_TEST_CURRENCY
    const reserved=configured && resumeSlots(this.items.values())
    for(const t of group) {
      if(t.status!=='running') continue
      if(t.type==='repair') return {t,entry:t.plan[t.done],slot:0}
      const local=this.batchConfig.get(t)
      const available=slot=>!taken.has(accountAt(slot,process.env)) && (t.reconciling || !pending[t.environment].has(slot))
      let waiting
      for(const entry of t.plan) {
        const id=entry.game.id
        if(t.runningGameIds.includes(id) || (t.reconciling?!t.reconciling.includes(id):t.gameVerdicts[id])) continue
        if(entry.offlineOnly) return {t,entry,slot:0}
        if(local?.GAME_TEST_OPERATOR_TOKEN && entry.game.vendor==='CQ9' &&
            (local!==process.env || !slots.length)) {
          return {t,entry,slot:1,config:localPlayer(local,t.id,id)}
        }
        // 缺少实测凭据时仍允许离线、源码和模型分别工作。实测入口会明确报告受阻。
        const parent=configured && historyOnly(entry) && this.items.get(t.parentId)
        const prior=t.players[id] || (parent?.environment===t.environment && parent.players[id])
        let slot=0
        if(prior) {
          if(!available(prior.slot)) {
            waiting='等待游戏 '+id+' 的原测试玩家'+(pending[t.environment].has(prior.slot)?'完成核账':'空闲，当前正在使用中')
            continue
          }
          slot=prior.slot
        } else if(configured) {
          slot=slots.find(value=>!reserved[t.environment].has(value) && available(value)) ?? slots.find(available)
          if(!slot) continue
        }
        return {t,entry,slot}
      }
      if(waiting && !t.runningGameIds.length && t.summary!==waiting) {
        t.summary=waiting
        this.log(t,waiting)
      }
    }
  }

  startGame({t,entry,slot,config=process.env},paths) {
    const id=entry.game.id
    const workDir=path.join(this.root,'work',t.id,id)
    fs.mkdirSync(workDir,{recursive:true})
    const job={t,id,slot,workDir,stopFile:path.join(workDir,'stop-'+key()),
      stage:'startup',progressAt:Date.now(),seen:new Set(),watchStop:false}
    t.lastProgressAt=now()
    this.sessions.add(job)
    t.runningGameIds.push(id)
    t.inFlight=t.runningGameIds[0]
    job.account=accountAt(slot,config)
    if(slot && !t.players[id]) t.players[id]={slot,binding:playerBinding(t.id,slot,config),environment:t.environment}
    t.preview=t.preview.filter(row=>row.gameId!==id)
    t.summary='执行中 '+t.runningGameIds.join('、')+' · 已完成 '+t.done+'/'+t.total+' 款'
    job.promise=testContext.run(config,()=>this.runGame(job,entry,paths)).catch(e=>{
      t.unresolvedGameIds.push(id)
      t.status='stopping'
      t.summary=message(e)
    }).finally(()=>{
      this.sessions.delete(job)
      t.runningGameIds=t.runningGameIds.filter(value=>value!==id)
      t.inFlight=t.runningGameIds[0]||t.unresolvedGameIds[0]||''
      if(t.status==='running') t.summary='执行中 '+(t.runningGameIds.join('、')||'等待调度')+' · 已完成 '+t.done+'/'+t.total+' 款'
      try { this.save(t) } finally { this.wake?.() }
    })
  }

  async runGame(job,entry,paths) {
    const {game,rules,offlineOnly,page,pageActions,probeIds}=entry
    const {t,id,slot,workDir,stopFile}=job
    const log=(text,persist=true)=>this.log(t,'['+game.vendor+' '+id+'] '+text,persist)
    log('开始 '+game.name+' · '+game.originId)
    const bugs=t.selected.filter(b=>b.gameId===id)
    const request={
      action:t.type,game,rules,bugs,manual:t.manual,workDir,stopFile,playerSlot:slot,resumeFrom:t.recoveries?.[id],
      reconcile:t.reconciling?.includes(id),
      model:t.model,effort:t.effort,environment:t.environment,pageTest:t.pageTest && page!==false,
      pageActions,probeIds,auditRows:t.type==='test'?auditRows(t,entry):undefined,
      playLimits:t.playLimits,performance:t.performance,offlineOnly,
      sourceRoot:paths.sourceRoot,projectRoot:paths.projectRoot,demoRoot:paths.demos[game.vendor],
      envFile:path.join(this.root,'game-project-env-desc','env-'+t.environment+'.md'),
      rulesRoot:paths.rulesRoot,casesRoot:paths.casesRoot
    }
    let result, started=false
    try {
      if(slot) ensure(playerSlots().includes(slot) && playerBinding(t.id,slot)===t.players[id].binding,
        '原测试商户、账号或币种已变化，禁止用其他账号继续本款，请核对后新建任务')
      if(request.pageTest && historyOnly(entry)) {
        const parent=this.items.get(t.parentId)
        if(parent?.environment===t.environment) {
          const prior=parent.players[id]
          if(prior && testContext.getStore().GAME_TEST_AUTO_PLAYER!=='1') {
            ensure(prior.binding===playerBinding(parent.id,slot),'补查历史时原玩家或商户配置已变更，未登录其他账号')
          }
          const state=read(path.join(this.root,'work',parent.id,id,'page-state.json'))
          if(state?.gameId===id && state.environment===t.environment && state.playerId) {
            request.historyPlayer=state.playerId
            request.historyOrders=state.historyOrders
          }
        }
      }
      ensure(!paths.conflicts.includes(game.vendor),'参考目录冲突，已跳过该款')
      if(t.type==='repair') {
        const parent=this.get(t.parentId)
        const original=parent.plan.find(p=>p.game.id===id)?.game
        ensure(original?.originId===game.originId && original?.handler===game.handler,'本款处理代码或映射已变化，请重新测试')
        ensure(parent.targets?.projectRoot===paths.projectRoot && parent.targets.demos[game.vendor]===paths.demos[game.vendor],
          '修复目标目录已变化，请重新测试后再派单')
        request.repairSnapshot=parent.repairSnapshots?.[id]
        ensure(!fs.existsSync(path.join(this.root,'work','.repair-write.lock')),'存在未释放的修复写锁，请核对修复现场')
        ensure(path.basename(paths.projectRoot)==='pggame-bf20260724','修复目标必须是 pggame-bf20260724')
        ensure(fs.existsSync(path.join(paths.projectRoot,'hd-pg-app')),'业务修改目录不可用')
        ensure(fs.realpathSync(paths.projectRoot)!==fs.realpathSync(paths.sourceRoot),'禁止向分析工作副本写入修复')
      }
      started=true
      result=await this.execute(this.root,request,event=>{
        this.monitor.progress(job,event)
        if(event.rows && t.type==='test') {
          const incoming=testRows(t,game,[],{results:event.rows})
          if(event.replace) t.preview=t.preview.filter(row=>row.gameId!==id)
          t.preview.push(...incoming)
        }
        if(event.message) log(event.message,false)
      })
    } catch(e) {
      result={summary:message(e),uncertain:t.type==='repair' && started}
      if(t.type==='test' && request.pageTest) {
        const state=read(path.join(workDir,'page-state.json'),{})
        result.uncertain=!!state.pending || !!state.active || !!state.funding || !!state.uncertain
        const login=t.preview.filter(r=>r.gameId===id && r.ruleId==='LIVE-SESSION')
        result.results=[...login,...(state.rows||[])]
        if(!result.uncertain && e.executorExited && job.stage==='analysis' &&
            fs.existsSync(path.join(workDir,'checked-steps.json'))) result.resumeFrom='analysis'
      }
      log('本款执行受阻：'+result.summary)
    }
    if(t.type==='repair' && (result.uncertain || result.repairs?.some(r=>r.status==='部分'))) {
      t.unresolvedGameIds.push(id)
      t.status='stopping'
      for(const next of this.items.values()) {
        if(next===t || next.type!=='repair') continue
        if(next.status!=='queued' && !this.maintenance?.has(next)) continue
        this.maintenance?.delete(next)
        next.status='paused'
        next.summary='前序修复写入状态待核对，已暂停派修'
        this.log(next,next.summary)
        this.linkRepair(next)
      }
    }
    if(request.reconcile) {
      if(this.monitor.recover(job,result)) return
      const confirmed=result.results?.some(r=>r.ruleId==='LIVE-RECONCILE' && r.status==='PASS' && r.evidence?.length)
      if(!confirmed || result.uncertain) {
        t.status='stopping'
        t.preview=t.preview.filter(row=>row.gameId!==id)
        log('原局核账未完成，保留原玩家和报告，未重放下注')
        return
      }
      t.unresolvedGameIds=t.unresolvedGameIds.filter(value=>value!==id)
      t.reconciling=t.reconciling.filter(value=>value!==id)
      t.results=t.results.filter(row=>row.gameId!==id)
      t.bugs=t.bugs.filter(b=>b.gameId!==id || b.repairTaskId)
      log('原局已核账，继续使用原下注记录',false)
    }
    if(t.type==='test' && result.uncertain) {
      this.recordTest(t,game,rules,result)
      t.unresolvedGameIds.push(id)
      t.status='stopping'
      t.summary='操作待核对，等待已启动的其他游戏安全结束'
      log(t.summary)
      for(const next of this.items.values()) {
        if(next===t || next.type!=='test' || next.environment!==t.environment) continue
        if(!['queued','running'].includes(next.status) && !this.maintenance?.has(next)) continue
        this.maintenance?.delete(next)
        const reason='同环境存在待核账任务，已暂停调度。核对完成后再继续'
        if(next.status==='queued' || next.status==='paused') pauseQueued(next,reason)
        else {
          next.status='stopping'
          next.summary=reason
        }
        this.log(next,next.summary)
      }
      return
    }
    // 执行器已关闭后才允许重新派发，仅接受它明确确认的安全阶段。
    if(!request.reconcile && this.monitor.recover(job,result)) return
    if(result.paused) {
      t.status='stopping'
      log('已保存当前游戏进度')
      return
    }
    if(t.type==='test') this.recordTest(t,game,rules,result)
    else {
      for(const b of bugs) {
        const repair=result.repairs?.find(r=>r.bugId===b.id)
        t.repairs.push({bugId:b.id,gameId:id,note:b.note,status:clean(repair?.status||'修复阻塞',80),
          detail:clean(repair?.detail||result.summary||'未收到修复结果',5000),
          files:(repair?.files||[]).map(x=>clean(x,500))})
      }
      this.linkRepair(t)
    }
    if(!t.unresolvedGameIds.includes(id)) {
      t.done++
      t.lastProgressAt=now()
    }
    log(result.summary||'本款执行完毕')
  }

  finish(t) {
    if(t.reconciling && !t.unresolvedGameIds.length && t.done<t.total) t.status='stopping'
    delete t.reconciling
    if(!t.unresolvedGameIds.length && t.status!=='stopping') this.batchConfig.delete(t)
    if(t.unresolvedGameIds.length) {
      t.status='blocked'
      if(t.watchdog?.checkedAt) {
        t.watchdog.status='blocked'
        t.watchdog.summary='操作结果未知，需核对现场，未重放'
      }
      t.verdict=verdict(t)==='FAIL'?'FAIL':'BLOCKED'
      t.summary='游戏 '+t.unresolvedGameIds.join('、')+' 操作状态未确认，禁止自动重放，请先核对余额、历史或文件'
    } else if(t.status==='stopping' && t.done<t.total) {
      t.status='paused'
      t.summary='已中断，完成 '+t.done+'/'+t.total+' 款'
    } else if(t.type==='test') {
      t.verdict=verdict(t)
      t.status=t.verdict==='BLOCKED'?'blocked':'finished'
      t.summary=testSummary(t)
    } else {
      t.status=t.repairs.some(x=>/失败|阻塞|受阻|冲突|未完成|拒绝|部分/.test(x.status))?'blocked':'finished'
      t.summary='修复批次共 '+t.repairs.length+' 项，请查看各项的实际修改与复验情况'
    }
    if(t.status!=='paused') this.maintenance?.delete(t)
    this.log(t,t.summary)
    if(t.type==='repair') this.linkRepair(t)
    if(t.type==='test' && t.autoFix && t.done===t.total && !t.unresolvedGameIds.length) {
      const ids=t.bugs.filter(b=>canFix(b) && !(b.demo && t.plan.find(p=>p.game.id===b.gameId)?.game.vendor==='CP')).map(b=>b.id)
      if(ids.length) this.repair(t,{bugIds:ids},false)
    }
  }

  recordTest(t,game,rules,result) {
    recordTest(t,game,rules,result)
  }
}
