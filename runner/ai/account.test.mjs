import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paymentOf, roundLookup } from './account.mjs';

for (const [vendor, kind] of [['CQ9','SPIN'], ['CP','BUY'], ['BG','EXTRA']]) {
  test(vendor + ' 原局核账以付费点击为准，续步不改变时间、扣款与玩家', async () => {
    const job = { environment: 'innertest', reconcile: true, game: { id: '123', vendor } };
    const payment = { action: kind, before: 10000, cost: 3000, at: Date.now() - 2000 };
    const state = { gameId: job.game.id, environment: job.environment, playerId: '500',
      active: { kind, payment, before: 10000, cost: 3000, wire: true, received: true },
      pending: { action: 'CHOICE', cost: 0, at: Date.now() } };
    const paid = paymentOf(job, state, '500', false);
    assert.equal(paid, payment);
    const saved = { ...state, pending: null, active: null, reconciled: { round: state.active, pending: payment } };
    assert.equal(paymentOf(job, saved, '500', false), payment);
    assert.throws(() => paymentOf(job, state, '501', false));
    assert.throws(() => paymentOf(job, state, '500', true));
    assert.throws(() => paymentOf(job, { ...state, environment: 'local' }, '500', false));
    assert.throws(() => paymentOf(job, { ...state, active: { ...state.active, wire: false } }, '500', false));
    const receipt = { bet: 3000, award: 1000, tax: 50, balance: 7950, round: '500-1234' };
    const lookup = roundLookup(job, 'work', '500', 'BRL', async () => 7950, async (task, cwd, args) => {
      assert.equal(task, job);
      assert.deepEqual(args, ['500', '123', String(payment.at)]);
      return receipt;
    });
    assert.equal((await lookup(paid)).roundId, receipt.round);
    for (const key of ['balance','tax','award','bet']) {
      receipt[key]++;
      await assert.rejects(lookup(paid));
      receipt[key]--;
    }
  });
}
