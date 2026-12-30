import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {ensure, run} from './runtime.mjs'

const source=fileURLToPath(new URL('./GameRecords.java',import.meta.url))

function id(value,label) {
  ensure(typeof value==='string' && /^\d{1,19}$/.test(value) && BigInt(value)>0n && BigInt(value)<=9223372036854775807n,
    label+' 应为正整数')
  return value
}

function recordKey(key) {
  ensure(typeof key?.createTime==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?$/.test(key.createTime),'记录时间无效')
  return {id:id(key.id,'记录 ID'),createTime:key.createTime}
}

export function recordQuery({environment,playerId='',playerCode='',gameId='',before,record,field},detail) {
  ensure(['local','innertest'].includes(environment),'请选择本地或线上内测')
  ensure(typeof playerId==='string' && typeof playerCode==='string' && !!playerId.trim()!==!!playerCode.trim(),
    'player_id 和 player_code 必须二选一')
  const query=playerId.trim()?{playerId:id(playerId.trim(),'player_id')}:{playerCode:playerCode.trim()}
  if(gameId!=='') query.gameId=id(gameId,'游戏 ID')
  if(detail) {
    ensure(field==='ext' || field==='vote_logs','请选择 ext 或 vote_logs')
    query.field=field
    query.record=recordKey(record)
  } else if(before!==undefined) query.before=recordKey(before)
  return query
}

// 保留日志里的长整型和小数原文，避免经过 JS Number 后丢失精度。
export function formatRecord(value,field) {
  if(!value) return ''
  try {
    const data=JSON.parse(value,(_,v,context)=>typeof v==='number'?JSON.rawJSON(context.source):v)
    if(field==='vote_logs' && typeof data?.voteLogs==='string') {
      const {voteLogs,...other}=data
      const log=formatRecord(voteLogs)
      return Object.keys(other).length?log+'\n\n'+JSON.stringify(other,null,2):log
    }
    return JSON.stringify(data,null,2)
  } catch {return value}
}

export async function gameRecords(projectRoot,body,detail) {
  const query=recordQuery(body,detail)
  const local=body.environment==='local'
  const resources=path.join(projectRoot,'hd-pg-app','hd-pg-app-web','src','main','resources')
  const profile=local?process.env.GAME_TEST_LOCAL_DEV_PROFILE||path.join(resources,'application-dev.properties')
    :process.env.GAME_TEST_INNERTEST_PROFILE||path.join(resources,'application-innertest.properties')
  const repo=process.env.MAVEN_REPO_LOCAL||path.join(os.homedir(),'.m2','repository')
  const driver=process.env.GAME_TEST_LOCAL_MYSQL_JAR||path.join(repo,'com/mysql/mysql-connector-j/8.0.33/mysql-connector-j-8.0.33.jar')
  const gson=path.join(repo,'com/google/code/gson/gson/2.10.1/gson-2.10.1.jar')
  for(const [file,label] of [[profile,local?'本地开发配置':'线上内测配置'],[driver,'MySQL 驱动'],[gson,'Gson 2.10.1']]) {
    try {await fs.access(file)} catch {ensure(false,'未找到'+label,503)}
  }
  const cwd=os.tmpdir()
  let result
  try {
    const output=await run('java',['-Djava.io.tmpdir='+cwd,'-cp',[driver,gson].join(path.delimiter),source,body.environment,profile],
      {cwd,input:query,timeout:25000})
    result=JSON.parse(output)
  } catch {ensure(false,'游戏记录查询未完成，请检查 JDK 21、驱动及数据库连接',503)}
  ensure(!result.error,result.error,result.status)
  return detail?{content:formatRecord(result.content,query.field)}:result
}
