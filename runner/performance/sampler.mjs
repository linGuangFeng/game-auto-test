import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

const MiB = 1024 * 1024;
const round = value => Number(value.toFixed(6));
const valid = value => Number.isFinite(value) && value >= 0;

// 最近秩分位数，既保留样本量也保留最大值，避免小样本的插值掩盖尾部。
export function distribution(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { count: sorted.length, mean: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
    p50: round(rank(0.5)), p95: round(rank(0.95)), p99: round(rank(0.99)), max: round(sorted.at(-1)) };
}

export function metric(job, name, value, unit, key) {
  const limit = job.performance?.limits?.[key];
  return { name, value, unit, ...(key && valid(limit) ? { limit } : {}) };
}

export function latencyMetrics(job, label, stats, key) {
  return ['p50', 'p95', 'p99', 'max'].map(p =>
    metric(job, label + ' ' + p.toUpperCase(), stats[p], 'ms', p === 'p95' ? key : undefined));
}

// 内存的三个窗口各至少两个样本。低点上升仅提供复查方向，不作为泄漏证据。
export function memorySummary(values) {
  if (!values.length) return null;
  const mib = values.map(n => round(n / MiB));
  const size = Math.floor(mib.length / 3);
  const lows = size < 2 ? [] : [0, 1, 2].map(i =>
    Math.min(...mib.slice(i * size, i === 2 ? mib.length : (i + 1) * size)));
  const rising = lows.length === 3 && lows[0] < lows[1] && lows[1] < lows[2];
  return { count: mib.length, first: mib[0], last: mib.at(-1), peak: Math.max(...mib),
    delta: round(mib.at(-1) - mib[0]), lows, rising };
}

export function memoryTrend(label, summary) {
  if (!summary.lows.length) return label + '样本不足以比较三个窗口';
  return label + '三窗口低点 ' + summary.lows.join(' → ') + ' MiB' +
    (summary.rising ? '，连续上升，建议在同负载下复验' : '');
}

export function measured(job, ruleId, title, group, expected, detail, metrics, evidence, events = []) {
  const limits = metrics.filter(m => m.limit !== undefined);
  const exceeded = limits.filter(m => m.value > m.limit);
  const source = job.performance?.source || '本次任务的性能配置';
  const verdict = limits.length
    ? '阈值来源为' + source + '，' + (exceeded.length ? '超过上限的指标为' + exceeded.map(m => m.name).join('、') : '已配置指标均未超限')
    : '未配置阈值，只确认采样完成，未判定性能是否达标';
  return { ruleId, title, group, expected, status: events.length || exceeded.length ? 'FAIL' : 'PASS',
    actual: [...events, detail, verdict].join('。') + '。', metrics, evidence };
}

export async function evidenceDir(job) {
  if (!isAbsolute(job.workDir)) throw Error('采样需要任务专属绝对目录');
  await mkdir(job.workDir, { recursive: true });
  const dir = await mkdtemp(join(job.workDir, 'perf-'));
  return { dir, ref: file => relative(job.workDir, join(dir, file)).replaceAll('\\', '/') };
}

const scopes = {
  worker: ['执行器', [['workerRssBytes', 'RSS'], ['workerHeapBytes', 'JS 堆']]],
  browser: ['浏览器', [['browserHeapBytes', '页面 JS 堆']]],
  service: ['服务端', [['serviceRssBytes', 'RSS'], ['serviceHeapBytes', '服务堆']]]
};
const fields = ['browserHeapBytes', 'browserNodes', 'browserDocuments', 'serviceHeapBytes', 'serviceRssBytes'];

// 只收有数值的指标和阶段名，不持有链接、玩家、请求正文或响应对象。
function labelOf(phase) {
  return typeof phase === 'string' && /^[\p{L}\d _·.-]{1,48}$/u.test(phase) ? phase : '步骤';
}

export function createSampler(job) {
  const start = performance.now();
  const samples = [], steps = [], events = [];
  let finished;
  const elapsed = () => round(performance.now() - start);
  function sample(phase, extra = {}) {
    if (finished) return;
    const { rss, heapUsed } = process.memoryUsage();
    const row = { atMs: elapsed(), phase: labelOf(phase), workerRssBytes: rss, workerHeapBytes: heapUsed };
    for (const key of fields) if (valid(extra?.[key])) row[key] = extra[key];
    samples.push(row);
  }
  sample('开始');
  const timer = setInterval(() => sample('定时'), 1000);
  timer.unref();
  function record(phase, durationMs) {
    if (!finished && valid(durationMs)) steps.push({ atMs: elapsed(), phase: labelOf(phase), durationMs: round(durationMs) });
  }
  async function time(phase, run) {
    const before = performance.now();
    try { return await run(); }
    finally { record(phase, performance.now() - before); sample(phase); }
  }
  function signal(scope, code) {
    if (!finished && Object.hasOwn(scopes, scope) && ['OOM', 'CRASH'].includes(code)) {
      events.push({ atMs: elapsed(), scope, code });
    }
  }
  async function report() {
    const { dir, ref } = await evidenceDir(job);
    const file = 'runtime.json';
    const evidence = [ref(file)];
    const rows = [];
    const values = key => samples.map(s => s[key]).filter(valid);
    for (const [scope, [name, keys]] of Object.entries(scopes)) {
      const errors = events.filter(e => e.scope === scope).map(e => name + '发生 ' + e.code + '（' + e.atMs + ' ms）');
      const metrics = [], details = [];
      for (const [key, label] of keys) {
        const mem = memorySummary(values(key));
        if (!mem) continue;
        metrics.push(metric(job, label + '峰值', mem.peak, 'MiB', key.replace('Bytes', 'MiB')),
          metric(job, label + '首尾变化', mem.delta, 'MiB'));
        details.push(label + ' ' + mem.count + ' 次，峰值 ' + mem.peak.toFixed(2) + ' MiB，' + memoryTrend(label, mem));
      }
      if (scope === 'browser') {
        for (const [key, label] of [['browserNodes', 'DOM 节点'], ['browserDocuments', '文档']]) {
          const counts = values(key);
          if (counts.length) metrics.push(metric(job, label + '峰值', Math.max(...counts), '个'));
        }
      }
      const id = 'PERF-' + scope.toUpperCase();
      if (!details.length && !errors.length) {
        if (scope === 'browser' && !job.pageTest && !metrics.length) continue;
        rows.push({ ruleId: id, title: name + '内存', group: '内存观察', status: 'UNTESTED',
          expected: '采集' + name + '本身的内存样本', actual: '没有来自' + name + '的独立内存指标，未作内存判断。', metrics, evidence });
        continue;
      }
      if (scope === 'service') details.push('采样反映该环境服务整体内存，包含并发负载，不能归因于单款游戏');
      details.push('内存变化不能单独判定泄漏');
      rows.push(measured(job, id, name + '内存与异常事件', '内存观察', '按进程分别记录样本、峰值及已确认的异常事件',
        details.join('。'), metrics, evidence, errors));
    }
    const phases = Object.groupBy(steps, step => step.phase);
    for (const [i, [label, group]] of Object.entries(phases).entries()) {
      const stats = distribution(group.map(step => step.durationMs));
      rows.push(measured(job, 'PERF-STEP-' + (i + 1), label + '耗时', '步骤耗时',
        '按同类步骤实测耗时，包含调用等待时间', stats.count + ' 次，P95 ' + stats.p95 + ' ms，最大 ' + stats.max + ' ms',
        latencyMetrics(job, label, stats, 'stepP95Ms'), evidence));
    }
    await writeFile(join(dir, file), JSON.stringify({ samples, steps, events, rows }, null, 2));
    return rows;
  }
  function finish() {
    if (!finished) {
      clearInterval(timer);
      sample('结束');
      finished = report();
    }
    return finished;
  }
  return { sample, record, time, signal, finish };
}
