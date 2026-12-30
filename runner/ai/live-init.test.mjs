import test from 'node:test';
import assert from 'node:assert/strict';
import { live } from './live.mjs';

function setup(t, game, url, initialize) {
  const env = { GAME_TEST_PLAYER: 'fixture', GAME_TEST_CURRENCY: 'BRL', GAME_TEST_OPERATOR_TOKEN: 'fixtureOperator' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  t.mock.method(globalThis, 'fetch', async (raw, options) => {
    const path = new URL(raw).pathname;
    const data = {
      '/api/web/user_session': { user_id: env.GAME_TEST_PLAYER, player_id: 9, token: 'mockSession', is_new: false },
      '/api/web/game_url': { url }, '/api/web/balance': { balance: 0 },
      '/api/web/query_rtp': { user_id: env.GAME_TEST_PLAYER, rtp: null }, '/api/web/query_welfare_pool': { val: 0 }
    }[path];
    return Response.json(data ? { data, status: 0 } : initialize(path, options));
  });
  return async () => (await live({ game, environment: 'local' }, { mapped: true }, () => {})).results;
}

for (const ssr of [true, false]) {
  const initProtocol = ssr ? 'V1_SSR' : 'V1_AUTH';
  test('旧版 CP ' + initProtocol + ' 按原厂号初始化和重进，保持表单及包装独立', async t => {
    const game = { vendor: 'CP', originId: '37', urlVer: 'v1', apiType: 'V1', initProtocol };
    const token = ssr ? 'fixture_37' : 'fixture';
    const url = 'http://localhost/' + (ssr ? '' : '37/') + 'index.html?t=' + token + '&token=' + token;
    const calls = [];
    const run = setup(t, game, url, (path, options) => {
      calls.push([path, options.method, Object.fromEntries(options.body)]);
      return ssr ? { code: 0, result: 0, data: { currency: 'BRL' } } : { code: 200, data: { token: 'mockGame' } };
    });
    const results = await run();
    assert.ok(results.every(row => row.status === 'PASS'));
    assert.doesNotMatch(JSON.stringify(results), /mock|fixture|localhost/);
    const call = [ssr ? '/config/initialData' : '/api/v1/auth/verify', 'POST', { gid: '37', [ssr ? 'token' : 't']: token }];
    assert.deepEqual(calls, [call, call]);
    game.originId = '73';
    assert.equal((await run()).find(r => r.ruleId === 'LIVE-URL').status, 'FAIL');
    assert.equal(calls.length, 2);
  });
}

test('BG 普通命令使用票据头，RPC init 单独绑票据与应答编号，零余额有效', async t => {
  const game = { vendor: 'BG', originId: 'Fixture' };
  const api = 'http://localhost/bg/api/Fixture/9/mockToken';
  const calls = [];
  let mismatch = false;
  const run = setup(t, game, 'http://localhost/?api=' + api + '&l=en&token=mockToken', (path, options) => {
    const body = JSON.parse(options.body);
    calls.push({ path, body, token: options.headers.token });
    if (body.command) return { balance: 0 };
    return { id: mismatch ? 'unrelated' : body.id, jsonrpc: '2.0', result: { balance: 0,
      config: { bet_limits: [1], freebets_limits: [1], default_bet: 1 } } };
  });
  assert.ok((await run()).every(row => row.status === 'PASS'));
  assert.deepEqual(calls[0], { path: new URL(api).pathname, body: { command: 'init' }, token: 'mockToken' });
  game.initProtocol = 'JSON_RPC';
  const results = await run();
  assert.ok(results.every(row => row.status === 'PASS'));
  assert.doesNotMatch(JSON.stringify(results), /mockToken|localhost/);
  assert.deepEqual(calls[2].body, { jsonrpc: '2.0', id: calls[2].body.id, method: 'init', params: { token: 'mockToken' } });
  assert.notEqual(calls[2].body.id, calls[3].body.id);
  mismatch = true;
  assert.equal((await run()).find(row => row.ruleId === 'LIVE-INIT').status, 'BLOCKED');
});
