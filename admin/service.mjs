import http from 'node:http'
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import {fileURLToPath} from 'node:url'
import {once} from 'node:events'
import {parentPort,workerData} from 'node:worker_threads'
import {Catalog} from './lib/catalog.mjs'
import {gameRecords} from './lib/records.mjs'
import {Tasks} from './lib/tasks.mjs'
import {Inspection} from './lib/inspection.mjs'
import {inspectProject} from '../runner/ai/project-inspection.mjs'
import {clean, ensure, key, localTesting, parsePerformance, parseSettings, playerSlots, read, runner, save} from './lib/runtime.mjs'

const admin=fileURLToPath(new URL('.',import.meta.url))
const root=path.dirname(admin)
const compress=promisify(gzip)
const envFile=path.join(root,'game-project-env-desc','env-innertest.md')
let hasEnv=fs.existsSync(envFile)
let checkingEnv=false
const checkEnv=setInterval(async()=>{
  if(checkingEnv) return
  checkingEnv=true
  try {await fs.promises.access(envFile);hasEnv=true}
  catch(e) {if(e.code==='ENOENT') hasEnv=false}
  finally {checkingEnv=false}
},60000)
checkEnv.unref()
function localEditor(req) {
  const ip=req.socket.remoteAddress.replace(/^::ffff:/,'')
  return (ip==='127.0.0.1' || ip==='::1') && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host)
}
function localPreparation(req) {
  const config=tasks.localConfig
  return {operator:!!config.GAME_TEST_OPERATOR_TOKEN,automatic:config!==process.env || !playerSlots(config).length,
    currencyCode:config.GAME_TEST_CURRENCY||'',editable:localEditor(req)}
}
function preparation(req) {
  const playerCount=playerSlots().length
  return {
    envFile:hasEnv,
    operator:!!process.env.GAME_TEST_OPERATOR_TOKEN,
    player:playerCount>0,playerCount,
    currency:!!process.env.GAME_TEST_CURRENCY,local:localPreparation(req)
  }
}
const config=profile=>path.join(root,'config',profile+'.json')
const profile=process.platform==='win32'?'windows':'macos'
const port=Number(process.env.GAME_ADMIN_PORT||18742)
const host=process.env.GAME_ADMIN_HOST||'0.0.0.0'
let settings=parseSettings(read(config(profile)))
let performance=parsePerformance(read(config('performance')))
const catalog=new Catalog(root)
const staticFiles={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/style.css':'style.css'}
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css'}
const assets=new Map(Object.entries(staticFiles).map(([uri,name])=>[uri,{
  type:mime[path.extname(name)],file:path.join(admin,'src/main/resources/static',name)
}]))
const coverIndex=read(path.join(root,'covers/index.json'),{})
const thumbnails=read(path.join(root,'covers/thumbnails.json'),{})
const coverTypes={'.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg'}
const covers=new Map()
for(const {file} of Object.values(coverIndex)) {
  if(covers.has('/covers/'+file)) continue
  if(/^(BG|CP|CQ9)\/[\w-]+\.(png|jpe?g|webp)$/.test(file)) {
    const cover={file:path.join(root,'covers',file),type:coverTypes[path.extname(file)]}
    covers.set('/covers/'+file,cover)
    if(thumbnails[file]) {
      const data=Buffer.from(thumbnails[file],'base64')
      cover.thumbnail='/thumbs/'+createHash('sha256').update(data).digest('hex').slice(0,24)+'.webp'
      covers.set(cover.thumbnail,{type:'image/webp',data})
      delete thumbnails[file]
    }
  }
}

// 只有当前服务缓存的模块内容改变才需要交接，排除静态资源、启动器和每次新起的执行器。
function backendRevision() {
  const hash=createHash('sha256')
  const modules=fs.readdirSync(path.join(admin,'lib')).filter(name=>name.endsWith('.mjs')).sort()
  for(const file of ['admin/service.mjs',...modules.map(name=>'admin/lib/'+name),'runner/catalog/checks.mjs',
    'runner/ai/project-inspection.mjs','runner/ai/codex.mjs','runner/ai/stop.mjs']) {
    hash.update(file).update(fs.readFileSync(path.join(root,file)))
  }
  return hash.digest('hex')
}
const loadedBackend=backendRevision()

// 新版本先加载模块、配置和资源。旧服务停止监听后才能接手报告和调度。
let handoff
if(workerData) {
  parentPort.postMessage('ready')
  handoff=(await once(parentPort,'message'))[0]
}
let maintenance={status:'idle'}
const tasks=new Tasks(root,catalog,()=>settings,runner,()=>performance)
const inspection=new Inspection(root,async(round,progress,register)=>{
  const snapshot=tasks.list().filter(t=>!round.previous || t.updatedAt>=round.previous.startedAt ||
    ['queued','running','stopping','paused','blocked'].includes(t.status))
    .map(({id,type,status,environment,done,total,updatedAt})=>({id,type,status,environment,done,total,updatedAt}))
  const result=await inspectProject(root,settings,round,snapshot,progress,register)
  if(result.restartRequired) {
    if(!result.verified || !result.verification.some(item=>item.trim())) result.pending.push('缺少通过的隔离验证，未触发安全重启。')
    else if(backendRevision()===loadedBackend) result.pending.push('管理后端与运行版本一致，未触发安全重启。')
    else if(!tasks.closing || tasks.maintenance) {
      if(!tasks.closing) beginMaintenance()
      maintenance.inspectionId=round.id
      result.verification.push('已申请安全重启，维护编号 '+maintenance.id)
    } else result.pending.push('管理服务正在关闭，重启后需复核改动。')
  }
  return result
},snapshot=>runner(root,{action:'inspect',workDir:os.tmpdir(),model:settings.model,effort:settings.effort,
  stalled:[snapshot]},()=>{}))

// 索引只在目录重新加载时构建。轮询版本包含本次服务标识，重启后前端会换用新快照。
let indexed,entries,catalogVersion,settingsVersion=0
function state(url,req) {
  const {games,rules,warnings,source}=catalog
  if(indexed!==games) {
    indexed=games
    catalogVersion=key()
    entries=games.map(game=>{
      const cover='/covers/'+coverIndex[game.id]?.file
      const image=covers.get(cover)
      return image?{...game,cover,thumbnail:image.thumbnail}:game
    })
  }
  const plan=inspection.state()
  const version=[catalogVersion,tasks.version,settingsVersion,maintenance.status,plan.version,plan.nextAt,+hasEnv,+source.updating,+source.ready,
    source.message,warnings.join('\n')].join('|')
  const tag=createHash('sha256').update(version).digest('hex').slice(0,24)
  const result={version:tag,catalogVersion}
  if(url.searchParams.get('version')===tag && url.searchParams.get('catalogVersion')===catalogVersion) {
    return {...result,unchanged:true}
  }
  if(url.searchParams.get('catalogVersion')!==catalogVersion) Object.assign(result,{games:entries,rules})
  return {...result,tasks:tasks.list(),settings,performance,source,warnings,preparation:preparation(req),maintenance,inspection:plan}
}

function refresh(update) {
  ensure(!tasks.active && !catalog.source.updating,'任务进行中，请稍后刷新',409)
  catalog.refresh(settings,update).finally(()=>tasks.drain())
}

let modelRequest
async function models() {
  if(!modelRequest) {
    const workDir=os.tmpdir()
    modelRequest=runner(root,{action:'models',workDir,model:settings.model,effort:settings.effort},()=>{})
      .then(r=>({models:r.models||[]}))
      .catch(e=>{throw Object.assign(new Error(clean(e.message)),{statusCode:503})})
      .finally(()=>{modelRequest=null})
  }
  return modelRequest
}

async function jsonBody(req) {
  ensure(req.headers['content-type']?.split(';')[0].trim()==='application/json','需要 JSON 请求',415)
  let raw=''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    raw+=chunk
    ensure(raw.length<256*1024,'请求过大',413)
  }
  let body
  try { body=JSON.parse(raw||'{}') } catch {ensure(false,'JSON 格式不正确')}
  ensure(body && typeof body==='object' && !Array.isArray(body),'请求格式不正确')
  return body
}

async function api(req,url) {
  const route=url.pathname
  if(req.method==='GET') {
    if(route==='/api/state') return state(url,req)
    if(route==='/api/inspection/logs') return inspection.logs(Number(url.searchParams.get('offset')))
    if(route==='/api/settings') {
      const selected=url.searchParams.get('profile')||profile
      ensure(['windows','macos'].includes(selected),'运行配置不存在')
      if(selected===profile) return settings
      return parseSettings(JSON.parse((await fs.promises.readFile(config(selected),'utf8')).replace(/^\uFEFF/,'')))
    }
    if(route==='/api/models') return models()
    const match=route.match(/^\/api\/tasks\/([a-f0-9-]+)$/)
    if(match) return tasks.detail(tasks.get(match[1]))
  } else if(req.method==='POST') {
    const body=await jsonBody(req)
    if(route==='/api/inspection/start' || route==='/api/inspection/stop') {
      ensure(localEditor(req),'仅可在管理机通过本机地址操作项目巡检',403)
      return route.endsWith('/start')?inspection.start(body):inspection.stop()
    }
    if(route==='/api/maintenance/restart') {
      ensure(localEditor(req),'仅可在管理机通过本机地址重启管理服务',403)
      ensure(!tasks.closing,'服务已经在维护或关闭中',409)
      beginMaintenance()
      return maintenance
    }
    if(tasks.closing) ensure(/^\/api\/tasks\/[a-f0-9-]+\/stop$/.test(route),'管理服务正在维护，请稍后再试',409)
    if(route==='/api/game-records' || route==='/api/game-records/detail') {
      return gameRecords(path.resolve(root,settings.projectRoot),body,route.endsWith('/detail'))
    }
    if(route==='/api/local-testing') {
      ensure(localEditor(req),'仅可在管理机通过本机地址配置本地实测',403)
      tasks.localConfig=localTesting(body,tasks.localConfig)
      settingsVersion++
      return localPreparation(req)
    }
    if(route==='/api/performance') {
      const incoming=parsePerformance(body)
      save(config('performance'),incoming)
      performance=incoming
      settingsVersion++
      return incoming
    }
    if(route==='/api/settings') {
      const incoming=parseSettings(body)
      const changed=JSON.stringify([settings.demos,settings.extraDirs,settings.sourceRoot])!==
        JSON.stringify([incoming.demos,incoming.extraDirs,incoming.sourceRoot])
      if(changed && profile===incoming.profile) ensure(!catalog.source.updating && !tasks.active,'请在扫描或执行结束后再修改目录',409)
      save(config(incoming.profile),incoming)
      if(profile===incoming.profile) {
        const reschedule=settings.watchdogMinutes!==incoming.watchdogMinutes
        settings=incoming
        settingsVersion++
        if(reschedule) tasks.reschedule()
        if(changed) refresh(false)
        else tasks.drain()
      }
      return incoming
    }
    if(route==='/api/refresh') {
      refresh(settings.updateSource)
      return {message:'正在刷新游戏索引'}
    }
    if(route==='/api/tasks') {
      ensure(Array.isArray(body.gameIds),'需要选择游戏')
      return tasks.detail(tasks.make('test',{gameIds:body.gameIds,environment:body.environment,autoFix:body.autoFix,audit:body.audit,
        pageTest:body.pageTest,playLimits:body.playLimits,model:body.model,effort:body.effort}))
    }
    const match=route.match(/^\/api\/tasks\/([a-f0-9-]+)\/(stop|resume|retry|repair|reconcile)$/)
    if(match) {
      if(match[2]==='reconcile') ensure(localEditor(req),'仅可在管理机核账',403)
      const task=tasks.get(match[1])
      return tasks.detail(tasks[match[2]](task,body))
    }
  }
  ensure(false,'请求的接口不存在',404)
}

// 无账户体系。只接受本机或局域网连接，浏览器写操作须来自当前站点。
function allow(req) {
  const ip=req.socket.remoteAddress.replace(/^::ffff:/,'')
  ensure(/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip),'仅限局域网',403)
  if(req.headers.origin) ensure(req.headers.origin==='http://'+req.headers.host,'不支持跨站请求',403)
  ensure(req.headers['sec-fetch-site']!=='cross-site' || req.method==='GET','不支持跨站操作',403)
}

const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('X-Frame-Options','DENY')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'")
  res.setHeader('Content-Type','application/json; charset=utf-8')
  try {
    allow(req)
    const url=new URL(req.url,'http://localhost')
    const asset=assets.get(url.pathname)
    const cover=covers.get(url.pathname)
    const shot=url.pathname.match(/^\/api\/tasks\/([a-f0-9-]{18})\/screenshots\/(\d+)\/([\w.-]+)$/)
    if(shot && req.method==='GET') {
      const image=await tasks.screenshot(...shot.slice(1))
      res.setHeader('Content-Type',coverTypes[path.extname(shot[3])])
      res.end(image)
    } else if(asset && req.method==='GET') {
      const data=await fs.promises.readFile(asset.file)
      res.setHeader('Content-Type',asset.type+'; charset=utf-8')
      res.end(data)
    } else if(cover && req.method==='GET') {
      // 多台设备共用同一份封面，避免每次打开列表都读共享盘。
      if(!cover.data) {
        cover.loading??=fs.promises.readFile(cover.file).finally(()=>{cover.loading=null})
        cover.data=await cover.loading
      }
      res.setHeader('Content-Type',cover.type)
      res.setHeader('Cache-Control','private, max-age=86400')
      res.end(cover.data)
    } else {
      const body=JSON.stringify(await api(req,url))
      if(body.length>2048 && /\bgzip\b/.test(req.headers['accept-encoding']||'')) {
        const bytes=await compress(body,{level:3})
        res.setHeader('Vary','Accept-Encoding')
        res.setHeader('Content-Encoding','gzip')
        res.end(bytes)
      } else res.end(body)
    }
  } catch(e) {
    res.statusCode=e.statusCode||500
    res.end(JSON.stringify({error:e.statusCode?clean(e.message):'操作失败，请检查运行机目录与服务状态'}))
    if(!e.statusCode) console.error(clean(e.message))
  }
})
server.on('error',e=>{console.error('启动失败',e.code);parentPort.close();process.exitCode=1})
server.listen(port,host,()=>{
  console.log('游戏自测管理台 http://127.0.0.1:'+port)
  if(host==='0.0.0.0') {
    for(const card of Object.values(os.networkInterfaces()).flat()) {
      if(card.family==='IPv4' && !card.internal) console.log('局域网 http://'+card.address+':'+port)
    }
  }
  inspection.open()
  if(handoff) {
    const resumed=tasks.continueMaintenance(handoff.plan)
    maintenance={id:handoff.id,status:'ready',resumed}
    if(handoff.inspectionId) inspection.note(handoff.inspectionId,'管理服务已重启，恢复排队 '+resumed.length+' 个批次。请继续核实原问题。')
    handoff=null
  }
  refresh(false)
})

function beginMaintenance() {
  maintenance={id:key(),status:'draining'}
  inspection.suspend()
  tasks.beginMaintenance()
  checkDrain()
}

function checkDrain() {
  if(!tasks.maintenance) return
  if(inspection.busy || tasks.active || tasks.sessions.size || catalog.source.updating) return setTimeout(checkDrain,250)
  parentPort.postMessage('prepare')
}

parentPort.on('message',command=>{
  if(command==='shutdown') {
    clearInterval(checkEnv)
    inspection.suspend()
    tasks.maintenance=null
    tasks.closing=true
    tasks.stopAll()
    server.close()
    parentPort.close()
  } else if(command==='failed') {
    const resumed=tasks.continueMaintenance(tasks.handoff())
    inspection.open()
    if(maintenance.inspectionId) inspection.note(maintenance.inspectionId,'管理服务新版未能加载，仍使用旧版本。',true)
    maintenance={id:maintenance.id,status:'failed',resumed}
  } else if(command==='handoff') {
    server.close(()=>{
      if(!tasks.maintenance) return
      clearInterval(checkEnv)
      parentPort.postMessage({id:maintenance.id,inspectionId:maintenance.inspectionId,plan:tasks.handoff()})
      parentPort.close()
    })
  }
})
