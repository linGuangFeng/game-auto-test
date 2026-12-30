import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { acquirePlayer } from './players.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cq9-players-'));
  t.after(() => {
    assert.equal(dirname(root), tmpdir());
    rmSync(root, { recursive: true, force: true });
  });
  return { root, operator: 'fixture-merchant', currency: 'BRL', owner: 'fixture-owner', gameId: '7300041', createId: 'first' };
}

test('保留已建账号，优先同款，再跨款复用，仅无可用账号时新建', t => {
  const options = fixture(t);
  const first = acquirePlayer(options);
  assert.equal(first.fresh, true);
  const other = { ...options, gameId: '7300042', createId: 'second' };
  const second = acquirePlayer(other);
  assert.equal(second.id, 'second');
  first.release();
  second.release();
  const same = acquirePlayer({ ...other, owner: 'next', createId: 'unused' });
  assert.equal(same.id, 'second');
  assert.equal(same.fresh, false);
  const cross = acquirePlayer({ ...other, owner: 'third', createId: 'unused' });
  assert.equal(cross.id, 'first');
  assert.equal(cross.fresh, false);
  same.release();
  cross.release();
  const excluded = acquirePlayer({ ...options, createId: 'third', exclude: ['first', 'second'] });
  assert.equal(excluded.id, 'third');
  assert.equal(excluded.fresh, true);
  assert.equal(acquirePlayer({ ...options, owner: 'fourth', exclude: ['second'] }).id, 'first');
});

test('续测认回原占用，旧执行器迟到或重复释放都不能解锁新占用', t => {
  const options = fixture(t);
  const old = acquirePlayer(options);
  const free = acquirePlayer({ ...options, owner: 'another', createId: 'second' });
  free.release();
  const resumed = acquirePlayer({ ...options, createId: 'unused' });
  assert.equal(resumed.id, old.id);
  assert.equal(resumed.fresh, false);
  old.release();
  const next = acquirePlayer({ ...options, owner: 'next', createId: 'unused' });
  assert.equal(next.id, 'second');
  resumed.release();
  const current = acquirePlayer({ ...options, owner: 'current', createId: 'unused' });
  assert.equal(current.id, old.id);
  resumed.release();
  assert.equal(acquirePlayer({ ...options, owner: 'last', createId: 'third' }).id, 'third');
});

test('已有页面进度时只认同任务同款的有效占用，不新建或改用空闲玩家', t => {
  const options = fixture(t);
  const resume = { ...options, resume: true, createId: 'unused' };
  assert.equal(acquirePlayer(resume), null);
  const original = acquirePlayer(options);
  acquirePlayer({ ...options, owner: 'another', createId: 'spare' }).release();
  assert.equal(acquirePlayer({ ...resume, owner: 'another' }), null);
  assert.equal(acquirePlayer({ ...resume, gameId: '7300042' }), null);
  const restored = acquirePlayer(resume);
  assert.equal(restored.id, original.id);
  assert.equal(restored.fresh, false);
  restored.release();
  assert.equal(acquirePlayer(resume), null);
});

test('商户和币种隔离，私有文件只保存专用玩家编号', t => {
  const options = fixture(t);
  assert.throws(() => acquirePlayer({ ...options, root: 'relative' }), /绝对路径/);
  const initial = acquirePlayer(options);
  const [pool] = readdirSync(options.root);
  const [folder] = readdirSync(join(options.root, pool));
  const [file] = readdirSync(join(options.root, pool, folder));
  const path = join(options.root, pool, folder, file);
  assert.ok(!path.includes(options.operator) && !path.includes(options.owner));
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { id: initial.id });
  initial.release();
  assert.equal(acquirePlayer({ ...options, operator: 'other', createId: 'merchant2' }).id, 'merchant2');
  assert.equal(acquirePlayer({ ...options, currency: 'USD', createId: 'dollars' }).id, 'dollars');
  assert.equal(acquirePlayer({ ...options, currency: 'brl', createId: 'unused' }).id, initial.id);
});

test('多进程争用同一空闲账号仅一方成功，异常退出后仍仅原任务可取回', async t => {
  const options = fixture(t);
  acquirePlayer(options).release();
  const program = `import { acquirePlayer } from ${JSON.stringify(new URL('./players.mjs', import.meta.url).href)};
    process.stdout.write(acquirePlayer(JSON.parse(process.argv[1])).id);`;
  const tasks = Array.from({ length: 5 }, (_, i) => ({ ...options, owner: 'task-' + i, createId: 'new-' + i }));
  const run = promisify(execFile);
  const ids = await Promise.all(tasks.map(async task => {
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', program, JSON.stringify(task)],
      { cwd: options.root, windowsHide: true });
    return stdout;
  }));
  assert.equal(new Set(ids).size, tasks.length);
  assert.ok(ids.includes('first'));
  assert.equal(acquirePlayer({ ...options, createId: 'after' }).id, 'after');
  for (const [index, task] of tasks.entries()) {
    assert.equal(acquirePlayer({ ...task, createId: 'unused' }).id, ids[index]);
  }
});
