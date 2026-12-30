import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { benchmark, createSampler, summarize } from './index.mjs';
import { mixedProbe } from './mixed.mjs';
import { distribution, memorySummary, memoryTrend } from './sampler.mjs';
import { replay } from '../replay/index.mjs';

const MiB = 1024 * 1024;
async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'perf-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('尾部耗时按最近秩统计，保留孤立的高延迟', () => {
  assert.equal(distribution([]), null);
  const stats = distribution([600, ...Array(19).fill(1)]);
  assert.deepEqual(stats, { count: 20, mean: 30.95, p50: 1, p95: 1, p99: 600, max: 600 });
});

test('三窗口低点按显示精度判断，单点、平台和回落不判持续上涨', () => {
  assert.equal(memorySummary([]), null);
  assert.deepEqual(memorySummary([MiB]).lows, []);
  assert.equal(memorySummary([1, 2, 2, 3, 2, 5].map(n => n * MiB)).rising, false);
  assert.equal(memorySummary([1, 2, 2, 3, 1, 5].map(n => n * MiB)).rising, false);
  const summary = memorySummary([1.05, 2, 1.0601, 3, 1.0602, 4].map(n => Math.round(n * MiB)));
  assert.equal(summary.rising, true);
  assert.ok(memoryTrend('堆', summary).includes(summary.lows.join(' → ')));
});

test('执行器、页面、服务端观测分离，超限来源、异常与耗时证据可追溯', async t => {
  const workDir = await workspace(t);
  const s = createSampler({ workDir, pageTest: true,
    performance: { source: '单元测试', limits: { browserHeapMiB: 2, stepP95Ms: 10 } } });
  s.sample('下注', { browserHeapBytes: 3 * MiB, browserNodes: 25, serviceHeapBytes: 4 * MiB, url: '忽略此字段' });
  s.signal('service', 'OOM');
  s.signal('browser', '未确认');
  s.record('下注', 11);
  s.record('历史', 10);
  await assert.rejects(s.time('检查', () => Promise.reject(new Error('中断'))), /中断/);
  const rows = await s.finish();
  assert.equal(await s.finish(), rows);
  const find = id => rows.find(r => r.ruleId === 'PERF-' + id);
  assert.equal(find('WORKER').status, 'PASS');
  assert.match(find('WORKER').actual, /未判定性能是否达标/);
  assert.equal(find('BROWSER').status, 'FAIL');
  assert.match(find('BROWSER').actual, /单元测试/);
  assert.equal(find('BROWSER').metrics[0].limit, 2);
  assert.equal(find('SERVICE').status, 'FAIL');
  assert.match(find('SERVICE').actual, /OOM/);
  assert.equal(find('STEP-1').status, 'FAIL');
  assert.equal(find('STEP-2').status, 'PASS');
  assert.equal(find('STEP-3').title, '检查耗时');
  const raw = await readFile(join(workDir, rows[0].evidence[0]), 'utf8');
  assert.doesNotMatch(raw, /忽略此字段|未确认/);
  assert.equal(JSON.parse(raw).events.length, 1);
});

test('DOM 计数不能代替页面内存，执行器样本不能代替服务端', async t => {
  const s = createSampler({ workDir: await workspace(t), pageTest: true });
  s.sample('首页', { browserNodes: 13, browserDocuments: 1 });
  const rows = await s.finish();
  assert.equal(rows.find(r => r.ruleId === 'PERF-BROWSER').status, 'UNTESTED');
  assert.equal(rows.find(r => r.ruleId === 'PERF-SERVICE').status, 'UNTESTED');
});

test('Java 计时可复核，缺批次或返回异常时不产生通过结果', () => {
  const job = { game: { id: '1' }, performance: { limits: { generationP95Ms: 2, evaluationP95Ms: 1 } } };
  const text = ['RUN\t24\t1\t1\t21\t10000000',
    'ROUND\t普通\t0\t7\t100\t80\t2000001\t1000000',
    'WINDOW\t普通\t0\t1048576\t524288\ttrue\t100\t0',
    'ERROR\t免费\t500\tIllegalArgumentException'].join('\n');
  const { rows, details } = summarize(job, { cases: ['普通', '免费', '缺失'] }, text, []);
  assert.equal(details[0].generation.p95, 2.000001);
  assert.equal(details[0].evaluation.p95, 1);
  assert.equal(details[0].afterGc.peak, 0.5);
  assert.deepEqual(rows.map(r => r.status), ['FAIL', 'BLOCKED', 'BLOCKED']);
  assert.match(rows[0].actual, /目标 100，实际 80/);
  assert.match(rows[1].actual, /IllegalArgumentException/);
  const combined = summarize(job, { cases: ['普通'], combined: true }, text, []);
  assert.equal(combined.details[0].evaluation, null);
  assert.ok(!combined.rows[0].metrics.some(m => m.name.includes('复算')));
});

test('不适用款与未接入款分开，离线回放保留 CQ9 128 筛选', async () => {
  for (const source of ['缓存', '种子回放']) {
    const rows = await benchmark({ game: { vendor: 'CP', id: '0', source } });
    assert.equal(rows[0].status, 'NA');
  }
  assert.equal((await benchmark({ game: { vendor: 'BG', id: '0', source: '实时生成' } }))[0].status, 'UNTESTED');
  assert.deepEqual(await replay({ game: { vendor: 'CQ9', id: '7300039', originId: '128' } }), []);
});

test('混合来源按实际 import 和调用识别独立零奖，忽略注释、字符串与歧义', () => {
  const pkg = 'import com.hd.pg.appapi.business.vo.cpgame.';
  const imports = pkg + 'sample.SampleRoundUtil;';
  const call = 'SampleRoundUtil::independentLoss';
  const probe = mixedProbe({}, imports + ' foo(' + call + ');');
  assert.equal(probe.folder, 'sample');
  assert.match(probe.source, /SampleRoundUtil\.independentLoss\(1\.0,1\)/);
  assert.equal(mixedProbe({}, imports + ' // ' + call), undefined);
  assert.equal(mixedProbe({}, imports + ' "' + call + '"'), undefined);
  assert.equal(mixedProbe({}, imports + pkg + 'other.*; foo(' + call + ');'), undefined);
  const gen = pkg + 'sample.AnyIndependentLossGenerator; var generator = new AnyIndependentLossGenerator();';
  assert.equal(mixedProbe({}, gen + ' other.generate(r);'), undefined);
  assert.equal(mixedProbe({}, gen + ' generator.generate(r);').combined, false);
});

test('共享批次核对基类实际入口并使用共享业务号，未知或失配时不生成驱动', () => {
  const handler = 'class Test extends CpGameBaseV2ApiHandler { Test(){super(CpGameEnum.SAMPLE,false);} ' +
    'protected boolean generateOrdinaryZero() { return true; } }';
  const base = 'import com.hd.pg.appapi.business.vo.cpgame.batch.CpBatchRoundUtil;' +
    'CpBatchRoundUtil.independentLoss(cpGameId(),dto.getCs(),dto.getMl());';
  assert.equal(mixedProbe({ shareGameId: '1' }, handler, ''), undefined);
  assert.equal(mixedProbe({ shareGameId: '1L,2' }, handler, base), undefined);
  assert.match(mixedProbe({ id: '2', shareGameId: '1' }, handler, base).source, /independentLoss\(1L,1\.0,1\)/);
});
