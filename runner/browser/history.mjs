import { createHash } from 'node:crypto';

// 同平台 GameTermUtil.toRoundId，保留玩家前缀，去除子步序号。原始局号不进入检查点。
export function roundDigest(value, playerId) {
  // 配置编号、步骤序号以及 JSON 数字都不是可确认的根单。雪花 ID 始终按原文比较。
  if (typeof value !== 'string') return;
  const match = /^((\d{1,20})-\d{1,20})(?:_\d+)?$/.exec(value);
  if (match && (!playerId || match[2] === playerId)) return createHash('sha256').update(match[1]).digest('hex');
}

export function historyOrder(receipt) {
  const { roundId, bet, award, currency } = receipt;
  const id = roundDigest(roundId);
  if (id) return { id, bet, award, currency };
}

export async function settledOrder(round, lookupRound) {
  if (lookupRound && round.payment) {
    try {
      const receipt = await lookupRound(round.payment);
      const order = historyOrder(receipt);
      if (order) return round.orders?.some(id => id !== order.id) ? undefined : order;
    } catch {
      // MQ 延迟等情况下只能使用本局实际应答中的唯一标识，不能用历史首行补全。
    }
  }
  if (round.orders?.length === 1) return { id: round.orders[0], bet: round.cost };
}

// 当次点开的列表行、详情请求和回包必须指向同一根单。列表分页结果不能当详情。
export function matchDetail(orders, selected, requests) {
  const ids = new Set(selected ? [selected] : []);
  for (const item of requests) {
    if (item.kind !== '历史') continue;
    // 已定位列表行不能抵消本次明细请求的失败、缺失或身份冲突。
    if (!item.finished || item.failed || item.bodyMissing || !(item.status >= 200 && item.status < 300) ||
        item.response?.error || [401, 403, 500].includes(item.response?.values?.code)) return;
    for (const info of [item.request, item.response]) {
      if (info?.bodyMissing || info?.otherPlayer) return;
      for (const id of info?.rounds || []) ids.add(id);
    }
  }
  if (ids.size === 1) return orders.find(order => ids.has(order.id));
}
