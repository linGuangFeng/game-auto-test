import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// 只按检验对象归类，原始编号仍用于验收、复测和缺陷关联。
const groups = {
  '取链与会话': 'CQ-01 CP-01 BG-01',
  '接口与初始化': 'CQ-02 CQ-03 CP-02 CP-03 CP-04 CP-05 CP-06 BG-02 BG-03 BG-04',
  '下注与费用': 'CQ-04 CP-08 BG-05 BG-06 BG-07',
  '结果来源与倍率': 'CQ-05 CQ-06 CP-07 CP-09 CP-10 CP-11 BG-08 BG-09 BG-10 BG-11 BG-12',
  '自然触发与购买': 'CQ-07 CQ-09 CP-12 BG-13',
  '盘面与计奖': 'CQ-08 CP-13',
  '续步与选择': 'CQ-10 CQ-11 CQ-12 CP-14 CP-15 CP-16 BG-14 BG-15 BG-16',
  '钱包与并发': 'CQ-13 CQ-17 CP-17 BG-17 BG-21',
  '日志与消息': 'CQ-14 CQ-15 CP-20 BG-18 BG-19',
  '历史与对账': 'CQ-16 CP-18 CP-19 BG-20',
  '页面与动画': 'CQ-18 CP-21 BG-22',
  '国家与币种': 'CQ-19 CP-22 BG-23',
  '资源归因': 'CQ-20 CP-23 BG-24',
  '玩法覆盖与 Demo': 'CQ-21 CP-24 BG-25'
};
const groupById = new Map(Object.entries(groups).flatMap(([group, ids]) => ids.split(' ').map(id => [id, group])));

// 断言只在厂商原规则中维护。索引负责展示名称与可静态判断的适用范围。
export async function loadRules(rulesRoot, casesRoot) {
  const index = JSON.parse(await readFile(join(casesRoot, 'index.json'), 'utf8'));
  const rules = [];
  for (const [vendor, cases] of Object.entries(index)) {
    const file = vendor.toLowerCase() + '-selftest.md';
    const lines = (await readFile(join(rulesRoot, file), 'utf8')).split(/\r?\n/);
    const found = new Set();
    for (const [i, line] of lines.entries()) {
      const match = /^(?:\|\s*|(?:-\s*)?\*\*)((?:CQ|BG|CP)-\d+)\b/.exec(line);
      if (!match) continue;
      const id = match[1];
      if (!cases[id] || found.has(id)) throw Error(file + ' 用例未登记或编号重复 ' + id);
      const { title, ...scope } = cases[id];
      const text = line.slice(match[0].length).replace(/^\s*\|\s*|\s*\|\s*$/g, '').replaceAll('**', '').trim();
      rules.push({ id, vendor, group: groupById.get(id), title, text, file, line: i + 1, scope });
      found.add(id);
    }
    for (const id of Object.keys(cases)) {
      if (!found.has(id)) throw Error(file + ' 缺少断言 ' + id);
    }
  }
  return rules;
}

// 这里返回待核实的候选用例。页面授权、实际玩法和运行证据由执行器分别核实。
export function candidateIds(rules, game, base) {
  return rules.filter(({ vendor, scope }) =>
    vendor === game.vendor &&
    (!scope.origins || scope.origins.includes(game.originId)) &&
    (!scope.apiTypes || scope.apiTypes.includes(game.apiType)) &&
    (!scope.base || !base || base === scope.base)
  ).map(({ id }) => id);
}
