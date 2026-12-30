import { availableMode } from './modes.mjs';

const key = item => item.kind + '/' + (item.id ?? item.variant ?? '');
const same = (goal, round) => goal.kind === round.kind && goal.variant === (round.variant || '');

export function pendingGoals(state) {
  return (state.gameplay?.goals || []).filter(goal => !state.hits?.includes(goal.id));
}

// 仅核对本次点击之后的请求。等待动画时保留选择，不能拿起局应答替本步作证。
export function stepEvidence(state, round, view, changed, items, success) {
  const step = state.pending;
  if (!step || step.checked || !['CHOICE', 'CONTINUE'].includes(step.action)) return;
  step.changed ||= changed;
  const goal = pendingGoals(state).find(g => g.id === round.choice?.id && same(g, round));
  const expected = goal?.selection;
  const calls = items.filter(i => i.kind === '游戏操作');
  const choosing = calls.filter(i => i.request?.selection);
  let ok = !!step.changed && !view.issue;
  let detail = '仅核对页面展示变化';
  if (calls.length || expected) {
    ok &&= calls.length > 0 && calls.every(i => success(i) && i.request?.command &&
      i.request.command === i.response?.command && !i.response.otherPlayer) && (round.orders?.length || 0) <= 1;
    detail = '核对本步命令及应答';
    if (expected || choosing.length) {
      ok &&= !!expected && choosing.length > 0 && choosing.every(i => i.request.command === expected.command &&
        i.request.selection === expected.id && (expected.command === 'pick_cards' || i.response.selection === expected.id));
      detail = ok ? expected.command + ' ' + JSON.stringify(expected.options) : '本次选择与待核选项或应答未对齐';
    }
  }
  if ((!ok || !calls.length) && view.action === 'WAIT' && !['ready', 'settled'].includes(view.state)) return;
  step.checked = true;
  return { action: step.action, ok, detail, selection: ok && expected?.id };
}

// 只有确实执行的选择、可见的盘面和原局应答才能成为覆盖证据。最终在账变核清后入账。
export function observeGoals(state, round, view, last, changed, screenshot, step) {
  const goals = pendingGoals(state).filter(goal => same(goal, round));
  for (const goal of goals) {
    let proof;
    if (goal.test === 'CHOICE' && last === 'CHOICE' && changed && round.choice?.id === goal.id &&
        (!goal.selection || step?.selection === goal.selection.id)) {
      proof = round.choice.label + (goal.selection ? ' · ' + step.detail : '');
    } else if (goal.test === 'BRANCH') {
      const fact = view.matches?.find(m => m.id === goal.id)?.fact?.trim();
      if (fact && [view.board, view.freeStep].some(value => value?.includes(fact))) proof = fact;
    } else if (goal.test === 'FREE' && view.free && view.board) proof = view.freeStep;
    if (proof) (round.observed ??= {})[goal.id] = { proof, screenshot };
  }
  if (last === 'CHOICE') delete round.choice;
}

export function settleGoals(state, round, received, boardChecked) {
  if (!round.wire || !boardChecked) return [];
  const results = [];
  for (const goal of pendingGoals(state).filter(goal => same(goal, round))) {
    const observed = round.observed?.[goal.id];
    const matched = goal.test === 'ROUND' || (goal.test === 'LOSS' && received === 0) ||
      (goal.test === 'WIN' && received > 0) || (goal.test === 'NO_FREE' && !round.free && !round.freeUnknown);
    if (!matched && !observed) continue;
    (state.hits ??= []).push(goal.id);
    results.push({ goal, ...observed });
  }
  return results;
}

// 先逐一测不同入口。剩余预算按尝试次数轮转，已核实的不同来源与同价入口各自记账。
export function targets(state, payments, entries, funds) {
  const goals = pendingGoals(state);
  const candidates = [...entries];
  if (payments.includes('SPIN') && state.gameplay?.goals.some(goal => goal.kind === 'SPIN')) {
    candidates.push({ kind: 'SPIN', id: '', ratio: 1, name: '普通下注' });
  }
  const todo = [];
  for (const entry of candidates) {
    const { kind, id, ratio } = entry;
    const pending = goals.filter(goal => goal.kind === kind && goal.variant === id);
    const tries = kind === 'SPIN' ? state.done.filter(v => v === kind).length :
      state.variants.filter(v => v === key(entry)).length;
    if (state.skipped?.[key(entry)] || state.unverified?.includes(key(entry))) continue;
    if (kind === 'SPIN' ? !pending.length : !availableMode(entry, state.variants, state.samples, pending.length > 0)) continue;
    const observed = state.samples?.[key(entry)] || [];
    const outcomes = entry.outcomes?.filter(value => !observed.includes(value)) || [];
    const pendingCount = Math.max(1, outcomes.length, pending.length);
    // 自动抽样由同款触发条件和当前剩余分支共同决定。结果已确认则提前停止。
    const trials = Math.max(0, ...pending.map(goal => goal.trials || 0));
    if (state.automatic && tries >= trials && state.stalled?.[key(entry)] >= pendingCount) continue;
    const cost = state.base ? Math.round(state.base * ratio) : undefined;
    if (cost && cost > funds) continue;
    todo.push({ kind, id, name: entry.name, tries, cost, goals: pending.map(g => g.id), outcomes });
  }
  return todo.sort((a, b) => a.tries - b.tries || (a.kind === 'SPIN' ? -1 : b.kind === 'SPIN' ? 1 :
    (a.cost ?? 0) - (b.cost ?? 0)));
}

export function trackProgress(state, round, hits, newOutcome) {
  if (!state.automatic) return;
  const id = key(round);
  const stalled = state.stalled ??= {};
  const first = round.kind === 'SPIN' ? !state.done.includes('SPIN') : !state.variants.includes(id);
  if (hits.length || newOutcome || first) {
    stalled[id] = 0;
  } else stalled[id] = (stalled[id] || 0) + 1;
}

export function skipTarget(state, target, reason) {
  (state.skipped ??= {})[key(target)] = reason;
}

export function goalGap(state, goal) {
  const id = goal.kind + '/' + goal.variant;
  return state.skipped?.[id] || state.budgetGap || (state.stalled?.[id] ? '继续抽样未新增该玩法证据，保留未命中。' :
    '未取得对应玩法的本局画面、实际应答和结算证据。');
}
