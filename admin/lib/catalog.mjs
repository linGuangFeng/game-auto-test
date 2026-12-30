import path from 'node:path'
import fs from 'node:fs/promises'
import {vendors, key, read, clean, run, ensure} from './runtime.mjs'

async function exists(file) {
  try {await fs.access(file);return true}
  catch {return false}
}

async function saveSnapshot(file,data) {
  await fs.mkdir(path.dirname(file),{recursive:true})
  const staging=file+'.'+key()+'.tmp'
  try {
    await fs.writeFile(staging,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600,flush:true})
    await fs.rename(staging,file)
  } catch(e) {
    if(e.code!=='EEXIST') await fs.rm(staging,{force:true})
    throw e
  }
}

export class Catalog {
  constructor(root) {
    this.root=root
    this.resolvedRoot=null
    this.snapshot=path.join(root,'data/catalog.json')
    this.games=[]
    this.rules=[]
    this.warnings=[]
    this.source={ready:false,updating:false,revision:'',message:'等待扫描源码'}
    this.cwd=path.join(root,'work/catalog')
    this.load(read(this.snapshot))
  }

  load(data) {
    if (!data) return
    this.games=data.games
    this.rules=data.rules
    this.warnings=data.warnings
    Object.assign(this.source,data.source,{updating:false})
  }

  async paths(settings) {
    const absolute=value=>path.resolve(this.root,value)
    const demos={}, warnings=[], conflicts=[]
    for (const vendor of vendors) {
      const dirs=[settings.demos[vendor], ...settings.extraDirs.filter(d=>d.vendor===vendor).map(d=>d.path)]
      const existing=new Set()
      for (const value of dirs) {
        try {
          const candidate=absolute(value)
          const dir=path.join(candidate,vendor.toLowerCase()+'game')
          const resolved=path.basename(candidate).toLowerCase()===vendor.toLowerCase()+'game'
            ? candidate : await exists(dir) ? dir : candidate
          if((await fs.stat(resolved)).isDirectory()) existing.add(await fs.realpath(resolved))
        } catch {warnings.push(vendor+' 参考目录不可用：'+value)}
      }
      if(existing.size>1) {
        warnings.push(vendor+' 有多个不同的参考目录，请先在设置中解决冲突')
        conflicts.push(vendor)
      }
      demos[vendor]=existing.size===1?[...existing][0]:absolute(settings.demos[vendor])
    }
    return {sourceRoot:this.resolvedRoot||absolute(settings.sourceRoot),projectRoot:absolute(settings.projectRoot),demos,warnings,conflicts,
      rulesRoot:absolute('rules'),casesRoot:absolute('cases')}
  }

  async refresh(settings,update=false,onStep=()=>{},revisionNeeded='') {
    ensure(!this.source.updating,'正在更新游戏目录',409)
    const state=this.source
    state.updating=true
    state.message=update?'检查 SVN 并同步源码':'读取游戏目录'
    try {
      this.resolvedRoot=null
      await fs.mkdir(this.cwd,{recursive:true})
      const paths=await this.paths(settings)
      onStep()
      let dir=paths.sourceRoot
      const svn=(args,t=90000)=>run('svn',args,{cwd:this.cwd,timeout:t})
      const info=async(target)=>{
        const xml=await svn(['info','--xml',target])
        const rev=xml.match(/<entry\b[^>]*revision="(\d+)"/)?.[1]
        ensure(rev && /<url>[^<]+\/branches\/bf<\/url>/.test(xml),'目录不是预期的 bf 分支，停止自动更新')
        return {revision:'r'+rev,url:xml.match(/<url>([^<]+)<\/url>/)?.[1],uuid:xml.match(/<uuid>([^<]+)<\/uuid>/)?.[1]}
      }
      let revision='', fresh=true
      try {
        const origin=await info(dir)
        revision=origin.revision
        onStep()
        // Windows 访问共享盘时，复用同库同分支的独立 SVN 工作副本，避免在网络盘遍历整棵源码树。
        const mirror=process.platform==='win32' && process.env.LOCALAPPDATA &&
          path.join(process.env.LOCALAPPDATA,'GameAutoTest','game-project')
        const marker='hd-pg-common/src/main/java/com/hd/pg/common/business/enums/game/GameIdEnum.java'
        if(mirror && settings.sourceRoot==='game-project' && await exists(path.join(mirror,'.svn','wc.db')) &&
            await exists(path.join(mirror,marker)) &&
            (update || (revisionNeeded ? revisionNeeded!==origin.revision : settings.updateSource) || !await exists(path.join(dir,marker)))) {
          const candidate=await info(mirror)
          ensure(candidate.uuid && candidate.uuid===origin.uuid && candidate.url===origin.url,'本机与共享盘的 SVN 来源不同')
          revision=candidate.revision
          dir=paths.sourceRoot=this.resolvedRoot=mirror
          paths.warnings.push('当前使用同库同分支的本机 game-project 工作副本 '+mirror)
          onStep()
        }
        if(update) {
          state.message='检查 SVN 工作副本的本地修改'
          const status=await svn(['status','--xml','--quiet','--ignore-externals',dir],300000)
          ensure(!/wc-locked="true"|item="(?:modified|added|deleted|missing|replaced|incomplete|conflicted|obstructed)"|props="(?:conflicted|modified)"/.test(status),'源码副本存在锁、冲突、未完成检出或本地修改，保留现场')
          onStep()
          state.message='正在同步 SVN 源码'
          await svn(['update','--non-interactive','--no-auth-cache','--ignore-externals','--quiet',dir],30*60*1000)
          onStep()
          revision=(await info(dir)).revision
          onStep()
          state.message='核对同步后的工作副本 '+revision
          const after=await svn(['status','--xml','-q','--ignore-externals',dir],300000)
          ensure(!after.includes('<entry'),'更新后的工作副本需要核对')
          onStep()
        }
      } catch(e) {
        fresh=false
        paths.warnings.push(clean(e.message)+'。仅展示可读取的索引，不认定为最新版本')
      }
      state.message='读取三家枚举、玩法和用例'
      const output=await run(process.execPath,[path.join(this.root,'runner/catalog/index.mjs')],{
        cwd:this.cwd,input:paths,timeout:600000
      })
      const data=JSON.parse(output)
      ensure(Array.isArray(data.games)&&Array.isArray(data.rules),'厂商索引格式错误')
      const ids=new Set()
      for(const game of data.games) {
        game.id=String(game.id)
        game.originId=String(game.originId??'')
        ensure(vendors.includes(game.vendor)&&/^\d+$/.test(game.id)&& !ids.has(game.id),'发现重复或无效业务 ID：'+game.id)
        ids.add(game.id)
      }
      const ready=fresh && data.games.length>0 && data.rules.length>0
      if(!data.games.length && this.games.length) throw new Error('当前源码未读到游戏，保留上次目录')
      onStep()
      const warnings=[...paths.warnings,...(data.warnings||[])].map(x=>clean(x,500))
      const source={ready,updating:false,revision,message:!ready?'源码未就绪，请查看提示':(update?'已同步并索引':'已索引')+' '+data.games.length+' 款游戏'}
      const snapshot={games:data.games,rules:data.rules,warnings,source}
      await saveSnapshot(this.snapshot,snapshot)
      this.load(snapshot)
      onStep()
    } catch(e) {
      state.ready=false
      state.message=clean(e.message)
      this.warnings=[state.message,...this.warnings.filter(x=>x!==state.message)].slice(0,100)
    } finally {state.updating=false}
    return state
  }
}
