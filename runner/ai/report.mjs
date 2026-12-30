import { redact } from './source.mjs';
import { modes } from '../browser/modes.mjs';
import { requiredChecks, stages } from '../catalog/checks.mjs';

// 同一种动作可以发生多次，引用编号必须能定位到具体一次。
export function observations(rows) {
  const counts = new Map();
  return rows.map(row => {
    const n = (counts.get(row.ruleId) || 0) + 1;
    counts.set(row.ruleId, n);
    return { ...row, ref: row.ruleId + (n === 1 ? '' : '#' + n) };
  });
}

const page = {
  LOAD: '原始链接加载', SPIN: '普通下注', BOARD: '实际盘面、中奖线、金额与动画',
  FREE: '自然免费', BUY: '购买', EXTRA: '加押', CHOICE: '选择与续步',
  HISTORY: '历史列表', DETAIL: '逐条历史详情', RESOURCE: '资源与网络'
};

export function pageGaps(job, rows) {
  if (!job.pageTest) return [];
  return Object.entries(page).filter(([id]) => (!job.probeIds || job.probeIds.includes('PAGE-' + id)) &&
    !rows.some(r => r.ruleId === 'PAGE-' + id))
    .map(([id, title]) => ({
      ruleId: 'PAGE-' + id, group: ['DETAIL', 'HISTORY'].includes(id) ? '历史与对账' : '页面与动画',
      title, status: 'UNTESTED', expected: '按本款实际入口核对' + title,
      actual: '未取得本项操作记录，需检查前置步骤和适用条件。', evidence: []
    }));
}

function gaps(rule, refs) {
  const keys = requiredChecks(rule);
  return keys.filter(key => !refs.some(p => p.ruleId === key && p.status === 'PASS' && p.evidence?.length))
    .map(key => stages[key] || page[key.slice(5)] || key);
}

const assetCategories = ['平台漏发', '平台加载异常', '源站缺失', '源站 Bug', '归因待核', '第三方'];
const categories = [...assetCategories, '明确未开放', '平台遗漏或偏差', 'demo 遗漏', 'demo 既有缺陷', '原因待核'];
const external = ['源站缺失', '源站 Bug', '归因待核', '第三方', '原因待核', '明确未开放'];

export function report(job, ctx, rules, probes, output, message) {
  const byId = new Map();
  const results = rules.map(rule => {
    const base = { ruleId: rule.id, group: rule.group, title: rule.title, expected: rule.text, evidence: [] };
    if (rule.scope?.page && !job.pageTest) return { ...base, status: 'UNTESTED', actual: '本轮未勾选页面测试。' };
    const matches = output?.results?.filter(item => item.ruleId === rule.id) || [];
    if (matches.length !== 1) return { ...base, status: 'BLOCKED',
      actual: matches.length > 1 ? '该规则收到重复结论，需要复核。' : message || '没有取得该项完整结论。' };
    const [result] = matches;
    const citations = [];
    for (const { fileId, quote } of result.citations || []) {
      const file = ctx.files.find(f => f.id === fileId);
      const offset = file?.shown.indexOf(quote);
      if (!file || offset < 0 || !quote?.trim() || file.shown.indexOf(quote, offset + 1) >= 0) continue;
      citations.push(file);
      const line = file.shown.slice(0, offset).split('\n').length;
      base.evidence.push(file.kind + '/' + file.path + (file.kind === '映射' ? '' : ':' + line));
    }
    const refs = probes.filter(p => result.live?.includes(p.ref));
    base.evidence.push(...refs.map(p => p.ref + ' · ' + p.status + ' · ' + p.actual));
    let status = result.status;
    let actual = redact(result.actual).slice(0, 3000);
    const missing = [...new Set([...(result.missing || []).map(redact), ...gaps(rule, refs)])];
    const allPassed = !missing.length && refs.some(p => /^(LIVE|PAGE)-/.test(p.ruleId)) &&
      refs.every(p => p.status === 'PASS' && p.evidence?.length) && result.live.every(id => refs.some(p => p.ref === id));
    if (!['PASS', 'FAIL', 'BLOCKED', 'UNTESTED', 'NA'].includes(status) || !actual ||
        (status === 'PASS' && (!allPassed || !citations.length ||
          (rule.group === '玩法覆盖与 Demo' && !citations.some(f => f.kind === 'Demo')))) ||
        (status === 'FAIL' && !citations.length && !refs.some(p => p.status === 'FAIL' && p.evidence?.length)) ||
        (status === 'NA' && !citations.length)) {
      status = 'BLOCKED';
      actual = '缺少可复核的对应证据。' + actual;
    }
    if (status === 'BLOCKED' && missing.length) actual = '待核项 ' + missing.join('、') + '。' + actual;
    byId.set(rule.id, { status, citations, group: rule.group });
    return { ...base, status, expected: redact(result.expected).slice(0, 2000) || rule.text, actual };
  });
  const bugs = [];
  for (const bug of output?.bugs || []) {
    const ref = byId.get(bug.ruleId);
    if (!ref || ref.status !== 'FAIL' || !bug.title || !bug.detail) continue;
    const tag = bug.title.match(/^【([^】]+)】/)?.[1];
    const asset = ref.group === '资源归因';
    const category = asset ? (assetCategories.includes(tag) ? tag : '归因待核')
      : categories.includes(tag) ? tag : ref.group === '玩法覆盖与 Demo' ? '原因待核' : '业务缺陷';
    const scope = !external.includes(category) && ['game', 'common'].includes(bug.scope) ? bug.scope : 'unknown';
    const local = ref.citations.some(f => f.kind === '业务' && f.writable);
    const demo = ref.citations.some(f => f.kind === 'Demo');
    const title = (asset && tag !== category ? '【' + category + '】' : '') + redact(bug.title);
    bugs.push({ ruleId: bug.ruleId, category, title: title.slice(0, 180), detail: bug.ruleId + ' · ' + redact(bug.detail).slice(0, 3000),
      scope, confirmed: scope !== 'unknown' && bug.confirmed === true &&
        (scope !== 'game' || (ctx.unique && (local || (demo && bug.demo)) && (!bug.demo || demo))),
      demo: bug.demo === true });
  }
  // 原规则和未命中分支分别记录，不能用“未观察到”排除本款玩法。
  const branch = { 'PAGE-BUY': '购买', 'PAGE-EXTRA': '加押', 'PAGE-FREE': '免费', 'PAGE-CHOICE': '选择' };
  for (const item of output?.notApplicable || []) {
    const id = item.ruleId;
    if (!job.game || !Object.hasOwn(branch, id) || !item.reason?.trim() || !item.quote?.trim()) continue;
    if (job.game.features?.includes(branch[id]) || modes(job.game, ctx.files, ctx.protocol).some(m => 'PAGE-' + m.kind === id)) continue;
    const rows = probes.filter(p => p.ruleId === id);
    if (rows.length !== 1 || rows[0].status !== 'UNTESTED') continue;
    const file = ctx.files.find(f => f.id === item.fileId && f.kind === '业务');
    const index = file?.shown.indexOf(item.quote);
    if (!file || index < 0 || file.shown.indexOf(item.quote, index + 1) >= 0) continue;
    const line = file.shown.slice(0, index).split('\n').length;
    Object.assign(rows[0], {status:'NA', actual:redact(item.reason), evidence:['业务/' + file.path + ':' + line]});
  }
  const rows = [...probes, ...results];
  const count = status => rows.filter(r => r.status === status).length;
  const sampled = rows.filter(r => r.ruleId.startsWith('PERF-') && r.status === 'PASS' && !r.metrics?.some(m => m.limit != null)).length;
  const summary = (job.environment === 'local' ? '本地辅助' : 'innertest') + '，通过 ' + (count('PASS') - sampled) + '，已采样 ' + sampled
    + '，失败 ' + count('FAIL') + '，阻塞 ' + count('BLOCKED') + '，未测 ' + count('UNTESTED')
    + '，不适用 ' + count('NA') + '。' + (message || '');
  return { summary, results: rows, bugs };
}
