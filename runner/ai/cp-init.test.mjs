import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeCpPage } from './cp-init.mjs';

// 只模拟无头页面自行发出的请求，任何网络调用、点击和请求重放均不在模拟接口内。
async function probe({ auth = true, path, post, headers, url, status = 200, reply, redirect, unrelated, failed, cached } = {}) {
  const link = new URL('https://h5.example.test/index.html?gid=37&ai=prefix_9&t=fixture&token=fixture');
  const api = url ?? 'https://api.example.test' + (path ?? (auth ? '/cp/api/v1/auth/verify' : '/cp/config/initialData'));
  const raw = reply ?? (auth ? { code: 200, data: { token: 'mockSession', player: { id: 9 } } }
    : { code: 0, msg: 'success', data: { currency: 'TEST' } });
  const calls = [];
  let listener;
  const launch = async cwd => ({
    on: fn => { listener = fn; },
    command: async (method, params) => {
      calls.push([method, params.background, cwd]);
      return { browserContextId: 'new', targetId: 'tab' };
    },
    attach: async () => ({
      sessionId: 'page',
      send: async (method, params) => {
        calls.push([method, params.url ?? params.requestId]);
        if (method === 'Page.navigate') {
          const emit = (event, data) => listener({ sessionId: 'page', method: 'Network.' + event, params: { requestId: 'one', ...data } });
          emit('requestWillBeSent', { documentURL: link.href, request: { method: 'POST', url: api, headers,
            postData: post ?? (auth ? 'gid=37&t=fixture' : 'gid=37&ai=prefix_9') } });
          if (redirect) emit('requestWillBeSent', { redirectResponse: {}, request: { method: 'GET', url: api } });
          emit('responseReceived', { requestId: unrelated ? 'other' : 'one', response: { url: api, status, fromDiskCache: cached } });
          emit(failed ? 'loadingFailed' : 'loadingFinished');
          return {};
        }
        const body = typeof raw === 'string' ? raw : JSON.stringify(raw);
        return { body: auth ? body : Buffer.from(body).toString('base64'), base64Encoded: !auth };
      }
    }),
    close: async () => { calls.push(['close']); }
  });
  try {
    return await initializeCpPage(link, { apiType: auth ? 'V2_AUTH' : 'V2_SSR', playerId: '9', cwd: 'isolated',
      target: address => assert.equal(address.origin, 'https://api.example.test'), stopped: () => true }, launch);
  } finally {
    assert.deepEqual(calls.slice(0, 3), [
      ['Target.createBrowserContext', undefined, 'isolated'], ['Target.createTarget', true, 'isolated'], ['Page.navigate', link.href]
    ]);
    assert.deepEqual(calls.at(-1), ['close']);
    if (calls.length > 4) assert.deepEqual(calls.slice(3, -1), [['Network.getResponseBody', 'one']]);
  }
}

test('CP V2 按原始页面实际 API 核验两种 AUTH 路径与 SSR，无需改写 H5 域名', async () => {
  const auth = await probe();
  assert.match(auth, /auth\/verify/);
  assert.doesNotMatch(auth, /fixture|mockSession|example/);
  assert.match(await probe({ path: '/cp/api/v1/auth/session', post: 'gid=37', headers: { 'Web-Token': 'fixture' } }), /auth\/session/);
  assert.match(await probe({ auth: false }), /initialData/);
});

test('错环境、路径、游戏、会话、玩家、回执及非成功包装均不能作为初始化证据', async () => {
  for (const options of [
    { url: 'https://other.invalid/cp/api/v1/auth/verify' }, { path: '/cp/api/v1/name/config' },
    { post: 'gid=38&t=fixture' }, { post: 'gid=37&t=old' }, { post: 'gid=37' },
    { auth: false, post: 'gid=37&ai=other' }, { auth: false, post: 'gid=37&ai=prefix_9&token=old' },
    { redirect: true }, { cached: true }, { status: 403 }, { failed: true }, { unrelated: true },
    { reply: { code: 200, data: { token: 'mockSession', player: { id: 10 } } } },
    { reply: { code: 400, data: { token: 'mockSession', player: { id: 9 } } } },
    { reply: 'fixture not JSON' }, { auth: false, reply: { code: 1, data: { currency: 'TEST' } } },
    { auth: false, reply: { code: 0, data: [] } },
    { auth: false, reply: { code: 0, data: { game_info: { gid: 38 } } } }
  ]) await assert.rejects(probe(options), error => {
    assert.doesNotMatch(error.message, /example|invalid|fixture|mockSession/);
    return true;
  });
});
