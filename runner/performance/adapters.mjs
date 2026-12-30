// 以下 Java 调用全部来自经核对的单款 Handler。仅按业务 ID 查表，生成的驱动不插入任务输入或源码文本。
const entries = new Map();

function register(id, folder, check, setup, cases, options = {}) {
  const vendor = { 72: 'BG', 73: 'CQ9', 80: 'CP', 81: 'CP' }[String(id).slice(0, 2)];
  const pkg = 'com.hd.pg.appapi.business.vo.' + vendor.toLowerCase() + 'game.' + folder;
  const calls = cases.map(([name, target, generate, evaluate]) =>
    '    GenerationProbe.measure("' + name + '", ' + target + ', (t, r) -> ' + generate + ', x -> ' + evaluate + ');');
  const source = [
    'import ' + pkg + '.*;', 'import java.util.Map;', 'import java.math.BigDecimal;',
    'final class Adapter {', '  static void run() {', '    ' + setup, ...calls, '  }', '}'
  ].join('\n');
  entries.set(String(id), { vendor, folder, check, source, cases: cases.map(([name]) => name), ...options });
}

const ordinary = (generate, evaluate) => [['零奖目标', 0, generate, evaluate], ['普通目标', 100, generate, evaluate]];
const wheelWeights = 'new int[]{100,100,100,100,100,100,100,100,100,20}';
const bonusWeights = 'new int[][]{{100,100,100,100,20},{100,100,100,100,20},{100,100,20}},new int[]{100,100,100}';
register(7300001, 'wheelmoney', [wheelWeights, bonusWeights, 'normalSource.generateAtOrBelow', 'bonusSource.generateAtOrBelow'],
  'var base = new NormalResultSource(5,' + wheelWeights + '); var bonus = new BonusResultSource(base,' + bonusWeights + ');', [
    ...ordinary('base.generateAtOrBelow(t,r)', 'WheelMoneyCore.lineMultiplier(WheelMoneyCore.reconstruct(x.rngData(),x.specialSymbol()))'),
    ['Bonus', 100, 'bonus.generateAtOrBelow(t,r)', 'WheelMoneyCore.buildBonusRound(1L,125L,x).multiplier()']
  ]);
register(7300039, 'bigwolf', ['new BigWolfResultSource(100,Map.of())', 'source.generateAtOrBelow'],
  'var source = new BigWolfResultSource(100,Map.of());',
  ordinary('source.generateAtOrBelow(t,r)', 'BigWolfCore.evaluate(x).units()'));
register(7300040, 'monkeyofficelegend', ['new MonkeyOfficeLegendCore.Weights(100,Map.of())', 'MonkeyOfficeLegendCore.generateAtOrBelow'],
  'var weights = new MonkeyOfficeLegendCore.Weights(100,Map.of());',
  ordinary('MonkeyOfficeLegendCore.generateAtOrBelow(t,weights,r)', 'MonkeyOfficeLegendCore.evaluate(x).units()'));
register(7300043, 'seven777', ['new Seven777Core.Weights(100,10,20)', 'Seven777Core.constructAtOrBelow'],
  'var weights = new Seven777Core.Weights(100,10,20);',
  ordinary('Seven777Core.constructAtOrBelow(t,weights,r)', 'Seven777Core.evaluate(x).units()'),
  { shared: ['core/StripCodec.java', 'core/FactBits.java'] });
register(7300042, 'ravejump2', ['RaveJump2Core.Weights.defaults()', 'direct.free(target,weights,weights,random,11)'],
  'var w = RaveJump2Core.Weights.defaults(); var source = new RaveJump2Direct(w,w);', [
    ...ordinary('source.normal(t,w,r)', 'RaveJump2Core.evaluate(x).units()'),
    ['免费', 500, 'source.free(t,w,w,r,11)', 'RaveJump2Core.evaluate(x).units()']
  ]);
register(7300058, 'lonelyplanet', ['new LonelyPlanetDirect()', 'source.nearestNormal', 'source.nearestFree'],
  'var source = new LonelyPlanetDirect();', [
    ...ordinary('source.normal(source.nearestNormal(t),r)', 'LonelyPlanetCore.evaluate(x).units()'),
    ['免费', 500, 'source.free(source.nearestFree(t),r)', 'LonelyPlanetCore.evaluate(x).units()']
  ], { shared: ['core/FactBits.java', 'core/MarySpins.java'] });

const lineWeights = '{100,100,100,100,100,100,100,100,20}';
for (const [id, name, floor, cap] of [[7200007, 'AlwaysUp', 5, 499], [7200024, 'WildCash', 5, 999], [7200043, 'LuckyLu', 1, 499]]) {
  const generate = flag => 'AlwaysUp.generate(game,r,' + flag + ',t,weights,' + floor + ',' + cap + ')';
  const evaluate = 'GameRuleCore.units(game,x)';
  register(id, 'lineslots', ['AlwaysUp.generate(', 'Game.' + name, lineWeights, ',' + floor + ',' + cap + ')'],
    'var game = Game.' + name + '; int[] weights=' + lineWeights + ';', [
      ...ordinary(generate(false), evaluate), ['Bonus', 100, generate(true), evaluate]
    ]);
}
const initial = '{0,145,221,300,349,455,5,8,7,16,22,37,47,86,146,4,4921}';
const arrowWeights = 'new int[]{0,8,17,25,29,26,1,1,100,100,1,2,3,3,4,0,147},' +
  'new int[][]{{0,6,4,10,7,4,4},{0,2,3,3,3,6,4}},new int[]{21,26},new int[][]{{0,0,0,1,1,1,0,1,0,0},{0,1,0,0,1,0,0,0,0,0}}';
const arrow = mode => 'GameRuleCore.generate(r,"' + mode + '",t,initial,' + arrowWeights + ',rewards)';
register(7200012, 'arrowslot', [initial, arrowWeights, 'GameRuleCore.generate('],
  'int[] initial=' + initial + '; var rewards = new GameRuleCore.Rewards(initial);', [
    ...ordinary(arrow('plain'), 'GameRuleCore.units(x)'),
    ['重转', 100, arrow('respin'), 'GameRuleCore.units(x)'],
    ['转盘', 100, arrow('wheel'), 'GameRuleCore.units(x)']
  ]);

// CP 各款实例生命周期沿用 Handler，有些在 getBetLog 内创建，有些随 Handler 常驻。
const bigFive = 'new BigFiveRealtimeSource(100,20,Map.of())';
const bigFiveEval = 'BigFiveEvaluator.evaluate(x.round()).totalUnits()';
register(8100001, 'bigfive', [bigFive, 'BigFiveRules.freeCount(', 'generate(freeCount,generateTarget,'], '', [
  ...ordinary(bigFive + '.generate(0,t,r)', bigFiveEval),
  ['自然免费10次', 100, bigFive + '.generate(10,t,r)', bigFiveEval],
  ...[1,2,3].map(mode => ['购买bm' + mode, 100, bigFive + '.generate(BigFiveRules.freeCount(' + mode + '),t,r)', bigFiveEval]),
  ['随机购买bm4', 100, bigFive + '.generate(BigFiveRules.freeCount(r.nextInt(1,4)),t,r)', bigFiveEval]
]);
for (const [id, name, params] of [[8000065,'Werewolf','100,20,Map.of(),0.1'], [8000085,'Canarinho','100,20,Map.of(),0.1'],
  [8100007,'Quetzalcoatl','100,Map.of(),0.5'], [8000081,'SambaCarnival','100,20,20,Map.of(),0.01']]) {
  const constructor = 'new ' + name + 'RealtimeSource(' + params + ')';
  const perCall = name === 'SambaCarnival';
  register(id, name.toLowerCase(), [constructor, '.generate(target,'], perCall ? '' : 'var source=' + constructor + ';',
    ordinary((perCall ? constructor : 'source') + '.generate(t,r)', name + 'Evaluator.evaluate(x.round()).totalUnits()'));
}
for (const [id, name, modes] of [[8100004, 'Capybara', ['RESPIN']], [8100005, 'FaCai', ['BONUS','FULLBOARD']]]) {
  const generate = mode => 'source.construct(t,"' + mode + '",r)';
  const evaluate = name + 'Core.evaluate(x).totalUnits()';
  register(id, name.toLowerCase(), ['new ' + name + 'Core(100,20)', 'SOURCE.construct(target,scenario,'],
    'var source = new ' + name + 'Core(100,20);', [
      ...ordinary(generate('NORMAL'), evaluate),
      ...modes.map(mode => [mode + '目标', 100, generate(mode), evaluate])
    ]);
}
const football = 'new SouthFootballManiaRealtimeSource(100,20,20,Map.of())';
const footballEval = 'SouthFootballManiaEvaluator.evaluate(x.round()).totalUnits()';
register(8000082, 'southfootballmania', [football, 'source.generateBonus(', 'source.generateOrdinary('], '', [
  ...ordinary(football + '.generateOrdinary(t,r)', footballEval),
  ['Bonus', 100, football + '.generateBonus(t,r)', footballEval]
]);
const guarani = 'new GuaraniGoldCore(100,20,new int[11],new int[]{100,100,100,100,100,100},3)';
register(8002590, 'guaranigold', [guarani, 'core.construct(target,'], '', [
  ...ordinary(guarani + '.construct(t,false,r)', 'GuaraniGoldCore.evaluate(x).units()'),
  ['加押', 100, guarani + '.construct(t,true,r)', 'GuaraniGoldCore.evaluate(x).units()']
]);
const emissary = 'new EmissaryRealtimeSource(100,20,Map.of())';
const emissaryEval = 'EmissaryEvaluator.evaluate(x.round()).totalUnits()';
register(8002530, 'emissary', [emissary, '.generate(effect,target,'], '', [
  ...ordinary(emissary + '.generate(0,t,r)', emissaryEval),
  ...[1,2].map(n => ['特效' + n, 100, emissary + '.generate(' + n + ',t,r)', emissaryEval])
]);
register(8001670, 'christmasgift', ['new ChristmasGiftRealtimeEngine()', 'ENGINE.construct(mode,targetUnits,'],
  'var engine = new ChristmasGiftRealtimeEngine(); var core = new GameRuleCore();', [
    ...ordinary('engine.construct(GameRuleCore.Mode.ORDINARY,t,r)', 'core.evaluate(x.round()).multiplier()'),
    ['圣诞礼物', 100, 'engine.construct(GameRuleCore.Mode.CHRISTMAS_GIFT_FEATURE,t,r)', 'core.evaluate(x.round()).multiplier()']
  ]);
register(8002100, 'mermaid', ['new MermaidRealtimeEngine()', 'ENGINE.construct(betType,targetOdds,'],
  'var engine = new MermaidRealtimeEngine();', [
    ...ordinary('engine.construct(1,t,r)', 'MermaidRules.evaluate(x.fact()).odds()'),
    ...[2,3].map(type => ['bet_type=' + type, 100, 'engine.construct(' + type + ',t,r)', 'MermaidRules.evaluate(x.fact()).odds()'])
  ]);

// 旧接口的 RoundUtil 已包含构造、计奖和投影。只报告完整入口耗时，不把读取结果字段冒充独立复算。
for (const [id, folder, generate, key] of [
  [8000002, 'junglekings', 'JungleKingsRoundUtil.generate(t,0.5,1,GameRuleCore.parseChessboards(null))', 'mul'],
  [8000042, 'luckydragon', 'LuckyDragonRoundUtil.generate(t,1.0,1,false)', 'poolRatio'],
  [8000043, 'luckywheel', 'LuckyWheelRoundUtil.generate(t,100.0,1)', 'poolRatio'],
  [8001400, 'blessing', 'BlessingRoundUtil.generate(t,1.0,1,3)', 'poolRatio'],
  [8002210, 'wukong', 'WuKongRoundUtil.generate(t,BigDecimal.valueOf(100),1)', 'poolRatio']
]) {
  register(id, folder, [generate.slice(0, generate.indexOf('(') + 1)], '',
    ordinary(generate, 'x.getBigDecimal("' + key + '").intValueExact()'), { combined: true });
}

export function adapterFor(game) {
  const entry = entries.get(String(game.id));
  return entry?.vendor === game.vendor ? entry : null;
}
