import { TaskError } from './codex.mjs';

const rejected = message => Object.assign(new TaskError(message), { rejected: true });
const unknown = () => new TaskError('原补款与钱包尚未核清，保留原玩家和订单，禁止重复转入。');

async function transfer({ call, userId }, { id, amount, queryOnly }, expected) {
  if (!queryOnly) {
    let receipt;
    try {
      receipt = await call('balancePayin', { operator_order_no: id, amount });
    } catch (error) {
      if (error.rejected) throw rejected('测试商户不支持余额转入，未补款。');
    }
    if (receipt?.operator_recharge_order_no === id && receipt.balance === expected) return;
  }
  // query_order 只按商户和订单查询，返回值 player_id 对应 BalanceDetailVo.userId。
  let detail;
  try {
    detail = await call('query_order', { order_no: id, order_type: 'payin' });
  } catch {
    throw unknown();
  }
  if (detail?.operator_order_no !== id || detail.player_id !== userId || detail.amount !== amount) throw unknown();
}

function testWallet(url, environment) {
  if (environment === 'local') {
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:' && url.port === '8090';
  }
  return environment === 'innertest' && url.origin === 'https://api.pgf-nm2nd.com' &&
    !url.username && !url.password && !url.hash && /^\?failProb=0(?:\.0+)?(?:&rtp=\d+(?:\.\d+)?)?$/.test(url.search);
}

async function creditSingle({ request, environment, wallet, incrUrl, userId }, amount, expected) {
  // 两个地址必须来自同一测试服务和商户，不通过替换查询地址推导写入地址。
  const read = URL.parse(wallet), write = URL.parse(incrUrl);
  const operator = read?.pathname.match(/^\/test\/getBalance\/(\d+)\/\d+$/)?.[1];
  if (!operator || !write || read.origin !== write.origin || !testWallet(read, environment) || !testWallet(write, environment) ||
      write.pathname.match(/^\/test\/incrBalance\/(\d+)\/\d+$/)?.[1] !== operator) {
    throw rejected('未核实同环境同商户的测试钱包回调，未补款。');
  }
  let receipt;
  try {
    receipt = await request(write, 'POST', { UseID: userId, UpdateCredit: amount, Bet: 0 });
  } catch {
    // WebTestController 没有订单号。断流后只读原钱包，绝不重发非幂等回调。
    return;
  }
  if (receipt?.error === -1000 || receipt?.error === 3014) throw rejected('测试钱包拒绝补款，未写入。');
  if (receipt?.error != null || receipt?.data?.balance_amount !== expected) throw unknown();
}

export async function fund(context, order) {
  const { before, amount, id, queryOnly } = order;
  const expected = before + amount;
  if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(amount) || amount <= 0 ||
      !Number.isSafeInteger(expected) || typeof id !== 'string' || !id || id.length > 32) {
    throw queryOnly ? unknown() : rejected('测试补款金额或订单号无效，未发起补款。');
  }
  if (context.wallet) {
    if (!queryOnly) await creditSingle(context, amount, expected);
  } else {
    await transfer(context, order, expected);
  }
  try {
    if (await context.balance() === expected) return expected;
  } catch {
    // 余额查询失败不能视为补款被拒绝。
  }
  throw unknown();
}
