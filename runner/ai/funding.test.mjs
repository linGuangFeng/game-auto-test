import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskError } from './codex.mjs';
import { fund } from './funding.mjs';

const order = { id: 'fixture-order', before: 2000, amount: 3000 };
const detail = { operator_order_no: order.id, player_id: 'fixture-player', amount: order.amount };
const receipt = { operator_recharge_order_no: order.id, balance: 5000 };
const lookup = ['query_order', { order_no: order.id, order_type: 'payin' }];
const pay = ['balancePayin', { operator_order_no: order.id, amount: order.amount }];
const uncertain = error => error instanceof TaskError && !error.rejected && !error.message.includes('fixture');
const refused = error => error instanceof TaskError && error.rejected === true;
const lost = async () => { throw new Error('fixture connection lost'); };

// 仅模拟平台转账和测试回调，记录每次请求，确保核账永远只读。
function fixture(single = false) {
  const calls = [];
  const context = {
    environment: single ? 'local' : 'innertest', userId: detail.player_id, playerId: '12345',
    wallet: single ? 'http://localhost:8090/test/getBalance/7/0?failProb=0' : undefined,
    incrUrl: single ? 'http://localhost:8090/test/incrBalance/7/25?failProb=0' : undefined,
    async call(path, body) {
      calls.push([path, body]);
      return path === 'balancePayin' ? receipt : detail;
    },
    async request(url, method, body) {
      calls.push([url.href, method, body]);
      return { data: { balance_amount: 5000 } };
    },
    async balance() { calls.push('balance'); return 5000; }
  };
  return { calls, context };
}

test('转账钱包按千分单位补差，回执与复查余额精确相符才成功', async () => {
  const { context, calls } = fixture();
  assert.equal(await fund(context, order), 5000);
  assert.deepEqual(calls, [pay, 'balance']);
  context.balance = async () => 5001;
  await assert.rejects(fund(context, order), uncertain);
  context.balance = lost;
  await assert.rejects(fund(context, order), uncertain);
});

test('转入超时只查询原订单，校验商户用户标识、订单号和原金额，不重复转入', async () => {
  const { context, calls } = fixture();
  const call = context.call;
  context.call = async (...args) => {
    const reply = await call(...args);
    return args[0] === 'balancePayin' ? lost() : reply;
  };
  assert.equal(await fund(context, order), 5000);
  assert.deepEqual(calls, [pay, lookup, 'balance']);
  calls.length = 0;
  assert.equal(await fund(context, { ...order, queryOnly: true }), 5000);
  assert.deepEqual(calls, [lookup, 'balance']);
  for (const mismatch of [{ player_id: context.playerId }, { operator_order_no: 'other' }, { amount: 3001 }]) {
    context.call = async () => ({ ...detail, ...mismatch });
    await assert.rejects(fund(context, { ...order, queryOnly: true }), uncertain);
  }
  context.call = lost;
  await assert.rejects(fund(context, order), uncertain);
});

test('转账钱包明确拒绝才解除补款等待，回执不匹配只查原单', async () => {
  const { context, calls } = fixture();
  context.call = async path => {
    calls.push(path);
    return path === 'balancePayin' ? { ...receipt, operator_recharge_order_no: 'other' } : null;
  };
  await assert.rejects(fund(context, order), uncertain);
  assert.deepEqual(calls, ['balancePayin', 'query_order']);
  context.call = async () => { throw Object.assign(new TaskError('fixture'), { rejected: true }); };
  await assert.rejects(fund(context, order), refused);
  await assert.rejects(fund(context, { ...order, queryOnly: true }), uncertain);
});

test('本地单一钱包仅向已核实的同一测试商户补差，不附带下注', async () => {
  const { context, calls } = fixture(true);
  assert.equal(await fund(context, order), 5000);
  assert.deepEqual(calls, [[context.incrUrl, 'POST', { UseID: detail.player_id, UpdateCredit: 3000, Bet: 0 }], 'balance']);
  calls.length = 0;
  for (const change of [{ environment: 'innertest' }, { incrUrl: undefined },
    { incrUrl: context.incrUrl.replace('/7/', '/8/') }, { incrUrl: context.incrUrl.replace('localhost', 'example.invalid') }]) {
    await assert.rejects(fund({ ...context, ...change }, order), refused);
  }
  assert.deepEqual(calls, []);
});

function innerWallet() {
  const { calls, context } = fixture();
  context.wallet = 'https://api.pgf-nm2nd.com/test/getBalance/7/0?failProb=0';
  context.incrUrl = 'https://api.pgf-nm2nd.com/test/incrBalance/7/25?failProb=0.0&rtp=98.5';
  return { calls, context };
}

test('内测单一钱包按已有地址补差一次，断流和核账只复查原钱包', async () => {
  const { context, calls } = innerWallet();
  assert.equal(await fund(context, order), 5000);
  assert.deepEqual(calls, [[context.incrUrl, 'POST', { UseID: detail.player_id, UpdateCredit: 3000, Bet: 0 }], 'balance']);
  calls.length = 0;
  context.request = async () => { calls.push('credit'); return lost(); };
  assert.equal(await fund(context, order), 5000);
  assert.equal(await fund(context, { ...order, queryOnly: true }), 5000);
  assert.deepEqual(calls, ['credit', 'balance', 'balance']);
});

test('内测单一钱包未核实测试域、商户、协议、端口或回调参数时禁止补款', async () => {
  const { context, calls } = innerWallet();
  const { wallet, incrUrl } = context;
  for (const [from, to] of [['https:', 'http:'], ['.com/', '.com:8443/'], ['api.', 'other.'],
    ['https://', 'https://user@'], ['/test/', '/other/'], ['failProb=0', 'failProb=1']]) {
    await assert.rejects(fund({ ...context, wallet: wallet.replace(from, to), incrUrl: incrUrl.replace(from, to) }, order), refused);
  }
  for (const change of [{ environment: 'local' }, { incrUrl: undefined },
    { wallet: wallet.replace('/7/', '/8/') }, { incrUrl: incrUrl.replace('incrBalance', 'getBalance') },
    { wallet: wallet + '&other=1' }, { incrUrl: incrUrl + '#other' }, { incrUrl: incrUrl.replace('0.0', '0.01') }]) {
    await assert.rejects(fund({ ...context, ...change }, order), refused);
  }
  assert.deepEqual(calls, []);
});

test('单一钱包断流后只读余额，未到精确目标时不接受也不重发', async () => {
  const { context, calls } = fixture(true);
  context.request = async () => { calls.push('credit'); return lost(); };
  assert.equal(await fund(context, order), 5000);
  assert.deepEqual(calls, ['credit', 'balance']);
  calls.length = 0;
  const query = { ...order, queryOnly: true };
  assert.equal(await fund({ ...context, incrUrl: undefined }, query), 5000);
  assert.deepEqual(calls, ['balance']);
  for (const after of [2000, 4999, 5001]) {
    await assert.rejects(fund({ ...context, balance: async () => after }, query), uncertain);
  }
  assert.deepEqual(calls, ['balance']);
  for (const error of [-1000, 3014]) {
    await assert.rejects(fund({ ...context, request: async () => ({ error }) }, order), refused);
  }
  await assert.rejects(fund({ ...context, request: async () => ({ data: { balance_amount: 0 } }) }, order), uncertain);
});

test('不发送非正差额、非安全整数或超长订单号，已保存订单异常不解除占用', async () => {
  const { context, calls } = fixture();
  for (const change of [{ amount: 0 }, { amount: -1 }, { amount: 0.1 }, { before: -1 },
    { before: Number.MAX_SAFE_INTEGER }, { id: 'x'.repeat(33) }]) {
    await assert.rejects(fund(context, { ...order, ...change }), refused);
    await assert.rejects(fund(context, { ...order, ...change, queryOnly: true }), uncertain);
  }
  assert.deepEqual(calls, []);
});
