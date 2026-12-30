import { test } from 'node:test';
import assert from 'node:assert/strict';
import { facts, monitor, observedRequest } from './network.mjs';
import { historyOrder, matchDetail, roundDigest } from './history.mjs';
import { wireMode } from './modes.mjs';
import { helpFrame } from './help.mjs';

const order = historyOrder({ roundId: '13-7300844433333031010', bet: 1000, award: 0, currency: 'BRL' });
const detail = { kind: '历史', status: 200, finished: 1, request: facts('oid=13-7300844433333031010', undefined, '13') };

test('规则页等待本步未完成的图片和字体，忽略常驻媒体并保留失败记录', async () => {
  let emit;
  const network = monitor({ on: cb => { emit = cb; } });
  network.attach({ sessionId: 'fixture' });
  function send(type, method = 'requestWillBeSent') {
    emit({ sessionId: 'fixture', method: 'Network.' + method, params: {
      requestId: type, type, request: { method: 'GET', url: 'https://test.invalid/' + type }
    } });
  }
  send('Script');
  network.begin('规则页');
  send('Media');
  assert.equal(network.loadingVisuals, false);
  send('Image');
  send('Font');
  assert.equal(network.loadingVisuals, true);
  send('Image', 'loadingFinished');
  assert.equal(network.loadingVisuals, true);
  send('Font', 'loadingFailed');
  assert.equal(network.loadingVisuals, false);
  assert.equal(network.errors.length, 1);
  let captured = 0;
  const frame = await helpFrame(network, () => {
    if (!captured++) {
      send('Image');
      send('Image', 'loadingFinished');
      return '未显示图标';
    }
    return '赔表图标完整';
  }, () => false);
  assert.equal(frame, '赔表图标完整');
  assert.equal(captured, 2);
});

test('脚本异常只记录类别和脚本位置，不向报告输出原始链接或堆栈文本', () => {
  let emit;
  const network = monitor({ on: handler => { emit = handler; } });
  network.attach({ sessionId: 'test' });
  emit({ method: 'Runtime.exceptionThrown', sessionId: 'test', params: { exceptionDetails: {
    exception: { className: 'TypeError', description: 'fixture-private' },
    stackTrace: { callFrames: [{ url: 'https://test.invalid/app.js?t=fixture-private', lineNumber: 0, columnNumber: 4 }] }
  } } });
  assert.match(network.errors[0], /TypeError app\.js #\w+:1:5/);
  assert.doesNotMatch(network.errors[0], /fixture-private|test.invalid/);
});

test('完整长列表、深层明细和后续盘面留在本地，模型只收必要样本', () => {
  const rows = Array.from({ length: 220 }, (_, i) => ({
    order_id: '13-' + (7300844433333031010n + BigInt(i)), symbols: [1, 2, 3], token: 'secret123'
  }));
  const data = { rows, more: Array(3000).fill({}), tail: [[[[[[[[[[{ roundId: '13-123' }]]]]]]]]]] };
  const response = facts(JSON.stringify(data), '历史', '13');
  assert.equal(response.orders.length, 221);
  assert.equal(response.rounds.length, 221);
  assert.equal(response.rounds.at(-1), roundDigest('13-123'));
  assert.equal(response.boards.length, 220);
  assert.doesNotMatch(JSON.stringify(response), /secret123|13-730084/);
  const brief = observedRequest({ ...detail, response });
  assert.equal(brief.response.roundCount, 221);
  assert.equal(brief.response.orderCount, 221);
  assert.equal(brief.response.boardCount, 220);
  assert.ok(brief.response.boards.length < response.boards.length);
  assert.ok(!JSON.stringify(brief).includes(order.id));
});

test('列表行已匹配仍须核实最后一条明细，同局续步合并，其他玩家与不完整应答不放行', () => {
  const same = { bid: '13-7300844433333031010_2' };
  const build = tail => facts(JSON.stringify({ steps: [...Array(3100).fill(same), tail] }), '历史', '13');
  const check = changes => matchDetail([order], order.id, [{ ...detail, ...changes }]);
  assert.equal(check({ response: build(same) }), order);
  for (const response of [build({ bid: '13-7300844433333031011' }), build({ bid: '14-7300844433333031010' }),
    facts('bid=13-123&bid=13-7300844433333031010'), facts('{"success":false}'), facts('{"code":403}'),
    facts('非结构化应答', '历史'), facts(' '.repeat(500001), '历史')]) {
    assert.equal(check({ response }), undefined);
  }
  for (const changes of [{ finished: undefined }, { failed: true }, { status: 503 }, { bodyMissing: true }]) {
    assert.equal(check(changes), undefined);
  }
});

function fixture() {
  let dispatch;
  const network = monitor({ on: listener => { dispatch = listener; } }, undefined, '13');
  network.attach({ sessionId: 'test', send: async () => ({ body: '{"success":true}' }) });
  function send(path, type, status, bytes) {
    const event = (method, params) => dispatch({ sessionId: 'test', method: 'Network.' + method,
      params: { requestId: 'id', type, ...params } });
    event('requestWillBeSent', { request: { method: 'GET', url: 'https://example.test' + path } });
    event('responseReceived', { response: { status } });
    event('loadingFinished', { encodedDataLength: bytes });
  }
  return { network, send };
}

test('同名查询字段不吞掉冲突局号，响应过大时保留缺口', async () => {
  const { network, send } = fixture();
  send('/history?round=13-7300844433333031010&round=13-456', 'Fetch', 200, 200);
  send('/history?round=13-7300844433333031010', 'Fetch', 200, 900000);
  const [conflict, missing] = await network.since(0);
  assert.equal(conflict.request.rounds.length, 2);
  assert.equal(missing.bodyMissing, true);
  assert.equal(matchDetail([order], order.id, [conflict]), undefined);
  assert.equal(matchDetail([order], order.id, [missing]), undefined);
});

test('长批次重复资源计次，晚到的历史页图片及异常仍留证，不冒充历史明细应答', () => {
  const { network, send } = fixture();
  for (let i = 0; i < 3100; i++) send('/icon.png?token=secret123&n=' + i, 'Image', 200, 210);
  network.begin('历史');
  send('/history/late.png', 'Image', 404, 0);
  const evidence = network.evidence;
  assert.equal(evidence.requests.length, 0);
  assert.equal(evidence.resourceCount, 3101);
  assert.equal(evidence.resources.length, 2);
  assert.equal(evidence.resources[0].count, 3100);
  assert.equal(evidence.resources[1].status, 404);
  assert.match(evidence.errors[0], /late\.png/);
  assert.doesNotMatch(JSON.stringify(evidence), /example\.test|secret123/);
});

test('CQ9 只用明文下注包核对玩法，握手和续步不充当付费证据，业务应答仍按白名单脱敏', async () => {
  const kind = 'CQ9 通信';
  const packet = { ID: 31, IsExtraBet: 0, ReelPay: 200, ReelSelected: [1, 0, 0, 0, 0], token: 'secret123' };
  const request = (payload, req = 2) => JSON.stringify({ req, vals: [1, payload] });
  const postData = request(JSON.stringify(packet));
  const body = JSON.stringify([{ evt: 1, vals: [1, 100] }, { res: 2, err: 200,
    vals: [1, JSON.stringify({ ID: 131, symbols: [4, 5, 6], win: 3, token: 'secret123' })] }]);
  let dispatch;
  const network = monitor({ on: listener => { dispatch = listener; } });
  network.attach({ sessionId: 'test', send: async () => ({ body }) });
  const send = (method, params) => dispatch({ sessionId: 'test', method: 'Network.' + method,
    params: { requestId: 'id', type: 'Fetch', ...params } });
  send('requestWillBeSent', { request: { method: 'POST', url: 'https://example.test/cq9/', postData } });
  send('responseReceived', { response: { status: 200 } });
  send('loadingFinished', { encodedDataLength: body.length });
  const [call] = await network.since(0);
  assert.equal(call.request.values.req, 2);
  assert.equal(call.request.values.ID, 31);
  assert.equal(call.request.values.ReelPay, '200');
  assert.ok(wireMode({ id: 'ReelSelected=10000' }, [call]));
  assert.ok(!wireMode({ id: 'ReelSelected=01000' }, [call]));
  assert.ok(call.response.cq9Reply && !call.response.error);
  assert.deepEqual(call.response.boards[0].symbols, [4, 5, 6]);
  assert.equal(call.response.values.win, '3');
  assert.doesNotMatch(JSON.stringify(network.evidence), /example\.test|secret123|vals/);
  for (const raw of [request(JSON.stringify(packet), 1), request(JSON.stringify({ ...packet, ID: 32 })),
    request('opaque-payload'), request('{invalid'), request(packet)]) {
    assert.equal(facts(raw, kind).values.ReelSelected, undefined);
  }
  assert.equal(facts(postData, '其他').values.ReelSelected, undefined);
});
