import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { selectModel, TaskError } from './codex.mjs';
import { shouldStop } from './stop.mjs';

// 模拟模型目录和 exec 的 JSONL 流，不启动真实 CLI。
async function cli(t, action = 'test', interruptible = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'codex-fixture-'));
  const path = process.env.PATH;
  const stopFile = interruptible ? join(cwd, 'stop') : undefined;
  const activity = [];
  let child;
  t.after(() => {
    process.env.PATH = path;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    assert.equal(dirname(cwd), tmpdir());
    rmSync(cwd, { recursive: true, force: true });
  });
  process.env.PATH = cwd;
  writeFileSync(join(cwd, process.platform === 'win32' ? 'codex.exe' : 'codex'), '');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const send = event => child.stdout.write(JSON.stringify(event) + '\n');
  const close = code => {
    child.exitCode = code;
    child.stdout.end();
    child.emit('close', code);
  };
  t.mock.method(childProcess, 'spawn', (_, args) => {
    child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, kill: () => close(1)
    });
    if (args.includes('app-server')) queueMicrotask(() => {
      send({ id: 1, result: {} });
      send({ id: 2, result: { data: [{ model: 'fixture', supportedReasoningEfforts: ['high'] }] } });
    });
    return child;
  });
  syncBuiltinESMExports();
  const ask = await selectModel(cwd, { model: 'fixture', effort: 'high', action, stopFile,
    onActivity: (...args) => activity.push(...args) });
  return { ask: stop => ask('fixture', {}, [], stop), send, close, end: () => child.stdout.end(), activity, stopFile };
}

test('长时间静默与多次重连都不强停，模型恢复后只上报活动类别', async t => {
  const { ask, send, close, activity } = await cli(t);
  const result = ask();
  send({ type: 'item.completed', item: { type: 'error', message: 'Code Mode is unavailable because code-mode host is disabled.' } });
  send({ type: 'turn.started' });
  send({ type: 'error', message: 'Reconnecting... 1/5 private' });
  t.mock.timers.tick(3 * 60 * 60 * 1000);
  send({ type: 'error', message: 'Reconnecting... 2/5 private' });
  send({ type: 'item.completed', item: { type: 'reasoning', text: 'private' } });
  send({ type: 'item.completed', item: { type: 'agent_message', text: '{"ok":true}' } });
  send({ type: 'turn.completed' });
  close(0);
  assert.deepEqual(await result, { ok: true });
  assert.deepEqual(activity, ['working', 'network', 'network', 'working', 'working', 'working']);
});

test('明确断流终态和重连中失败退出标记网络异常，原始信息不外传', async t => {
  const { ask, send, close, activity } = await cli(t);
  const network = e => e instanceof TaskError && e.network === true && !e.message.includes('private');
  const first = ask();
  send({ type: 'turn.failed', error: { message: 'stream disconnected before completion: private' } });
  await assert.rejects(first, network);
  const second = ask();
  send({ type: 'error', message: 'Reconnecting... 1/5 private' });
  close(1);
  await assert.rejects(second, network);
  assert.deepEqual(activity, ['network', 'network']);
});

test('恢复后普通失败、登录失败或越权工具均不按网络错误重试', async t => {
  const { ask, send, close } = await cli(t);
  const ordinary = e => e instanceof TaskError && !e.network && !e.message.includes('private');
  const first = ask();
  send({ type: 'error', message: 'Reconnecting... 1/5' });
  send({ type: 'item.started', item: { type: 'reasoning', text: 'Reconnecting... private' } });
  close(1);
  await assert.rejects(first, ordinary);
  const second = ask();
  send({ type: 'error', message: 'Reconnecting... 1/5' });
  send({ type: 'turn.failed', error: { message: '401 Unauthorized private' } });
  await assert.rejects(second, ordinary);
  const third = ask();
  send({ type: 'item.started', item: { type: 'command_execution', command: 'private' } });
  await assert.rejects(third, ordinary);
});

test('用户仍能中断长任务', async t => {
  const { ask, stopFile } = await cli(t, 'test', true);
  const result = ask();
  writeFileSync(stopFile, 'stop');
  t.mock.timers.tick(1000);
  await assert.rejects(result, /用户已中断/);
});

test('维护中断只读分析，但等待原局和核账；手动中断优先', async t => {
  const { ask, stopFile, send, close } = await cli(t, 'test', true);
  const job = { stopFile };
  const active = () => shouldStop(job, true);
  const round = ask(active);
  writeFileSync(stopFile, 'maintenance');
  t.mock.timers.tick(1000);
  assert.equal(shouldStop({ stopFile, reconcile: true }), false);
  send({ type: 'item.completed', item: { type: 'agent_message', text: '{"ok":true}' } });
  send({ type: 'turn.completed' });
  close(0);
  assert.deepEqual(await round, { ok: true });
  const analysis = ask();
  t.mock.timers.tick(1000);
  await assert.rejects(analysis, /中断/);
  const interrupted = ask(active);
  writeFileSync(stopFile, 'stop');
  t.mock.timers.tick(1000);
  assert.equal(shouldStop({ stopFile, reconcile: true }), true);
  await assert.rejects(interrupted, /用户已中断/);
});

for (const reason of ['输出已关闭', '回合已完成']) {
  test('模型' + reason + '但进程不退出时结束等待，保留安全恢复信号', async t => {
    const { ask, send, end } = await cli(t);
    const result = ask();
    send({ type: 'turn.started' });
    t.mock.timers.tick(3 * 60 * 60 * 1000);
    if (reason === '输出已关闭') end();
    else send({ type: 'turn.completed' });
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(60_000);
    await assert.rejects(result, e => e instanceof TaskError && e.timedOut && !e.network && /未退出/.test(e.message));
  });
}

test('短诊断单独限时，不误报网络故障', async t => {
  const { ask } = await cli(t, 'inspect');
  const result = ask();
  t.mock.timers.tick(60_000);
  await assert.rejects(result, e => e instanceof TaskError && e.timedOut && !e.network);
});
