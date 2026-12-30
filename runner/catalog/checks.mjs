// 只列必要证据。是否覆盖了全部变体、次序和边界仍须按该条原文逐项核实。
const required = {
  '取链与会话': ['LIVE-SESSION', 'LIVE-URL', 'LIVE-REENTRY', 'LIVE-INIT', 'LIVE-REINIT'],
  '接口与初始化': ['LIVE-INIT', 'LIVE-REINIT'],
  '下注与费用': ['PAGE-SPIN', 'PAGE-BOARD'],
  '结果来源与倍率': ['PAGE-SPIN', 'PAGE-BOARD'],
  '自然触发与购买': ['PAGE-SPIN', 'PAGE-BOARD'],
  '盘面与计奖': ['PAGE-SPIN', 'PAGE-BOARD'],
  '续步与选择': ['PAGE-SPIN', 'PAGE-BOARD'],
  '钱包与并发': ['LIVE-WALLET'],
  '日志与消息': ['LIVE-LOG'],
  '历史与对账': ['PAGE-HISTORY', 'PAGE-DETAIL'],
  '页面与动画': ['PAGE-LOAD', 'PAGE-SPIN', 'PAGE-BOARD', 'PAGE-HISTORY', 'PAGE-DETAIL', 'PAGE-RESOURCE'],
  '国家与币种': ['LIVE-COUNTRY'],
  '资源归因': ['LIVE-COUNTRY', 'PAGE-RESOURCE', 'PAGE-DETAIL'],
  '玩法覆盖与 Demo': ['PAGE-SPIN', 'PAGE-BOARD']
};
export const stages = {
  'LIVE-WALLET': '同局钱包回执与结算对账', 'LIVE-LOG': '首次选奖日志与绑定结果',
  'LIVE-MQ': '消息字节数与消费还原', 'LIVE-COUNTRY': '授权商户国家 A→B→A 切换',
  'LIVE-POOL': '实际结果池审计'
};
const special = {
  'CP-10': ['LIVE-POOL'], 'BG-10': ['LIVE-POOL'], 'CQ-06': ['LIVE-POOL'],
  'CQ-15': ['LIVE-MQ'], 'BG-19': ['LIVE-MQ'], 'CP-20': ['LIVE-LOG', 'LIVE-MQ'],
  'CQ-11': ['PAGE-CHOICE'], 'BG-15': ['PAGE-CHOICE'], 'BG-16': ['PAGE-CHOICE'],
  'CP-14': ['PAGE-CHOICE'], 'CP-19': ['LIVE-WALLET'], 'BG-06': ['PAGE-BUY', 'PAGE-EXTRA'],
  'CP-08': ['PAGE-BUY', 'PAGE-EXTRA'], 'CP-07': ['PAGE-BUY', 'PAGE-FREE'],
  'CQ-07': ['PAGE-BUY'], 'CQ-05': ['REPLAY-CQ9-128-ZERO','REPLAY-CQ9-128-NORMAL','REPLAY-CQ9-128-BONUS','REPLAY-CQ9-128-NO-TARGET']
};

export function requiredChecks(rule) {
  return [...new Set([...(required[rule.group] || []), ...(special[rule.id] || [])])];
}

// 补测探针与厂商规则分别选择。只有确实需要页面操作的检查才可以申请付费动作。
export function testScope(rules, ids, pageTest = true) {
  if (!ids?.length) return { offlineOnly: false };
  const checks = new Set([...ids, ...rules.flatMap(requiredChecks)]);
  const has = prefix => [...checks].some(id => id.startsWith(prefix));
  const page = pageTest && (has('PAGE-') || checks.has('PERF-BROWSER') || rules.some(r => r.scope?.page));
  const live = page || has('PERF-STEP-') || [...checks].some(id => id.startsWith('LIVE-') && !Object.hasOwn(stages, id));
  const actions = new Set();
  if (['PAGE-SPIN', 'PAGE-BOARD', 'PAGE-FREE', 'PAGE-CHOICE'].some(id => checks.has(id))) actions.add('SPIN');
  for (const kind of ['BUY', 'EXTRA']) {
    if (checks.has('PAGE-' + kind) || checks.has('PAGE-' + kind + '-FREE')) actions.add(kind);
  }
  // 这些整条规则要求覆盖实际可用的多种入口。历史、资源、性能单项均不授权额外下注。
  if (rules.some(r => ['页面与动画', '玩法覆盖与 Demo', '自然触发与购买', '下注与费用'].includes(r.group))) {
    for (const kind of ['SPIN', 'BUY', 'EXTRA']) actions.add(kind);
  }
  return {
    offlineOnly: !live, page, pageActions: [...actions], probeIds: [...checks].filter(id => !rules.some(r => r.id === id))
  };
}

export function interfacePlan(job) {
  const ids = job.probeIds;
  const full = !ids || ids.some(id => id.startsWith('PERF-STEP-'));
  const needs = (...keys) => full || keys.some(key => ids.includes('LIVE-' + key));
  const prepare = job.pageTest || needs('BALANCE', 'GATE');
  const repeat = prepare || needs('REENTRY', 'REINIT');
  return {
    query: name => needs(name.toUpperCase()),
    launches: repeat ? [false, true] : needs('URL', 'INIT', 'ORIGINAL') ? [false] : [],
    initialize: again => prepare || (again ? needs('REINIT') : needs('INIT', 'REINIT'))
  };
}
