import { setTimeout as delay } from 'node:timers/promises';
import { shouldStop } from './stop.mjs';
import { replay } from '../replay/index.mjs';
import { benchmark, createSampler } from '../performance/index.mjs';
import { live } from './live.mjs';
import { observeService } from './service.mjs';
import { observations, pageGaps } from './report.mjs';

export function probeSelection({ probeIds: ids, pageActions }) {
  const group = new Map([['REPLAY-CORE', 'REPLAY-'], ['PERF-GENERATION', 'PERF-JAVA-'], ['PERF-SAMPLER', 'PERF-']]);
  for (const id of ids || []) if (id.endsWith('-SETUP')) group.set(id, id.slice(0, -'SETUP'.length));
  const matches = (id, row) => row.ruleId === id || (group.has(id) && row.ruleId.startsWith(group.get(id)));
  const selected = row => !ids || row.ruleId.endsWith('-SETUP') || ids.some(id => matches(id, row));
  // 实测与检查点恢复都保留异常和核账证据，不能因中断丢失失败记录。
  const retain = row => selected(row) || ['FAIL', 'BLOCKED'].includes(row.status) ||
    ['LIVE-SESSION', 'LIVE-RECONCILE', 'PAGE-PLAN', 'PAGE-FUND'].includes(row.ruleId) ||
    pageActions?.some(kind => row.ruleId === 'PAGE-' + kind);
  return { matches, selected, retain };
}

export async function collect(job, ctx, ask, cwd, log) {
  const ids = job.probeIds;
  const wants = prefix => !ids || ids.some(id => id.startsWith(prefix));
  const { matches, selected, retain } = probeSelection(job);
  const stopped = () => shouldStop(job);
  const rows = [...(job.auditRows || [])];
  const sampler = !job.offlineOnly || wants('PERF-SERVICE') || wants('PERF-WORKER') || wants('PERF-SAMPLER')
    ? createSampler(job) : null;
  async function collectRows(id, name, run) {
    try {
      for (const row of await run()) {
        if (!selected(row)) continue;
        rows.push(row);
        log(name + ' · ' + row.title, row);
      }
    } catch {
      rows.push({ ruleId: id, title: name, status: 'BLOCKED', expected: '独立执行并返回实测证据',
        actual: name + '受阻，请检查运行机、源码和工作目录。', evidence: [] });
    }
  }
  let uncertain = false, release;
  try {
    if (wants('REPLAY-')) {
      log('检查适用的核心回放', null, 'offline');
      await collectRows('REPLAY-CORE', '隔离核心回放', () => replay(job));
    }
    if (wants('PERF-JAVA-') || wants('PERF-GENERATION')) {
      if (!stopped()) await collectRows('PERF-GENERATION', '实时生成性能', () => benchmark(job));
    }
    if (!stopped() && !job.offlineOnly) {
      job.enteredLive = true;
      log('开始核对测试环境', null, 'live');
      sampler.sample('环境准备');
      const finish = wants('PERF-SERVICE') && observeService(job, sampler);
      try {
        const run = await live(job, ctx, log, cwd, ask, sampler);
        uncertain = run.uncertain;
        release = run.release;
        rows.push(...run.results.filter(retain), ...pageGaps(job, run.results));
      } finally {
        if (finish) await finish();
      }
    } else if (!stopped() && wants('PERF-SERVICE')) {
      const finish = observeService(job, sampler);
      // 与在线采样共用时间窗约束，至少等待一个监控轮询周期。
      if (process.env['GAME_TEST_' + job.environment.toUpperCase() + '_METRICS_FILE']) await delay(1100);
      await finish();
    }
  } finally {
    if (sampler) await collectRows('PERF-SAMPLER', '进程性能采样', () => sampler.finish());
  }
  for (const ruleId of ids || []) {
    if (rows.some(row => matches(ruleId, row))) continue;
    rows.push({ ruleId, title: ruleId, status: 'UNTESTED', expected: '取得所选检查项的实测证据',
      actual: '当前环境或前置步骤未产生该项证据，未扩大测试范围。', evidence: [] });
  }
  return { probes: observations(rows), uncertain, release };
}
