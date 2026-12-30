import { randomUUID } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';

export function store(path, data) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true });
  renameSync(tmp, path);
}

export async function confirmFunding(path, state, topUp) {
  const order = state.funding || state.fundingChecked;
  const after = await topUp({ ...order, queryOnly: true });
  state.wallet = after;
  state.fundingChecked = order;
  delete state.funding;
  state.uncertain = false;
  store(path, state);
}

// 补款与付费点击是两笔独立操作。先落盘原单，只有到账后才能重新定位游戏控件。
export async function prepareBalance(path, state, before, target, topUp, walletKind) {
  const amount = target - before;
  state.funding = { id: randomUUID().replaceAll('-', ''), before, amount, walletKind };
  store(path, state);
  try {
    state.wallet = await topUp(state.funding);
    state.fundingChecked = state.funding;
    delete state.funding;
  } catch (error) {
    if (error.rejected) delete state.funding;
    throw error;
  } finally {
    store(path, state);
  }
}

export function requiredBalance(pending, entries, base, cost, left, funds) {
  const total = pending.slice(0, left).reduce((sum, t) => sum + (t.kind === 'SPIN' ? base :
    Math.round(base * entries.find(e => e.id === t.id).ratio)), 0);
  return Math.min(funds, Math.max(cost, total));
}
