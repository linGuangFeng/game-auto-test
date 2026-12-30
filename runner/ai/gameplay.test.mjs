import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planGameplay, verifiedOffers } from './gameplay.mjs';
import { prepareBalance, confirmFunding } from './page-state.mjs';
import { live } from './live.mjs';
import { targets, observeGoals, settleGoals, trackProgress, skipTarget } from '../browser/targets.mjs';

const code = 'if (getInt("bm") == 2) return base * 30;\nreturn spin();';
const sources = [{ id: 'F1', text: code, kind: '业务', path: 'NewGame.java' }];
const buy = { kind: 'BUY', id: 'bm=2', name: '购买', ratio: 30, field: '', outcomes: [],
  fileId: 'F1', quote: code.split('\n')[0], additional: [] };
const round = { kind: 'SPIN', variant: '', name: '普通', test: 'ROUND', expect: '取得盘面',
  fileId: 'F1', quote: 'return spin();' };

test('同一流程按本款原文规划，新游戏无 Demo 也能逐入口生成目标，局部补测不扩围', async () => {
  for (const vendor of ['CP', 'BG', 'CQ9']) {
    const source = JSON.stringify({ game: { vendor, originId: 'new' }, sources });
    const ask = async (prompt, schema) => {
      assert.ok(prompt.includes(source) && schema.properties.offers);
      return { goals: [round, { ...round, kind: 'BUY', variant: 'bm=2', name: '开箱', test: 'CHOICE' }],
        offers: [buy], unresolved: [] };
    };
    const plan = await planGameplay(ask, source, ['BUY'], [], {}, []);
    assert.deepEqual(plan.entries.map(e => e.id), ['bm=2']);
    assert.deepEqual(plan.goals.map(g => g.name), ['开箱']);
    assert.equal(plan.goals[0].evidence, 'NewGame.java:2');
    assert.deepEqual(plan.missing, []);
    const wrong = async () => ({ offers: [], goals: [{ ...round, quote: 'return unrelated();' }], unresolved: [] });
    await assert.rejects(planGameplay(wrong, source, ['SPIN'], [], {}, []), /未进行付费/);
  }
});

test('数组型玩法保留前导零，只有补全字段、取值和费用的同款引用后才进入清单', async () => {
  const lines = ['input.getJSONArray("ReelSelected");', 'values.equals(List.of(0, 0, 1, 0, 0))', 'return base * 30;'];
  const source = JSON.stringify({ game: { vendor: 'CQ9' }, sources: [{ ...sources[0], text: lines.join('\n') }] });
  const item = { ...buy, id: '[0,0,1,0,0]', quote: lines[1] };
  const goal = { ...round, kind: 'BUY', variant: '00100', quote: lines[1] };
  let count = 0;
  const ask = async (_, schema) => {
    count++;
    if (schema.properties.goals) return { goals: [goal], offers: [item], unresolved: [] };
    return { offers: [{ ...item, id: 'ReelSelected=00100', additional: [lines[0], lines[2]].map(quote => ({ fileId: 'F1', quote })) }] };
  };
  const plan = await planGameplay(ask, source, ['BUY'], [], {}, []);
  assert.equal(count, 2);
  assert.equal(plan.goals[0].variant, 'ReelSelected=00100');
  assert.equal(plan.entries[0].id, plan.goals[0].variant);
  assert.equal(plan.entries[0].evidence.length, 3);
});

test('费用、业务原文、请求字段不匹配时不认可模型新增入口', () => {
  for (const changes of [{ ratio: 99 }, { id: 'bm=9' }, { fileId: 'F2' }, { quote: 'unrelated' }]) {
    const { entries, missing } = verifiedOffers([{ ...buy, ...changes }], sources, ['BUY']);
    assert.equal(entries.length, 0);
    assert.equal(missing.length, 1);
  }
  assert.equal(verifiedOffers([buy], [{ ...sources[0], kind: 'Demo' }], ['BUY']).entries.length, 0);
});

test('先轮转所有未试入口再补分支，同价入口、自然与购买、点击与实际命中独立统计', () => {
  const entries = ['one', 'two'].map(id => ({ kind: 'BUY', id, ratio: 20, name: id }));
  const goals = [
    { id: 'G1', kind: 'BUY', variant: 'one', test: 'CHOICE' },
    { id: 'G2', kind: 'BUY', variant: 'one', test: 'BRANCH' },
    { id: 'G3', kind: 'BUY', variant: 'two', test: 'FREE' },
    { id: 'G4', kind: 'SPIN', variant: '', test: 'FREE' }
  ];
  const state = { automatic: true, done: ['SPIN', 'BUY'], variants: ['BUY/one'], gameplay: { goals } };
  const queue = () => targets(state, ['SPIN', 'BUY'], entries, Infinity);
  assert.equal(queue()[0].id, 'two');
  skipTarget(state, queue()[0], '确认未开放');
  const current = { kind: 'BUY', variant: 'one', choice: { id: 'G1', label: '红色' }, wire: true };
  observeGoals(state, current, { board: '三张星牌', matches: [{ id: 'G2', fact: '未看到' }], free: true,
    freeStep: '第 1 步' }, 'CHOICE', true, 'shot.png');
  assert.deepEqual(settleGoals(state, current, 0, false), []);
  assert.deepEqual(settleGoals(state, current, 0, true).map(r => r.goal.id), ['G1']);
  observeGoals(state, current, { board: '三张星牌', matches: [{ id: 'G2', fact: '三张星牌' }] }, '', true, 'ok.png');
  assert.deepEqual(settleGoals(state, current, 0, true).map(r => r.goal.id), ['G2']);
  assert.deepEqual(queue().map(t => t.kind), ['SPIN']);
  trackProgress(state, { kind: 'SPIN', variant: '' }, [], false);
  assert.equal(queue().length, 0);
});

test('低概率玩法按本款抽样计划推进，实际命中就不再追抽', () => {
  const goal = { id: 'G1', test: 'FREE', kind: 'SPIN', variant: '', trials: 36 };
  const state = { automatic: true, done: Array(18).fill('SPIN'), variants: [], stalled: { 'SPIN/': 17 }, gameplay: { goals: [goal] } };
  assert.equal(targets(state, ['SPIN'], [], Infinity).length, 1);
  state.done.push(...Array(18).fill('SPIN'));
  assert.equal(targets(state, ['SPIN'], [], Infinity).length, 0);
  state.done.pop();
  state.hits = ['G1'];
  assert.equal(targets(state, ['SPIN'], [], Infinity).length, 0);
});

test('自动安排不按固定局数、费用截断，随机缺回执不重试', () => {
  const entries = Array.from({ length: 120 }, (_, id) => ({ kind: 'BUY', ratio: 1000, id: String(id) }));
  const state = { done: [], variants: [], automatic: true, gameplay: { goals: [] }, base: 10000 };
  for (let n = 0; n < entries.length; n++) {
    const [next] = targets(state, ['BUY'], entries, Infinity);
    assert.equal(next.id, String(n));
    state.variants.push('BUY/' + next.id);
  }
  assert.equal(targets(state, ['BUY'], entries, Infinity).length, 0);
  entries[0].outcomes = ['1', '2'];
  assert.equal(targets(state, ['BUY'], entries, Infinity).length, 0);
  state.samples = { 'BUY/0': ['1'] };
  assert.equal(targets(state, ['BUY'], entries, Infinity)[0].id, '0');
  assert.equal(targets(state, ['BUY'], entries, 900).length, 0);
});

test('补款发出前固化原单，进程恢复只核原单，未确认前不解锁', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'fund-log-')), 'state.json');
  const state = { wallet: 5000 };
  const disk = () => JSON.parse(readFileSync(path, 'utf8'));
  await assert.rejects(prepareBalance(path, state, 5000, 205000, async order => {
    assert.deepEqual(disk().funding, order);
    assert.equal(order.amount, 200000);
    throw Error('丢失应答');
  }, 'transfer'));
  const saved = disk();
  assert.equal(saved.funding.id.length, 32);
  await assert.rejects(confirmFunding(path, saved, async () => { throw Error('等待到账'); }));
  assert.ok(disk().funding);
  await confirmFunding(path, saved, async order => {
    assert.deepEqual(order, { ...disk().funding, queryOnly: true });
    return 205000;
  });
  assert.equal(disk().funding, undefined);
  assert.equal(disk().wallet, 205000);
  await assert.rejects(prepareBalance(path, saved, 205000, 210000, async () => {
    throw Object.assign(Error('拒绝'), { rejected: true });
  }, 'transfer'));
  assert.equal(disk().funding, undefined);
});

test('补款中断走原玩家查单路径，不进入游戏、不重复补差', async t => {
  const env = { GAME_TEST_OPERATOR_TOKEN: 'test-only', GAME_TEST_PLAYER: 'player', GAME_TEST_CURRENCY: 'BRL' };
  const prior = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { for (const key of Object.keys(env)) {
    if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key];
  } });
  const workDir = mkdtempSync(join(tmpdir(), 'fund-only-'));
  const path = join(workDir, 'page-state.json');
  const job = { workDir, environment: 'innertest', pageTest: true, reconcile: true, playLimits: { automatic: true },
    game: { vendor: 'CP', id: '123' } };
  const state = { environment: 'innertest', gameId: '123', playerId: '214', uncertain: true, rows: [],
    funding: { before: 5, amount: 12, id: 'test-order', walletKind: 'transfer' } };
  writeFileSync(path, JSON.stringify(state));
  const routes = [];
  t.mock.method(globalThis, 'fetch', async (raw, init) => {
    const route = new URL(raw).pathname.split('/').at(-1);
    routes.push(route);
    const data = {
      user_session: { user_id: 'player', player_id: 214, is_new: false, token: 'only-test' },
      balance: { balance: 17 },
      query_order: { operator_order_no: JSON.parse(init.body).order_no, amount: 12, player_id: 'player' }
    }[route];
    return Response.json({ status: 0, data });
  });
  const result = await live(job, { mapped: true }, () => {});
  assert.equal(result.uncertain, false, JSON.stringify(result.results));
  assert.ok(result.results.some(row => row.ruleId === 'LIVE-RECONCILE' && row.status === 'PASS'));
  assert.deepEqual(routes, ['user_session', 'balance', 'query_order', 'balance']);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).funding, undefined);
});
