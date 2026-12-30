import { spawn } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export function ensure(condition, message, code = 400) {
  if (!condition) throw Object.assign(new Error(message), { statusCode: code })
}

export const vendors = ['CQ9', 'CP', 'BG']
export const now = () => new Date().toISOString()
export const key = () => randomUUID().slice(0, 18)
export const read = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e }
}

export function save(file, data) {
  fs.mkdirSync(path.dirname(file), {recursive:true})
  const staging = file + '.' + key() + '.tmp'
  try {
    fs.writeFileSync(staging, JSON.stringify(data, null, 2) + '\n', {flag:'wx', mode:0o600, flush:true})
    fs.renameSync(staging, file)
  } finally {
    if (fs.existsSync(staging)) fs.unlinkSync(staging)
  }
}

// 只把账号的配置序号交给调度器，账号本身不进入任务、报告和命令行。
const playerKey=slot=>slot===1?'GAME_TEST_PLAYER':'GAME_TEST_PLAYER_'+slot
export const testContext=new AsyncLocalStorage()
const currentTesting=()=>testContext.getStore()??process.env
export function playerSlots(env=currentTesting()) {
  const players=new Set(), slots=[]
  for(let slot=1;slot<=10;slot++) {
    const player=env[playerKey(slot)]?.trim()
    if(!player || players.has(player)) continue
    players.add(player)
    slots.push(slot)
  }
  return slots
}

// 暂停后如果运行机切换了测试玩家或币种，禁止复用该款的原钱包进度。
export function playerBinding(taskId,slot,env=currentTesting(),player=accountAt(slot,env)) {
  return createHash('sha256').update(JSON.stringify([taskId,slot,player,env.GAME_TEST_CURRENCY,env.GAME_TEST_OPERATOR_TOKEN])).digest('hex')
}

// 本地参数只在管理进程内存中保存。按批次保留旧对象，不改线上内测的进程环境。
export function localTesting({operator='',currency=''},previous=process.env) {
  ensure(typeof currency==='string' && (!currency.trim() || /^[a-zA-Z]{3}$/.test(currency.trim())),'请填写三位币种代码或留空随商户')
  const merchant=operator===''?previous.GAME_TEST_OPERATOR_TOKEN:operator
  ensure(typeof merchant==='string' && merchant.trim() && merchant.length<=256 && !/[\x00-\x1f]/.test(merchant),'请填写本地测试商户')
  return Object.freeze({GAME_TEST_OPERATOR_TOKEN:merchant.trim(),GAME_TEST_CURRENCY:currency.trim().toUpperCase()})
}

export function localPlayer(config,taskId,gameId) {
  // 仅在无空闲专用玩家时使用此编号创建账号，复用和续测由执行器认领。
  const id='gat'+taskId.replaceAll('-','')+gameId
  return {...config,GAME_TEST_PLAYER:id,GAME_TEST_AUTO_PLAYER:'1'}
}

export function accountAt(slot,env) {
  return slot?env[playerKey(slot)]?.trim():undefined
}

export function clean(input, size=2000) {
  let text = String(input ?? '')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,'[已隐藏]')
    .replace(/\b(https?|svn):\/\/[^ \t\r\n"'<>]+/gi,'[链接已隐藏]')
    .replace(/((?:operator_token|user_token|authorization|cookie|password|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^"'\s&,;]+/gi,'$1[已隐藏]')
  const env=currentTesting()
  for(const value of [env.GAME_TEST_OPERATOR_TOKEN,...playerSlots(env).map(slot=>accountAt(slot,env))].filter(Boolean).sort((a,b)=>b.length-a.length)) {
    text=text.replaceAll(value,'[已隐藏]')
  }
  return text.slice(0,size)
}

const perfKeys=new Set(['workerRssMiB','workerHeapMiB','browserHeapMiB','serviceHeapMiB','serviceRssMiB',
  'javaHeapMiB','stepP95Ms','generationP95Ms','evaluationP95Ms'])

export function parsePerformance({source='',limits={}}={}) {
  ensure(typeof source==='string' && source.length<=100,'性能阈值来源限 100 字')
  ensure(limits && typeof limits==='object' && !Array.isArray(limits),'请核对性能上限')
  for(const [key,value] of Object.entries(limits)) {
    ensure(perfKeys.has(key) && Number.isFinite(value) && value>0,'性能上限必须使用已知指标和大于零的数值')
  }
  return {source:clean(source.trim(),100),limits}
}

export function parseSettings(config) {
  const {profile, model, effort, sourceRoot, projectRoot, demos, extraDirs=[], concurrency=3, watchdogMinutes=30} = config
  ensure(['windows','macos'].includes(profile), '运行配置只能选择 Windows 或 macOS')
  ensure(typeof model==='string' && /^[A-Za-z0-9][\w./-]{0,100}$/.test(model),'模型名称无效')
  ensure(typeof effort==='string' && /^[a-z]{1,20}$/.test(effort),'推理强度无效')
  const checkPath = value => {
    ensure(typeof value==='string' && value.trim() && !/[\x00-\x1f]/.test(value), '请填写有效目录')
    return value.trim()
  }
  ensure(Number.isInteger(watchdogMinutes) && watchdogMinutes>=1 && watchdogMinutes<=1440,'巡检间隔应为 1 至 1440 分钟的整数')
  ensure(Number.isInteger(concurrency) && concurrency>=1 && concurrency<=10,'并发游戏数应为 1 至 10 的整数')
  ensure(Array.isArray(extraDirs) && extraDirs.length<=60,'请检查附加目录')
  return {
    profile, model, effort, concurrency, watchdogMinutes, autoFix:config.autoFix===true, updateSource:config.updateSource!==false,
    sourceRoot:checkPath(sourceRoot), projectRoot:checkPath(projectRoot),
    demos:Object.fromEntries(vendors.map(v=>[v,checkPath(demos?.[v])])),
    extraDirs:extraDirs.map(d=>{
      ensure(vendors.includes(d.vendor),'附加目录的厂商无效')
      return {vendor:d.vendor,path:checkPath(d.path)}
    })
  }
}

// 子进程不经过 shell。目录扫描、SVN 和模型查询不继承测试玩家配置。
export function run(bin,args,{cwd,input,onEvent,timeout=120000,allowPlayer=false}={}) {
  return new Promise((resolve,reject)=>{
    const env = {...process.env, NODE_DISABLE_COMPILE_CACHE:'1', TEMP:cwd, TMP:cwd, TMPDIR:cwd}
    for(const name of Object.keys(env)) {
      if(/^GAME_TEST_(?:PLAYER(?:_|$)|LOCAL_OPERATOR_TOKEN$|AUTO_PLAYER$)/i.test(name) || (!allowPlayer && /^GAME_TEST_/i.test(name))) delete env[name]
    }
    if(allowPlayer) {
      const config=currentTesting()
      for(const name of ['GAME_TEST_OPERATOR_TOKEN','GAME_TEST_CURRENCY']) {
        if(config[name]) env[name]=config[name]
        else delete env[name]
      }
      if(input.playerSlot) env.GAME_TEST_PLAYER=accountAt(input.playerSlot,config)
      if(config.GAME_TEST_AUTO_PLAYER==='1') env.GAME_TEST_AUTO_PLAYER='1'
    }
    if(input?.action==='test' && input.probeIds?.includes('PERF-SERVICE')) {
      const metrics='GAME_TEST_'+input.environment.toUpperCase()+'_METRICS_FILE'
      if(process.env[metrics]) env[metrics]=process.env[metrics]
    }
    const child=spawn(bin,args,{cwd,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']})
    let buffer='', error='', result, failure
    const timer=timeout ? setTimeout(()=>{failure=new Error('操作超时，请检查服务及目录状态');child.kill()},timeout) : null
    const consume = line=>{
      if(!line.trim()) return
      const event=JSON.parse(line)
      if(event.type==='result') result=event
      else if(event.type==='error') failure=new Error(clean(event.message))
      else if(event.type==='log') onEvent(event)
    }
    child.stdout.setEncoding('utf8').on('data',s=>{
      if(failure) return
      buffer+=s
      if(buffer.length>32*1024*1024) {failure=new Error('执行器输出过大');child.kill();return}
      if(onEvent) {
        const lines=buffer.split('\n')
        buffer=lines.pop()
        try { lines.forEach(consume) } catch {failure=new Error('执行器输出格式错误')}
      }
    })
    child.stderr.setEncoding('utf8').on('data',s=>{error=(error+s).slice(-1500)})
    child.on('error',e=>{failure=new Error(e.code==='ENOENT' ? '执行命令不可用，请核实运行机配置' : clean(e.message))})
    child.on('close',code=>{
      clearTimeout(timer)
      if(onEvent && buffer.trim() && !failure) {
        try { consume(buffer) } catch {failure=new Error('执行器异常退出，结果不完整')}
      }
      if(failure) reject(failure)
      else if(onEvent && (code!==0 || !result)) reject(Object.assign(
        new Error(code!==0?'执行器未完成，退出码 '+code:'没有收到执行器结果'),{executorExited:true}))
      else if(code!==0) reject(new Error(bin==='svn' ? 'SVN 操作失败 '+(error.match(/[EW]\d{6}/)?.[0] || '') : '执行器未完成，退出码 '+code))
      else resolve(onEvent?result:buffer)
    })
    child.stdin.on('error',()=>{})
    child.stdin.end(input?JSON.stringify(input)+'\n':'')
  })
}

export function runner(root,payload,onEvent) {
  const args=[path.join(root,'runner/ai/index.mjs')]
  // 本机 CQ9 反向代理的证书由系统信任，保持 HTTPS 证书校验。
  if(payload.environment==='local' && payload.game?.vendor==='CQ9' && process.env.GAME_TEST_LOCAL_CQ9_PAGE_ORIGIN) {
    args.unshift('--use-system-ca')
  }
  return run(process.execPath,args,{
    cwd:payload.workDir, input:payload, onEvent,
    timeout:payload.action==='models'?60000:0, allowPlayer:payload.action==='test' && !payload.offlineOnly
  })
}
