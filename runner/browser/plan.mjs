import { payable } from './vision.mjs';
import { TaskError } from '../ai/codex.mjs';

// 任务范围和钱包上限由执行器约束，模型只在当步允许的动作中定位。
export function pagePlan(job, historyOnly) {
  const payments = historyOnly ? [] : [...payable].filter(kind =>
    job.pageActions === undefined || job.pageActions.includes(kind));
  const history = historyOnly || job.pageActions === undefined ||
    job.probeIds?.some(id => ['PAGE-HISTORY', 'PAGE-DETAIL'].includes(id)) ||
    job.rules?.some(rule => rule.group === '历史与对账');
  return { payments, history: !!history };
}

export function allowed(plan, state, phase, left, funds) {
  const choices = ['WAIT', 'STOP'];
  if (phase === '历史') return [...choices, 'ENTER', 'MENU', 'CLOSE_MENU', 'HISTORY', 'DETAIL', 'NEXT', 'BACK', 'DONE'];
  if (!plan.payments.length) return [...choices, 'DONE'];
  if (state.inHelp) return [...choices, 'HELP_NEXT', 'HELP_SCROLL', 'CLOSE_HELP'];
  if (state.helpPending) return [...choices, 'ENTER', 'MENU', 'CLOSE_MENU', 'HELP'];
  if (!state.active) {
    choices.push('ENTER', 'CLOSE_OFFER', 'CLOSE_MENU', 'SKIP');
    if (!state.paid && !state.readHelp) choices.push('HELP');
  }
  if (state.active) choices.push('CHOICE', 'CONTINUE');
  if (left > 0 && funds > 0) {
    if (plan.payments.includes('SPIN')) choices.push('SPIN');
    if (!plan.payments.includes('SPIN') || !state.gameplay?.goals.some(g => g.kind === 'SPIN') || state.done.includes('SPIN') || state.skipped?.['SPIN/'] || state.active?.kind === 'SPIN') {
      if (plan.payments.includes('EXTRA')) choices.push('EXTRA_ON', 'EXTRA');
      if (plan.payments.includes('BUY')) choices.push('OPEN_BUY', 'BUY');
    }
  }
  if (plan.history && (state.gameplay || state.paid || !left || !funds)) choices.push('MENU', 'HISTORY');
  else if (!state.active && !state.paid && !state.readHelp) choices.push('MENU');
  if (!plan.history) choices.push('DONE');
  return choices;
}

// 付费点击前写入原始操作，后续免费选择不得覆盖本局的首次扣款时点。
export function beginClick(state, view, before, cost, entry, screenshot) {
  const { action, variant } = view;
  const operation = { action, at: Date.now(), before, cost: cost || 0, screenshot };
  state.wallet = before;
  if (payable.has(action)) {
    state.paid++;
    state.spent += cost;
    state.active = { kind: action, variant, entry, cost, before, payment: operation, evidence: [], screenshots: [screenshot] };
  }
  if (state.active) state.pending = operation;
  else state.navigation = operation;
  return operation;
}

export async function confirmNavigation(state, account) {
  if (!state.navigation) return;
  const after = await account();
  if (after !== state.navigation.before) {
    state.uncertain = true;
    throw new TaskError('非付费步骤后钱包发生变化，暂停后续操作并核查。');
  }
  delete state.navigation;
}
