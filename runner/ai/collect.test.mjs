import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { repairSnapshot } from './repair.mjs';
import { testScope } from '../catalog/checks.mjs';
import { runner } from '../../admin/lib/runtime.mjs';

test('补测某种触发的免费局只开放对应入口，关闭页面后不会触发登录', () => {
  for (const kind of ['BUY', 'EXTRA']) {
    const ids = ['PAGE-' + kind + '-FREE'];
    assert.deepEqual(testScope([], ids).pageActions, [kind]);
    assert.equal(testScope([], ids, false).offlineOnly, true);
  }
});

test('只补服务端内存，执行器不加载模型、回放、登录或操作页面，只读本次监控样本', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const workDir = mkdtempSync(join(tmpdir(), 'service-only-'));
  const file = join(workDir, 'metrics.json');
  const original = process.env.GAME_TEST_INNERTEST_METRICS_FILE;
  process.env.GAME_TEST_INNERTEST_METRICS_FILE = file;
  const write = () => writeFileSync(file, JSON.stringify({
    environment: 'innertest', timestampMs: Date.now(), serviceHeapBytes: 5 * 1024 ** 2
  }));
  const timer = setInterval(write, 150);
  t.after(() => {
    clearInterval(timer);
    if (original) process.env.GAME_TEST_INNERTEST_METRICS_FILE = original;
    else delete process.env.GAME_TEST_INNERTEST_METRICS_FILE;
    rmSync(workDir, { recursive: true });
  });
  const log = [];
  const result = await runner(root, { ...testScope([], ['PERF-SERVICE']), workDir,
    environment: 'innertest', action: 'test', rules: [], pageTest: true, game: { vendor: 'CP', id: '321' } },
  event => log.push(event));
  assert.deepEqual(result.results.map(r => r.ruleId), ['PERF-SERVICE']);
  assert.equal(result.results[0].status, 'PASS');
  assert.equal(result.results[0].metrics[0].value, 5);
  assert.ok(!log.some(r => ['analysis','live','page'].includes(r.stage)));
});

test('局部复测恢复分析时保留异常、核账、分组与准备结果，不纳入无关成功项', async t => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const workDir = mkdtempSync(join(tmpdir(), 'resume-probes-'));
  const path = process.env.PATH;
  t.after(() => {
    process.env.PATH = path;
    rmSync(workDir, { recursive: true });
  });
  process.env.PATH = workDir;
  const game = { id: '321', vendor: 'CP', originId: '123' };
  const probes = [
    ['PAGE-BOARD', 'PASS'], ['PAGE-SPIN', 'PASS'], ['LIVE-RECONCILE', 'PASS'],
    ['PAGE-RESOURCE', 'FAIL'], ['PAGE-RESOURCE', 'FAIL'], ['PAGE-HALT', 'BLOCKED'],
    ['PERF-JAVA-SETUP', 'BLOCKED'], ['PERF-JAVA-NORMAL', 'PASS'], ['LIVE-URL', 'PASS']
  ].map(([ruleId, status]) => ({ ruleId, status, evidence: ['记录'] }));
  writeFileSync(join(workDir, 'checked-steps.json'), JSON.stringify({
    gameId: game.id, environment: 'local', snapshot: repairSnapshot({ files: [] }), probes
  }));
  const result = await runner(root, { ...testScope([], ['PAGE-BOARD', 'PERF-GENERATION']),
    workDir, action: 'test', resumeFrom: 'analysis', environment: 'local', game, rules: [], pageTest: true,
    sourceRoot: workDir, casesRoot: join(root, 'cases'), rulesRoot: join(root, 'rules') }, () => {});
  assert.deepEqual(result.results.map(r => r.ruleId), probes.slice(0, -1).map(r => r.ruleId));
  assert.equal(result.results[4].ref, 'PAGE-RESOURCE#2');
});
