import {accountAt,playerBinding} from './runtime.mjs'

export function canReconcile(t) {
  return t.status==='blocked' && t.type==='test' && t.pageTest && !t.runningGameIds.length &&
    !!t.unresolvedGameIds.length && t.unresolvedGameIds.every(id=>{
      const player=t.players[id]
      const game=t.plan?.find(p=>p.game.id===id)?.game
      // 旧版仅本地 CQ9 记录了原玩家的页面身份。
      return game && player && (player.environment===t.environment ||
        (!player.environment && t.environment==='local' && game.vendor==='CQ9'))
    })
}

export function pauseQueued(t,reason) {
  if(t.unresolvedGameIds.length) {
    delete t.reconciling
    t.status='blocked'
    t.summary='原局核账已中断，保留原玩家和报告，请重新核对'
  } else {
    t.status='paused'
    t.summary=reason
  }
}

export function restoreInterrupted(t) {
  const unresolved=new Set(t.unresolvedGameIds)
  // 单款结论和 done 先落盘，随后才清理执行器。两者一致才能排除已完成款。
  const completed=t.type==='test'?t.gameIds.filter(id=>t.gameVerdicts?.[id] && !unresolved.has(id)):[]
  for(const id of [...t.runningGameIds,t.inFlight]) {
    if(id && (completed.length!==t.done || !completed.includes(id))) unresolved.add(id)
  }
  delete t.reconciling
  t.runningGameIds=[]
  t.unresolvedGameIds=[...unresolved]
  t.inFlight=t.unresolvedGameIds[0]||''
  if(t.inFlight) {
    t.status='blocked'
    t.summary='进程异常中断，当前操作结果未知，请先核账或核对已写入文件，禁止直接重放'
  } else {
    t.status='paused'
    t.summary='服务重新启动，执行进度已保留'
  }
}

export function pendingPlayerSlots(tasks,slots) {
  const pending={local:new Set(),innertest:new Set()}
  for(const task of tasks) {
    if(task.type!=='test') continue
    for(const id of task.unresolvedGameIds) {
      const prior=task.players[id]
      if(!prior) continue
      // 重启后配置顺序可能变化。按原任务和原槽位核对账号绑定，不把账号写入报告。
      const slot=slots.find(value=>playerBinding(task.id,prior.slot,process.env,accountAt(value,process.env))===prior.binding)
      if(slot) pending[prior.environment??task.environment].add(slot)
    }
  }
  return pending
}
