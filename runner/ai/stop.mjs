import { existsSync, readFileSync } from 'node:fs';

export function stopReason(job) {
  if (job.stopFile && existsSync(job.stopFile)) return readFileSync(job.stopFile, 'utf8');
}

// 维护暂停只等原局和核账结束。用户中断会覆盖信号，不能缓存上次的判断。
export function shouldStop(job, activeRound = false) {
  const reason = stopReason(job);
  return reason !== undefined && (reason !== 'maintenance' || !(activeRound || job.reconcile));
}
