import { TaskError } from '../ai/codex.mjs';
import { amount } from './vision.mjs';
import { initializedOffers, matchesOffer, sourceOffers } from './offers.mjs';

export function modes(game, sources = [], protocol = '') {
  // 模型输入有截断上限，执行器只读取本款已脱敏模板中的报价字段。
  for (const item of sources) {
    if (item.kind !== '初始化模板' || item.truncated) continue;
    const offers = initializedOffers(JSON.parse(item.text)?.options);
    if (offers) return offers;
  }
  return sourceOffers(game, sources, protocol);
}

export function availableMode(entry, previous, samples, moreGoals = false) {
  const key = entry.kind + '/' + entry.id;
  if (!previous.includes(key)) return true;
  const observed = samples?.[key];
  // 重复抽中同一结果仍消耗局数和预算。任何一次点击缺应答均不能自动再抽。
  if (!entry.outcomes) return moreGoals;
  return entry.outcomes.length > 1 && observed?.length === previous.filter(value => value === key).length &&
    (moreGoals || entry.outcomes.some(value => !observed.includes(value)));
}

export function validateMode(entries, view, previous, cost, samples, moreGoals = false) {
  if (view.action === 'SPIN') return;
  if (!entries.length) {
    if (previous.some(value => value.startsWith(view.action + '/'))) {
      throw new TaskError('缺少其他独立付费入口的合同依据，不追加同类操作。');
    }
    return;
  }
  const entry = entries.find(item => item.kind === view.action && item.id === view.variant);
  if (!entry) throw new TaskError('未核实当前玩法的具体入口编号，未点击。');
  if (!availableMode(entry, previous, samples, moreGoals)) {
    throw new TaskError('本轮已验证该玩法入口，不再扣费。');
  }
  const base = amount(view.basePrice);
  if (!base || BigInt(base) * BigInt(Math.round(entry.ratio * 100)) !== BigInt(cost) * 100n) {
    throw new TaskError(entry.rule + ' ' + entry.id + ' 总价与基础计奖总注的关系未核实，未点击。');
  }
  return entry;
}

export function wireMode(entry, requests) {
  if (!entry) return true;
  const messages = requests.map(item => item.request).filter(Boolean);
  if (entry.fields) return messages.some(m => matchesOffer(entry, m.values));
  if (entry.feature) {
    return messages.some(m => m.modes.includes(entry.feature) && m.values.purchased_feature_level === entry.level);
  }
  if (entry.id.includes('=')) {
    const [key, value] = entry.id.split('=');
    if (value === 'positive') return messages.some(m => Number(m.values[key]) > 0 &&
      (key !== 'ReelPay' || m.values.IsExtraBet === '0'));
    if (key === 'IsExtraBet') return messages.some(m => m.values.IsExtraBet === value && !Number(m.values.ReelPay));
    return messages.some(m => m.values[key] === value);
  }
  return messages.some(m => m.modes.includes(entry.id));
}

export function observeMode(entry, responses) {
  if (!entry?.outcomes) return;
  const values = new Set(responses.filter(item => wireMode(entry, [item])).map(item => item.response?.values?.[entry.field]));
  const [outcome] = values;
  if (values.size === 1 && entry.outcomes.includes(outcome)) return outcome;
}

export function coverageBudget(entries, base, includeSpin = true) {
  let rounds = includeSpin ? 1 : 0, weight = rounds * 100;
  for (const entry of entries) {
    const count = entry.outcomes?.length || 1;
    rounds += count;
    weight += count * Math.round(entry.ratio * 100);
  }
  return { rounds, cost: base * weight / 100 };
}

export function historyEvidence(view, verified) {
  return view.currency === verified.currency && amount(view.historyBet) === verified.bet &&
    amount(view.historyPayout) === verified.award && boardEvidence(view, view.historyPayout);
}

export function boardEvidence(view, payout = view.netWin) {
  const symbols = view.symbols?.filter(s => typeof s === 'string' && s.trim()).slice(0, 80);
  if (!symbols || symbols.length < 3 || !view.board || !view.amounts) return false;
  const win = amount(payout);
  if (win === 0) return !!view.lossBasis && view.lossBasis.length >= 6;
  return win > 0 && view.awards?.some(item => item.pattern && item.positions && item.formula);
}
