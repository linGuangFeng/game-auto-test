import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planGameplay } from '../ai/gameplay.mjs';
import { receipt } from '../ai/page.mjs';
import { facts } from './network.mjs';
import { observeGoals, settleGoals, stepEvidence } from './targets.mjs';

const command = 'freespin';
const code = 'if ("freespin".equals(command)) return options.get("freespins_type");';
const options = 'Set.of("small", "large")';
const pick = 'if ("pick_cards".equals(command)) use(options.get("mode"), options.get("index"), "any");';
const bonus = 'if ("select_bonus".equals(command)) use(options.get("name"));';
const source = JSON.stringify({ game: { vendor: 'BG' }, sources: [
  { id: 'F1', kind: '业务', path: 'Handler.java', text: [code, pick, bonus, options].join('\n') }
] });
const field = (value, key = 'freespins_type', quote = options) => ({ value, field: key, fileId: 'F1', quote });
const choice = value => ({ kind: 'SPIN', variant: '', name: value, test: 'CHOICE', command,
  options: [field(value)], expect: '核实本局所选玩法', fileId: 'F1', quote: code });
const plan = goals => planGameplay(async () => ({ offers: [], goals, unresolved: [] }), source, ['SPIN'], [], {}, []);
const call = (data, reply) => ({ kind: '游戏操作', status: 200, finished: 1, hasBody: true,
  request: facts(JSON.stringify(data)), response: facts(JSON.stringify(reply)) });
const play = (value, echo = value) => call({ command, options: { freespins_type: value } },
  { flow: { command }, features: { freespins_type: echo } });

test('只规划普通局时不要求提供选择协议', async () => {
  const { sources } = JSON.parse(source);
  const goal = { kind: 'SPIN', variant: '', test: 'ROUND', name: '普通局', expect: '取得盘面', fileId: 'F1', quote: code };
  const ask = async () => ({ offers: [], goals: [goal], unresolved: [] });
  const result = await planGameplay(ask, JSON.stringify({ sources }), ['SPIN'], [], {}, []);
  assert.equal(result.goals[0].test, 'ROUND');
  assert.equal(result.goals[0].selection, undefined);
});

function observe(gameplay, id = 'G1', action = 'CHOICE') {
  const state = { gameplay, pending: { action } };
  const round = { kind: 'SPIN', variant: '', received: true, wire: true, orders: ['one'] };
  if (action === 'CHOICE') round.choice = { id, label: '测试按钮' };
  function check(items, changed = true, view = { state: 'free' }) {
    const step = stepEvidence(state, round, view, changed, items, item => receipt([item]));
    observeGoals(state, round, view, step?.action, step?.ok, 'shot.png', step);
    return step;
  }
  return { state, round, check, hits: () => settleGoals(state, round, 0, true).map(hit => hit.goal.id) };
}

test('同一购买或普通起局的多个选项按独立协议值核实，不能用相同实际选择充当两次命中', async () => {
  const gameplay = await plan([choice('small'), choice('large'), choice('small'), choice('fake'),
    { ...choice('small'), name: '缺少协议的选项', options: [], command: '' }]);
  assert.equal(gameplay.goals.length, 2);
  assert.equal(gameplay.missing.length, 3);
  for (const [id, value] of [['G1', 'small'], ['G2', 'large']]) {
    const scenario = observe(gameplay, id);
    assert.ok(scenario.check([play(value)]).ok);
    assert.deepEqual(scenario.hits(), [id]);
  }
  const wrong = observe(gameplay, 'G2');
  assert.equal(wrong.check([play('small')]).ok, false);
  assert.deepEqual(wrong.hits(), []);
});

test('起局已核实时，错选、回显冲突、无应答或失败以及不同根单仍不能通过', async () => {
  const gameplay = await plan([choice('large')]);
  const good = play('large');
  for (const items of [[], [play('small')], [play('large', 'small')], [play('large', null)],
    [good, play('small')], [{ ...good, status: 503 }], [{ ...good, failed: true }],
    [{ ...good, response: { ...good.response, error: true } }], [{ ...good, finished: undefined }]]) {
    const scenario = observe(gameplay);
    assert.equal(scenario.check(items).ok, false);
    assert.deepEqual(scenario.hits(), []);
  }
  const mismatch = observe(gameplay);
  mismatch.round.orders.push('another');
  assert.equal(mismatch.check([good]).ok, false);
  assert.deepEqual(mismatch.hits(), []);
});

test('等待保留当前选择及已确认的画面变化，迟到应答只核验一次', async () => {
  const scenario = observe(await plan([choice('large')]));
  assert.equal(scenario.check([], true, { state: 'free', action: 'WAIT' }), undefined);
  assert.ok(scenario.round.choice);
  assert.ok(scenario.check([play('large')], false).ok);
  assert.equal(scenario.check([play('large')]), undefined);
  assert.deepEqual(scenario.hits(), ['G1']);
});

test('按选择名称回显和手选位置核对不同合同，不写入网络原文', async () => {
  const gameplay = await plan([
    { ...choice('large'), command: 'select_bonus', quote: bonus, options: [field('large', 'name')] },
    { ...choice('position'), command: 'pick_cards', quote: pick, options: [field('any', 'mode', pick), field('0', 'index', pick)] }
  ]);
  const select = call({ command: 'select_bonus', options: { name: 'large' } },
    { game: { action: 'select_bonus', freespins_variant_name: 'large' } });
  assert.ok(observe(gameplay).check([select]).ok);
  assert.doesNotMatch(JSON.stringify(select), /large/);
  const card = index => call({ command: 'pick_cards', options: { mode: 'any', index } }, { flow: { command: 'pick_cards' } });
  assert.ok(observe(gameplay, 'G2').check([card(0)]).ok);
  assert.equal(observe(gameplay, 'G2').check([card(1)]).ok, false);
});

test('续步只认本步同一命令的成功应答，纯展示只记录页面证据', () => {
  const follow = () => observe({ goals: [] }, '', 'CONTINUE');
  const step = call({ command: 'respin' }, { flow: { command: 'respin' } });
  assert.ok(follow().check([step]).ok);
  assert.equal(follow().check([{ ...step, status: 500 }]).ok, false);
  assert.equal(follow().check([{ ...step, response: { command: 'spin' } }]).ok, false);
  assert.match(follow().check([]).detail, /仅核对页面/);
  assert.equal(follow().check([], false).ok, false);
  const ui = observe({ goals: [{ ...choice('ui'), id: 'G1' }] });
  assert.ok(ui.check([]).ok);
  assert.deepEqual(ui.hits(), ['G1']);
});
