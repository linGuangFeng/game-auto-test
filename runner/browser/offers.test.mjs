import { test } from 'node:test';
import assert from 'node:assert/strict';
import { facts, monitor } from './network.mjs';
import { matchesOffer, quoteReader } from './offers.mjs';

const game = { vendor: 'CP', originId: '999', apiType: 'V2_SSR', handler: 'Example.java', aiPre: 'demo_' };
const handler = {
  kind: '业务', path: game.handler,
  text: `private static final int BUY_TYPE = 8;
public Long getBetScore(Long gameId, GameSpinDto dto, CfgGame cfgGame) {
  if (purchase(dto)) {
    amount = Math.multiplyExact(normalBet, price(cfgGame));
  }
  return amount;
}
private int price(CfgGame cfgGame) {
  JSONObject gameInfo = gameConfig(cfgGame).getJSONObject("game_info");
  Integer configured = gameInfo == null ? null : gameInfo.getInt("buy_free_multiplier");
  if (configured != null && configured > 0) return configured;
  return Rules.BUY_RATE;
}
private boolean purchase(GameSpinDto dto) {
  Integer type = dto.getOtherParams().getInt("type");
  if (type == null) type = dto.getOtherParams().getInt("bet_type");
  if (type != BUY_TYPE) throw new InvalidActionException();
  checkChoice(dto);
  return true;
}
private int checkChoice(GameSpinDto dto) {
  Integer type = dto.getOtherParams().getInt("game_type");
  if (type == null || type != 1 && type != 6) throw new InvalidActionException();
  return type;
}`
};
const rules = { kind: '业务', path: 'rules/Rules.java', text: 'public static final int BUY_RATE = 25;' };
const scope = { game, modeSources: [handler, rules], ai: 'demo_3' };
const endpoint = '/cp/config/initialData';
const form = 'gid=999&ai=demo_3&token=do-not-save';
const response = value => ({ code: 0, result: 0, data: { game_info: { gid: 999, buy_free_multiplier: value } } });

test('SSR 按本款已合并的运营商倍率定价，相同费用的两种购买要求同一条请求的类型和分支同时匹配', () => {
  const reader = quoteReader(scope);
  assert.equal(reader.requiresQuote, true);
  assert.equal(reader.forRequest(endpoint, 'gid=120&ai=demo_3'), undefined);
  assert.equal(reader.forRequest(endpoint, 'gid=999&ai=wrong'), undefined);
  assert.equal(reader.forRequest(endpoint, 'gid=999&ai=demo_4'), undefined);
  assert.equal(reader.forRequest(endpoint, form, new URLSearchParams('gid=120')), undefined);
  assert.equal(reader.forRequest(endpoint, form, new URLSearchParams('ai=demo_4')), undefined);
  assert.equal(quoteReader({ ...scope, ai: 'demo_x' }).forRequest(endpoint, 'gid=999&ai=demo_x'), undefined);
  assert.equal(quoteReader({ ...scope, ai: null }).forRequest(endpoint, form), undefined);
  const quote = reader.forRequest(endpoint, form);
  const entries = quote(response(72));
  assert.deepEqual(reader.forRequest(endpoint, 'gid=999', new URLSearchParams('ai=demo_3'))(response(72)), entries);
  assert.deepEqual(entries.map(entry => [entry.id, entry.ratio]), [['type=8&game_type=1', 72], ['type=8&game_type=6', 72]]);
  assert.equal(quote(response())[1].ratio, 25);
  assert.deepEqual(quote(response('not-a-price')), []);
  assert.deepEqual(quote({ ...response(80), code: 3 }), []);
  assert.deepEqual(quote({ ...response(80), data: { game_info: { gid: 42 } } }), []);
  assert.deepEqual(quoteReader({ ...scope, modeSources: [handler] }).forRequest(endpoint, form)(response()), []);
  assert.ok(matchesOffer(entries[0], facts('type=8&game_type=1').values));
  assert.ok(matchesOffer(entries[1], facts('bet_type=8&game_type=6').values));
  for (const body of ['type=8', 'game_type=1', 'type=8&game_type=6', 'type=2&game_type=1', 'type=8&bet_type=1&game_type=1']) {
    assert.ok(!matchesOffer(entries[0], facts(body).values));
  }
});

test('只有当前游戏的初始化应答参加报价，网络存档不包含原文、请求地址或凭证', async () => {
  let dispatch;
  const network = monitor({ on: listener => { dispatch = listener; } }, undefined, '42', scope);
  network.attach({ sessionId: 'sim', send: async () => ({ body: JSON.stringify(response(95)) }) });
  const emit = (method, params) => dispatch({ sessionId: 'sim', method: 'Network.' + method, params: { requestId: 'id', ...params } });
  emit('requestWillBeSent', { request: { method: 'POST', url: 'https://example.test' + endpoint, postData: form } });
  emit('responseReceived', { type: 'Fetch', response: { status: 200, mimeType: 'application/json' } });
  emit('loadingFinished', { encodedDataLength: 246 });
  const [call] = await network.since(0);
  assert.ok(network.requiresQuote);
  assert.deepEqual(call.response.offers.map(entry => entry.ratio), [95, 95]);
  assert.doesNotMatch(JSON.stringify(network.evidence), /example\.test|do-not-save|private static|demo_3/);
});

test('AUTH 只将实际 buy 数组与已识别的购买合同对照，BG 由本款初始化提取多档', () => {
  const declared = [4, 5].map(id => ({ id: 'bm=' + id, rule: '扣款合同', ratio: 50 }));
  const auth = quoteReader({ game: { ...game, apiType: 'V2_AUTH' }, declared });
  const quote = auth.forRequest('/cp/api/v1/example/config', form);
  assert.deepEqual(quote({ code: 200, data: { buy: [30, 60] } }).map(m => [m.id, m.ratio]), [['bm=4', 30], ['bm=5', 60]]);
  assert.deepEqual(quote({ code: 200, data: { buy: [30] } }), []);
  assert.equal(quoteReader({ game: { ...game, apiType: 'V2_AUTH' } }).forRequest('/cp/api/v1/example/config', form), undefined);
  const bg = quoteReader({ game: { vendor: 'BG', originId: 'Sample' } });
  const prices = bg.forRequest('/bg/api/Sample/42/abc')({ options: { feature_options: {
    feature_multipliers: { base_bet: 4, bonus_buy: { 1: 60, 2: 100 } }, disabled_features: []
  } } });
  assert.deepEqual(prices.map(m => m.ratio), [15, 25]);
  assert.equal(bg.forRequest('/bg/api/Other/42/abc'), undefined);
});

test('AUTH 按对象中的 bm 键匹配购买倍率，不依赖键顺序或连续编号', () => {
  const declared = [8, 2, 6, 1].map(id => ({ id: 'bm=' + id, rule: '扣款合同', kind: 'BUY' }));
  const reader = quoteReader({ game: { ...game, apiType: 'V2_AUTH' }, declared });
  const quote = reader.forRequest('/cp/api/v1/example/config-v2', form);
  const prices = { 1: 50, 2: 65, 6: 80, 8: 70 };
  const entries = quote({ code: 200, data: { buy: prices } });
  assert.deepEqual(entries.map(m => [m.id, m.ratio]), [['bm=8', 70], ['bm=2', 65], ['bm=6', 80], ['bm=1', 50]]);
  assert.deepEqual(quote({ code: 500, data: { buy: prices } }), []);
  for (const buy of [null, { 1: 50 }, { ...prices, 4: 11 }, { 1: 50, 2: 65, 6: 80, 7: 70 },
    { ...prices, 2: 0 }, { ...prices, 2: '65' }]) assert.deepEqual(quote({ code: 200, data: { buy } }), []);
});
