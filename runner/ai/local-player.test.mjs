import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { live } from './live.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cq9-local-player-'));
  const env = {
    GAME_TEST_OPERATOR_TOKEN: 'fixture_operator', GAME_TEST_AUTO_PLAYER: '1', GAME_TEST_PLAYER: '',
    GAME_TEST_CURRENCY: '', GAME_TEST_LOCAL_EXTERNAL_PORT: '19090', GAME_TEST_LOCAL_PLAYER_DIR: join(root, 'pool'),
    GAME_TEST_LOCAL_DEV_PROFILE: join(root, 'unused.properties')
  };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    assert.equal(dirname(root), tmpdir());
    rmSync(root, { recursive: true, force: true });
  });

  const players = new Map(), sessions = [];
  let failBalance, maintenance;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    const { user_id } = body;
    const success = data => Response.json({ status: 0, data });
    switch (new URL(url).pathname) {
      case '/api/web/user_session': {
        sessions.push(body);
        const is_new = !players.has(user_id);
        if (is_new) players.set(user_id, { id: 101 + players.size, balance: body.init_amount });
        return success({ user_id, player_id: players.get(user_id).id, token: 'fixture_token', is_new });
      }
      case '/api/web/balance':
        if (maintenance) writeFileSync(maintenance, 'maintenance');
        return failBalance ? Response.json({ status: 1 }) : success({ balance: players.get(user_id).balance });
      case '/api/web/query_rtp': return success({ user_id, rtp: null });
      case '/api/web/query_welfare_pool': return success({ val: 0 });
      // 取链处结束，不进入浏览器或下注。
      case '/api/web/game_url': return Response.json({ status: 1 });
      default: throw new Error('意外调用');
    }
  });
  const readMerchant = async () => ({ currency: 'BRL', balanceUrl: '' });
  async function execute(seed, unavailable = false, pause = false) {
    process.env.GAME_TEST_PLAYER = seed;
    failBalance = unavailable;
    const workDir = join(root, seed);
    mkdirSync(workDir, { recursive: true });
    maintenance = pause && join(workDir, 'stop');
    const job = { workDir, stopFile: maintenance, environment: 'local', pageTest: true, playLimits: { maxSpend: 50000 },
      game: { vendor: 'CQ9', id: '7300042', originId: '24' } };
    const run = await live(job, { mapped: true }, () => {}, root, undefined, undefined, readMerchant);
    const gate = run.results.find(row => row.ruleId === 'LIVE-GATE');
    assert.equal(gate?.status, 'BLOCKED');
    assert.match(gate.actual, unavailable ? /\/api\/web\/balance/ : /\/api\/web\/game_url/);
    assert.doesNotMatch(JSON.stringify(run.results), /fixture_/);
    const session = run.results.find(row => row.ruleId === 'LIVE-SESSION');
    assert.equal(session?.status, 'PASS');
    return { session, release: run.release, uncertain: run.uncertain };
  }
  function verify(expected) {
    assert.deepEqual(sessions.map(s => s.user_id), expected);
    const funded = new Set();
    for (const body of sessions) {
      assert.equal(body.currency, 'BRL');
      if (funded.has(body.user_id)) {
        assert.ok(!('init_amount' in body) && !('init_amount_order_no' in body));
      } else {
        assert.equal(body.init_amount, 50000);
        assert.match(body.init_amount_order_no, /^[a-f0-9]{32}$/);
        funded.add(body.user_id);
      }
    }
  }
  return { execute, verify, players };
}

test('维护期间新玩家初始入账结果不明时保留待核状态', async t => {
  const { execute, verify } = fixture(t);
  const result = await execute('initial', true, true);
  assert.equal(result.uncertain, true);
  assert.equal(result.release, undefined);
  verify(['initial']);
});

test('本地自动创建后保留占用，写入检查点归还后才可跨任务复用', async t => {
  const { execute, verify } = fixture(t);
  const first = await execute('first');
  assert.equal(first.session.playerId, '101');
  assert.equal(first.session.newPlayer, true);
  const parallel = await execute('second');
  assert.equal(parallel.session.playerId, '102');
  first.release?.();
  const reused = await execute('third');
  assert.equal(reused.session.playerId, '101');
  assert.equal(reused.session.newPlayer, false);
  verify(['first', 'second', 'first']);
  parallel.release?.();
  reused.release?.();
});

test('旧玩家余额为零时另建玩家，不给旧玩家重复初始化资金', async t => {
  const { execute, verify, players } = fixture(t);
  const first = await execute('empty');
  first.release?.();
  players.get('empty').balance = 0;
  const next = await execute('replacement');
  assert.equal(next.session.playerId, '102');
  assert.equal(next.session.newPlayer, true);
  verify(['empty', 'empty', 'replacement']);
  next.release?.();
});

test('原任务恢复时发现所占玩家余额为零，使用新编号避开原创建记录', async t => {
  const { execute, verify, players } = fixture(t);
  await execute('same', true);
  players.get('same').balance = 0;
  const next = await execute('same');
  assert.equal(next.session.playerId, '102');
  assert.equal(next.session.newPlayer, true);
  assert.equal(players.size, 2);
  verify(['same', 'same', [...players.keys()][1]]);
  next.release?.();
});

test('余额失败仍记录玩家 ID 并保留占用，原任务恢复时不重复初始化', async t => {
  const { execute, verify } = fixture(t);
  const failed = await execute('original', true);
  assert.equal(failed.session.playerId, '101');
  assert.equal(failed.session.newPlayer, true);
  assert.equal(failed.release, undefined);
  const other = await execute('other');
  assert.equal(other.session.playerId, '102');
  const resumed = await execute('original');
  assert.equal(resumed.session.playerId, '101');
  assert.equal(resumed.session.newPlayer, false);
  verify(['original', 'other', 'original']);
  other.release?.();
  resumed.release?.();
});
