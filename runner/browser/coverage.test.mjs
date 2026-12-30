import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pagePlan, allowed, beginClick, confirmNavigation } from './plan.mjs';
import { facts, monitor } from './network.mjs';
import { availableMode, coverageBudget, modes, observeMode, validateMode, wireMode } from './modes.mjs';
import { verifiedOffers } from '../ai/gameplay.mjs';
import { historyOrder, matchDetail, roundDigest, settledOrder } from './history.mjs';

const playLimits = { maxRounds: 100, maxHistory: 200, maxSpend: 100000 };

test('非付费步骤中断不产生未决注单，仍核对钱包。原局免费续步保留首次付款', async () => {
  const state = { paid: 0, spent: 0 };
  for (const action of ['ENTER', 'MENU', 'HISTORY', 'DETAIL', 'NEXT', 'BACK', 'EXTRA_ON', 'OPEN_BUY']) {
    beginClick(state, { action }, 0, 0, undefined, 'before.png');
    assert.equal(state.navigation.action, action);
    assert.ok(!state.active && !state.pending);
    await confirmNavigation(state, async () => 0);
    assert.ok(!state.navigation && !state.uncertain);
  }
  const payment = beginClick(state, { action: 'BUY' }, 5000, 3500, undefined, 'buy.png');
  beginClick(state, { action: 'CHOICE' }, 1500, 0, undefined, 'choice.png');
  assert.equal(state.active.payment, payment);
  assert.equal(state.pending.action, 'CHOICE');
  assert.equal(state.spent, 3500);
  assert.equal(state.paid, 1);
  const mismatch = {};
  beginClick(mismatch, { action: 'BACK' }, 2500, 0);
  await assert.rejects(confirmNavigation(mismatch, async () => 2300), /钱包发生变化/);
  assert.equal(mismatch.uncertain, true);
});

test('长局和历史不按固定步数截断，手动额度与补测范围仍受约束', () => {
  const plan = pagePlan({ playLimits });
  const state = { paid: 99, done: ['SPIN'] };
  assert.ok(!('maxSteps' in plan));
  assert.ok(!('maxSteps' in pagePlan({ playLimits: { automatic: true } })));
  assert.ok(allowed(plan, state, '游戏', 1, 1000).includes('SPIN'));
  for (const [left, funds] of [[0, 1000], [1, 0]]) {
    assert.ok(!allowed(plan, state, '游戏', left, funds).includes('SPIN'));
  }
  const offer = pagePlan({ playLimits, pageActions: ['BUY'] });
  const choices = allowed(offer, { paid: 0, done: [] }, '游戏', 1, 1000);
  assert.ok(choices.includes('BUY') && !choices.includes('EXTRA') && !choices.includes('SPIN'));
  for (const job of [{ probeIds: ['PAGE-HISTORY'] }, { rules: [{ group: '历史与对账' }] }]) {
    const check = pagePlan({ playLimits, pageActions: [], ...job });
    assert.ok(check.history);
    assert.deepEqual(check.payments, []);
    const history = allowed(check, state, '历史', 1, 1000);
    assert.ok(history.includes('DETAIL') && history.includes('CLOSE_MENU'));
    assert.ok(!history.some(action => ['SPIN', 'BUY', 'EXTRA'].includes(action)));
  }
  assert.deepEqual(pagePlan({ playLimits }, true).payments, []);
  const readOnly = pagePlan({ playLimits, pageActions: [], probeIds: ['PAGE-RESOURCE'] });
  assert.deepEqual(allowed(readOnly, state, '游戏', 1, 1000), ['WAIT', 'STOP', 'DONE']);
});

test('从本款实际初始化报价提取多档和停用项，必须同时确认费用与请求层级', () => {
  const options = { feature_options: { feature_multipliers: {
    base_bet: 10, bonus_buy: { 0: 1000, 1: 800, 2: 2400, 3: 8000 }, bonus_chance: 15
  }, disabled_features: ['bonus_chance'] } };
  const { offers } = facts(JSON.stringify({ options }), '初始化');
  assert.deepEqual(offers.map(entry => entry.ratio), [100, 80, 240, 800]);
  const previous = [];
  for (const entry of offers) {
    const view = { action: 'BUY', variant: entry.id, basePrice: '0.1' };
    const confirm = level => [{ request: facts(JSON.stringify({
      options: { purchased_feature: 'bonus_buy', purchased_feature_level: level }
    })) }];
    assert.equal(validateMode(offers, view, previous, entry.ratio * 100), entry);
    assert.throws(() => validateMode(offers, view, previous, entry.ratio * 100 + 1));
    assert.ok(wireMode(entry, confirm(+entry.level)));
    assert.ok(!wireMode(entry, confirm(+entry.level + 1)));
    assert.ok(!wireMode(entry, confirm(undefined)));
    previous.push('BUY/' + entry.id);
    assert.throws(() => validateMode(offers, view, previous, entry.ratio * 100));
  }
  const another = { feature_options: { feature_multipliers: { bonus_buy: 10000, bonus_chance: 150 }, disabled_features: [] } };
  const source = [{ kind: '初始化模板', text: JSON.stringify({ options: another }) }];
  assert.deepEqual(coverageBudget(modes({ vendor: 'BG', originId: 'unknown' }, source), 2000), { rounds: 3, cost: 205000 });
});

test('无法从初始化取得分档时，只采信本款明确的扣款分支', () => {
  const game = { vendor: 'CP', handler: 'example.java' };
  const java = ['private int buyType(GameSpinDto dto) { return dto.getOtherParams().getInt("type"); }',
    'public Long getBetScore(Long id, GameSpinDto dto, CfgGame cfg) {',
    '  int multiple = switch (buyType(dto)) {',
    '    case 4 -> 80; case 5 -> 110; // case 3 -> 90;',
    '    default -> 1;', '  };', '}'].join('\n');
  const source = [{ kind: '业务', path: game.handler, text: java }];
  const entries = modes(game, source);
  assert.deepEqual(entries.map(e => [e.id, e.ratio]), [['type=4', 80], ['type=5', 110]]);
  assert.ok(wireMode(entries[1], [{ request: facts('type=5') }]));
  assert.deepEqual(modes({ ...game, handler: 'other.java' }, source), []);
});

test('按付费方法引用的规则类取常量，购买与加押核对各自的实际请求标识', () => {
  const game = { handler: 'example.java' };
  const source = text => ({ kind: '业务', path: game.handler, text });
  const buy = source(['private int requestedBetType(GameSpinDto dto) {',
    '  return dto.getOtherParams().getInt("bet_type");', '}',
    'private boolean isFeatureBuy(GameSpinDto dto) {',
    '  return requestedBetType(dto) == SampleRules.BET_TYPE_BUY;', '}',
    'public Long getBetScore(Long id, GameSpinDto dto, CfgGame cfg) {',
    '  return isFeatureBuy(dto) ? Math.multiplyExact(baseBet, SampleRules.BUY_FREE_MULTIPLE) : baseBet;', '}'].join('\n'));
  const constants = { kind: '业务', path: 'SampleRules.java', text: 'int BET_TYPE_BUY = 6, BUY_FREE_MULTIPLE = 40;' };
  const [entry] = modes(game, [buy, constants]);
  assert.equal(entry.ratio, 40);
  assert.ok(wireMode(entry, [{ request: facts('bet_type=6') }]));
  assert.deepEqual(modes(game, [buy, { ...constants, path: 'OtherRules.java' }]), []);
  const direct = source(['request.getBigDecimal("ReelPay"); request.getBigDecimal("IsExtraBet");',
    'public Long getBetScore(Long id, GameSpinDto dto, CfgGame cfg) {',
    '  if (!GameFbEnum.mustReward(dto.getFb()) && Integer.valueOf(1).equals(dto.getAb())) {',
    '    return CoreUtils.mulRatio(base.multiply(new BigDecimal("1.25")));', '  }',
    '  return Math.multiplyExact(CoreUtils.mulRatio(base), 80L);', '}'].join('\n'));
  const [purchase, extra] = modes(game, [direct]);
  assert.ok(wireMode(purchase, [{ request: facts('ReelPay=15&IsExtraBet=0') }]));
  assert.ok(wireMode(extra, [{ request: facts('ReelPay=0&IsExtraBet=1') }]));
  for (const item of [purchase, extra]) assert.ok(!wireMode(item, [{ request: facts('ReelPay=15&IsExtraBet=1') }]));
});

test('同一随机入口可以在预算内继续抽样，缺少回执或已覆盖全部结果时停止', () => {
  const protocol = readFileSync(new URL('../../rules/cp-selftest.md', import.meta.url), 'utf8');
  for (const [field, outcomes, request, price, branch, result, variants] of [
    ['fsn', ['10', '13', '16'], 'getInt("bm", 0)', 'case 1->50;case 2->65;case 3->80;case 4->70;',
      'case 1->10;case 2->13;case 3->16;', 'data.put("fsn",e.freeCount());', [['bm=1', 50], ['bm=4', 70]]],
    ['sc', ['3', '4', '5'], 'getInt("bet_type", 1)', 'case 3->BigDecimal.valueOf(70);case 7->BigDecimal.valueOf(175);',
      'case 7->{int point=random.nextInt(10);yield point<5?3:point<9?4:5;}', 'data.put("sc",evaluation.scatterCount());',
      [['bet_type=3', 70], ['bet_type=7', 175]]]
  ]) {
    const sources = [request, price, branch, result].map((text, i) => ({
      id: 'F' + i, kind: '业务', path: 'Sample' + i + '.java', text
    }));
    const additional = sources.slice(1).map(file => ({ fileId: file.id, quote: file.text }));
    const proposals = variants.map(([id, ratio], i) => ({ kind: 'BUY', id, ratio, name: i ? '随机' : '固定',
      fileId: 'F0', quote: request, additional, field: i ? field : '', outcomes: i ? outcomes : [] }));
    const { entries, missing } = verifiedOffers(proposals, sources, ['BUY']);
    assert.deepEqual(missing, []);
    const random = entries.find(entry => entry.name === '随机');
    assert.ok(protocol.includes(outcomes.join('、')));
    assert.deepEqual(random.outcomes, outcomes);
    assert.equal(coverageBudget(entries, 1000).rounds, entries.length + 3);
    assert.deepEqual(coverageBudget(entries, 1000, false), {
      rounds: entries.length + 2, cost: 1000 * (entries[0].ratio + random.ratio * outcomes.length)
    });
    const key = random.kind + '/' + random.id;
    const observed = { [key]: [] }, previous = [];
    for (const value of [outcomes[0], outcomes[0], ...outcomes]) {
      const view = { action: random.kind, variant: random.id, basePrice: '1' };
      assert.equal(validateMode(entries, view, previous, random.ratio * 1000, observed), random);
      const response = facts(JSON.stringify({ [field]: +value }));
      assert.equal(observeMode(random, [{ request: facts(entries[0].id), response }]), undefined);
      assert.equal(observeMode(random, [{ request: facts(random.id), response }]), value);
      previous.push(key);
      assert.ok(!availableMode(random, previous, observed));
      assert.throws(() => validateMode(entries, view, previous, random.ratio * 1000, observed, true));
      observed[key].push(value);
    }
    assert.ok(!availableMode(random, previous, observed));
  }
});

test('历史按本轮根单匹配，旧玩家的其他局、冲突应答和查询失败不能验收', async () => {
  const round = '331-7300844433333031010';
  const checked = historyOrder({ roundId: round, bet: 1000, award: 1000, currency: 'BRL' });
  assert.equal(roundDigest(round + '_3'), checked.id);
  assert.notEqual(roundDigest('331-7300844433333031011'), checked.id);
  assert.equal(facts('{"seq_no":1,"oid":7300844433333031010,"rid":2,"grid":"123"}').rounds, undefined);
  assert.equal(facts('bid=' + round, '历史', '332').rounds, undefined);
  assert.deepEqual(facts('bid=' + round, '历史', '331').rounds, [checked.id]);
  assert.ok(!JSON.stringify(checked).includes(round));
  const request = facts('oid=' + round + '_2');
  const detail = { kind: '历史', request, finished: 1, status: 200 };
  assert.equal(matchDetail([checked], checked.id, [detail]), checked);
  assert.equal(matchDetail([checked], undefined, [detail]), checked);
  assert.equal(matchDetail([checked], undefined, [{ ...detail, status: 500 }]), undefined);
  assert.equal(matchDetail([checked], undefined, []), undefined);
  assert.equal(matchDetail([checked], roundDigest('331-123'), [detail]), undefined);
  assert.equal(matchDetail([checked], undefined, [{ ...detail, response: facts('bid=331-234') }]), undefined);
  const payment = { at: 100, before: 2000, cost: 1000 };
  const lookup = async () => { throw Error('计账延迟'); };
  assert.equal(await settledOrder({ payment }, lookup), undefined);
  assert.equal((await settledOrder({ payment, orders: [checked.id] }, lookup)).id, checked.id);
  assert.equal(await settledOrder({ payment, orders: [checked.id] }, async () => ({ roundId: '331-987' })), undefined);
});

test('资源指纹区分域名，忽略同一资源的不同查询参数', () => {
  let send;
  const network = monitor({ on: listener => { send = listener; } });
  network.attach({ sessionId: 'page' });
  for (const url of ['https://one.test/img.png?v=1', 'https://one.test/img.png?v=2', 'https://two.test/img.png']) {
    const dispatch = (method, params) => send({ method: 'Network.' + method, sessionId: 'page', params: { requestId: url, ...params } });
    dispatch('requestWillBeSent', { request: { url, method: 'GET' } });
    dispatch('responseReceived', { type: 'Image', response: { status: 404 } });
  }
  assert.equal(network.errors.length, 2);
  assert.ok(network.errors.every(line => !line.includes('https://')));
});
