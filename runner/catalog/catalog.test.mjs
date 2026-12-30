import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectHandler, javaSource } from './handlers.mjs';
import { discoverCatalog } from './index.mjs';
import { loadRules, candidateIds } from './rules.mjs';

const rules = await loadRules(fileURLToPath(new URL('../../rules/', import.meta.url)),
  fileURLToPath(new URL('../../cases/', import.meta.url)));

test('各编号准确对应规则原文，页面用例单列', () => {
  assert.equal(rules.length, 70);
  assert.equal(new Set(rules.map(item => item.id)).size, 70);
  assert.ok(rules.every(item => item.text.length && item.line > 0 && item.file));
  assert.deepEqual(rules.filter(item => item.scope.page).map(item => item.id), ['CQ-18', 'CQ-20', 'CP-21', 'CP-23', 'BG-22', 'BG-24']);
  assert.match(rules.find(item => item.id === 'CP-06').text, /is_stopgs/);
});

test('三家分别检查国家切换和资源归因，资源用例需开启页面测试', () => {
  for (const [vendor, countryId, assetId, field] of [
    ['CQ9', 'CQ-19', 'CQ-20', 'DollarSignId'],
    ['CP', 'CP-22', 'CP-23', 'currency_symbol'],
    ['BG', 'BG-23', 'BG-24', 'currency_attributes']
  ]) {
    const ids = candidateIds(rules, { vendor });
    assert.ok(ids.includes(countryId) && ids.includes(assetId));
    const country = rules.find(r => r.id === countryId);
    const asset = rules.find(r => r.id === assetId);
    assert.ok(!country.scope.page && country.text.includes(field));
    assert.ok(asset.scope.page && asset.text.includes('403'));
    for (const group of ['平台漏发', '平台加载异常', '源站缺失', '源站 Bug', '归因待核', '第三方']) {
      assert.ok(asset.text.includes('【' + group + '】'), assetId + ' ' + group);
    }
  }
});

test('逐款核游戏赔表和 demo，区分购买、加押与倍率策略过滤', () => {
  for (const [vendor, id, field] of [
    ['CQ9', 'CQ-21', 'Per/Mary'],
    ['CP', 'CP-24', 'bm=4'],
    ['BG', 'BG-25', 'select_bonus']
  ]) {
    const rule = rules.find(item => item.id === id);
    assert.ok(candidateIds(rules, { vendor }).includes(id));
    assert.ok(!rule.scope.page && rule.text.includes(field));
    for (const phrase of ['游戏帮助', '赔表', '购买与加押分开', '倍率策略过滤', '不计遗漏或失败', '当时 demo']) {
      assert.ok(rule.text.includes(phrase), id + ' ' + phrase);
    }
    if (vendor === 'CP') assert.match(rule.text, /CP 本款约定/);
    else assert.match(rule.text, /购买倍数翻倍后向下取整百，最低 500 倍/);
  }
});

test('只为对应厂商、原厂号和接口提供专属候选用例', () => {
  const cq9 = candidateIds(rules, { vendor: 'CQ9', originId: '1' });
  assert.ok(cq9.includes('CQ-06') && !cq9.includes('CQ-05'));
  assert.ok(cq9.every(id => id.startsWith('CQ-')));
  const cp = candidateIds(rules, { vendor: 'CP', originId: '2010', apiType: 'V2_SSR' }, 'CpGameBaseV2ApiHandler');
  assert.ok(cp.includes('CP-03') && cp.includes('CP-09'));
  assert.ok(!['CP-02', 'CP-04', 'CP-07', 'CP-10'].some(id => cp.includes(id)));
});

function inspect(java) {
  const source = javaSource('Test.java', java);
  return inspectHandler('test', { beans: new Map([['test', source]]), classes: new Map() });
}

test('注释、字符串和运行时标识不构成实时生成证据', () => {
  const info = inspect('/* ignored.generate() */\n// readPoolMember(key)\nString s = "x.generate()";\nboolean usesRuntimeGeneration() { return true; }');
  assert.equal(info.source, '待核实');
  assert.deepEqual(info.features, []);
});

test('区分结果池、种子解码、实时生成和独立零奖', () => {
  assert.equal(inspect('readPoolMember(key);').source, '缓存');
  assert.equal(inspect('SeedRound.evaluate(RoundCodec.decode(selected.right), buy);').source, '种子回放');
  assert.equal(inspect('bonusSource.generateAtOrBelow(target, rng);').source, '实时生成');
  const mixed = inspect('if (zero) return Round.independentLoss();\nreturn Round.fromCached(member);');
  assert.equal(mixed.source, '混合');
  assert.deepEqual(mixed.sourceEvidence, [
    { kind: '缓存', ref: 'Test.java:2' },
    { kind: '独立零奖', ref: 'Test.java:1' }
  ]);
});

test('按实际 getCommand 与收集入口识别协议及混合来源，不绑定游戏名称', () => {
  const rpc = 'String getCommand(Map body) { if (!"2.0".equals(body.get("jsonrpc"))) throw invalid(); ' +
    'if ("init".equals(body.get("method"))) return "init"; }';
  assert.equal(inspect(rpc).initProtocol, 'JSON_RPC');
  assert.equal(inspect('// ' + rpc).initProtocol, undefined);
  assert.equal(inspect('getCommand(body); body.get("command");').initProtocol, undefined);
  assert.equal(inspect('FooRuntimeUtil.collectCoin(r,s,t); readPoolMember(key);').source, '混合');
});

test('旧版 CP 按平台枚举分流，缺失或重复的单款 Demo 显示待核路径且不猜选', async t => {
  const root = await mkdtemp(join(tmpdir(), 'catalog-init-'));
  t.after(() => rm(root, { recursive: true }));
  const common = 'hd-pg-common/src/main/java/com/hd/pg/common/business/';
  async function source(path, text) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  await source(common + 'enums/game/GameIdEnum.java', 'CP_SSR_A(CpGameIDEnum.A),\nCP_B(CpGameIDEnum.B);');
  await source('hd-pg-app/hd-app-games/hd-pg-app-game-base/src/main/java/com/hd/pg/appapi/business/service/GameApiHandler.java', '');
  for (const prefix of ['Cp', 'Cq9', 'Bg']) {
    const vendor = prefix.toLowerCase();
    await mkdir(join(root, 'hd-pg-app/hd-pg-app-service/src/main/java/com/hd/pg/appservice/business/service/game', vendor), { recursive: true });
    await source(common + 'enums/game/id/' + prefix + 'GameIDEnum.java', vendor === 'cp'
      ? 'A(80L, "甲", null, "a"),\nB(81L, "乙", null, "b");' : '');
    await source(common + 'util/' + vendor + 'game/' + prefix + 'GameEnum.java', vendor === 'cp'
      ? 'A(GameIdEnum.CP_SSR_A, 4L, null, "v1", "V1", "", ""),\nB(GameIdEnum.CP_B, 88L, null, "v1", "V1", "", "");' : '');
  }
  for (const name of ['4-A', '4-other', '88-legacy.bak']) await mkdir(join(root, 'server-api', name, 'src'), { recursive: true });
  const { games, warnings } = await discoverCatalog({ sourceRoot: root, demos: { CP: root },
    rulesRoot: fileURLToPath(new URL('../../rules/', import.meta.url)), casesRoot: fileURLToPath(new URL('../../cases/', import.meta.url)) });
  assert.deepEqual(games.map(g => g.initProtocol), ['V1_SSR', 'V1_AUTH']);
  assert.deepEqual(games.map(g => g.demoPath), ['', '']);
  assert.ok(warnings.some(w => w.includes('4-A') && w.includes('4-other')));
  assert.ok(warnings.some(w => w.includes('81 → 88-*/src')));
});
