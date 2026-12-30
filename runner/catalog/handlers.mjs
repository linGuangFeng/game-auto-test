import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const services = 'hd-pg-app/hd-pg-app-service/src/main/java/com/hd/pg/appservice/business/service/game';
const apiBase = 'hd-pg-app/hd-app-games/hd-pg-app-game-base/src/main/java/com/hd/pg/appapi/business/service/GameApiHandler.java';

// 留住原始行号，同时去掉注释中的旧逻辑。字符串中出现的斜线不是 Java 注释。
export function javaSource(path, text) {
  const source = text.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    value => value.startsWith('/') ? value.replace(/[^\n]/g, ' ') : value);
  const lines = source.split(/\r?\n/);
  const code = source.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
    value => value.replace(/[^\n]/g, ' '));
  function find(pattern, includeStrings = false) {
    const data = includeStrings ? source : code;
    const index = data.search(pattern);
    return index < 0 ? '' : path + ':' + data.slice(0, index).split('\n').length;
  }
  return { path, source, code, lines, find };
}

async function listJava(root, dir) {
  const files = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = dir + '/' + entry.name;
    if (entry.isDirectory()) files.push(...await listJava(root, path));
    else if (entry.isFile() && /(?:Handler|Pool)\.java$/.test(entry.name)) files.push(path);
  }
  return files;
}

// 只跟进具体 Handler 调用的解码器，避免扫描整个游戏仓库。某些缓存成员可采用多种编码，
// 支持种子解码仅标记能力，不据此把全池判作种子回放。
async function readDecoder(root, vendor, entry) {
  if (vendor === 'BG') return;
  const call = vendor === 'CQ9'
    ? /\b(\w+Core)\.decode(?:Local)?\s*\(\s*member\b/
    : /\b(\w+RoundUtil)(?:\.|::)fromCached\b/;
  const name = call.exec(entry.code)?.[1];
  if (!name) return;
  const imported = [...entry.code.matchAll(/\bimport\s+(com\.hd\.pg\.appapi\.business\.vo\.(?:cq9game|cpgame)\.[\w.]+);/g)]
    .find(item => item[1].endsWith('.' + name));
  if (!imported) return;
  const relative = imported[1].replaceAll('.', '/') + '.java';
  const paths = ['hd-pg-app/hd-app-games/hd-pg-app-game-' + vendor.toLowerCase()];
  if (vendor === 'CP') paths.push('hd-pg-app/hd-pg-app-api');
  for (const module of paths) {
    const path = module + '/src/main/java/' + relative;
    try {
      const decoder = javaSource(path, await readFile(join(root, path), 'utf8'));
      if (vendor === 'CQ9') {
        entry.seedRef = decoder.find(/\bRoundSeed\.decode(?:Extra|High)?\s*\(|\breturn\s+decodeSeed\s*\(/);
      } else {
        entry.freeRef = decoder.find(/\bfrees\.put\s*\(|\b(?:freeRounds|freeSpins|freeTimes|freeCount)\s*=/);
      }
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

export async function loadHandlers(root, vendor, warnings) {
  const paths = await listJava(root, services + '/' + vendor.toLowerCase());
  if (vendor === 'CP') paths.push(apiBase);
  const beans = new Map();
  const classes = new Map();
  for (let offset = 0; offset < paths.length; offset += 12) {
    const batch = await Promise.all(paths.slice(offset, offset + 12).map(async path => {
      try {
        const entry = javaSource(path, await readFile(join(root, path), 'utf8'));
        await readDecoder(root, vendor, entry).catch(error => warnings.push('无法核实解码器 ' + path + ' (' + error.code + ')'));
        return entry;
      } catch (error) {
        warnings.push('未能读取 ' + path + ' (' + error.code + ')');
      }
    }));
    for (const entry of batch) {
      if (!entry) continue;
      const declaration = /\bclass\s+(\w+)(?:<[^{}]*?>)?(?:\s+extends\s+(\w+))?/.exec(entry.code);
      if (!declaration) continue;
      const [, name, base] = declaration;
      entry.base = base;
      classes.set(name, entry);
      const service = /@(?:Service|Component)\b(?:\s*\(\s*(?:value\s*=\s*)?"([^"]+)")?/.exec(entry.source);
      if (!service) continue;
      const bean = service[1] || name[0].toLowerCase() + name.slice(1);
      if (beans.has(bean)) {
        warnings.push('同名 Handler 无法定位 ' + bean);
        beans.set(bean, null);
      } else beans.set(bean, entry);
    }
  }
  return { beans, classes };
}

// 仅记录可定位的取局调用。配置的 usesRuntimeGeneration、键名与类名均不能证明结果来源。
function inspectSource(handler, classes) {
  const sourceEvidence = [];
  const record = (kind, ref) => {
    if (ref) sourceEvidence.push({ kind, ref });
  };
  const zero = handler.find(/(?:\.|::)(?:independentLoss|generateIndependentLoss)\b/);
  const generated = handler.find(/\.(?:generate|generateAtOrBelow|construct|constructAtOrBelow|generateBonus|generateOrdinary)\s*\(|\b(?:source|direct)\.(?:free|normal)\s*\(/);
  const pool = handler.find(/\b(?:readPoolMember|randomGetBetLogBytes|readRandomRawMember)\s*\(|\bredis\.execute\s*\(|\bsuper\.(?:randomGetBetLog|getBetLogOfMaliMust|getBetLog)\s*\(|(?:\.|::)fromCached(?:Compact)?\b|\bMagicScroll2Pool\.fetch\s*\(|\bcachedAtMost\([^)]*redis/);
  const seed = handler.find(/\bSeedRound\.evaluate\s*\(|\b\w+SeedCodec\.replay\s*\(/);
  if (pool) record('缓存', pool);
  if (seed) record('种子回放', seed);
  if (handler.find(/\bMagicScroll2Pool\.fetch\s*\(/)) {
    record('种子回放', classes.get('MagicScroll2Pool')?.find(/\bMagicScroll2SeedCodec\.replay\s*\(/));
  }
  record('实时生成', generated);
  record('独立零奖', zero);
  record('实时收集', handler.find(/\b\w+RuntimeUtil\.(?:completeCoin|collectCoin|addScatter)\s*\(/));

  if (!handler.find(/\bString\s+getBetLog\s*\(/)) {
    const base = classes.get(handler.base);
    if (handler.base === 'CpGameBaseV2ApiHandler' && handler.find(/\bsuper\s*\(\s*CpGameEnum\./)) {
      record('缓存', base?.find(/\bCpBatchRoundUtil\.fromCached\s*\(/));
      const enabled = handler.find(/\bgenerateOrdinaryZero\s*\(\s*\)\s*\{\s*return\s+true\b/);
      if (enabled && base?.find(/\bCpBatchRoundUtil\.independentLoss\s*\(/)) record('独立零奖', enabled);
    } else if (handler.base === 'CpGameBaseApiHandler' && base?.base === 'GameApiHandler' &&
               !base.find(/\bString\s+getBetLog\s*\(/)) {
      record('缓存', classes.get('GameApiHandler')?.find(/\bString\s+getBetLog\s*\([^)]*\)\s*\{\s*[^;]*?randomGetBetLog\s*\(/));
    }
  }
  const has = kind => sourceEvidence.some(item => item.kind === kind);
  const replay = has('种子回放');
  const cache = has('缓存');
  const live = has('实时生成');
  const mixed = (cache || replay) && (live || has('独立零奖') || has('实时收集'));
  const source = mixed ? '混合' : replay ? '种子回放' : cache ? '缓存' : live ? '实时生成' : '待核实';
  return { source, sourceEvidence };
}

// 无匹配表示缺少静态证据，不表示该玩法不存在。保留每项命中位置供单款复核。
const featureChecks = [
  ['购买', /(?:\bsetFb\([^;]*\bGameFbEnum\.MUST_REWARD\b|"(?:bonus_buy|freespin_buy)"|\b(?:buy|featureBuy|purchase)\s*=|\bisFeatureBuy\s*\()/],
  ['加押', /"(?:bonus_chance|freespin_chance|freespin_and_bonus_chance)"|\bGameAbEnum\.\w+/],
  ['Bonus', /\bbonusSource\.generateAtOrBelow\b|\bbuildBonusRound\s*\(|"(?:BONUS|bonus_buy|natural-bonus)"|\bboolean\s+bonus\s*=|\bENTRY_BONUS\b/],
  ['免费', /"(?:freespin_buy|freespin_params|FREE_PENDING|FREE_ISSUED)"|\b(?:freeCount|freeTurns|freeSpins|freeRounds)\s*=|\b(?:fact|eval|source|direct)\.free\s*\(|\bboolean\s+free\s*=/],
  ['玛丽', /\b(?:GameRewardGradeEnum\.MALI\d*|MARY_MIN_UNITS|MIN_MARY_UNITS)\b|\bboolean\s+mary\s*=|\b(?:isMaryGuarantee|isMaLi)\s*\(|if\s*\(GameRewardGradeEnum\.isMali\(/],
  ['选择', /"(?:requiresChoice|WAIT_SELECTION|WAIT_CHOICE|select_bonus)"|"giant_symbol",\s*"high_symbols"|\b(?:timeSelected|multiplierSelected)\s*=/],
  ['猜牌', /"gamble"|\b(?:handleGamble|applyGamble)\s*\(/],
  ['重转', /"(?:respin|RESPIN)"|\b(?:isRespin|getRespinCount)\s*\(/]
];

export function inspectHandler(bean, handlers) {
  const entry = handlers.beans.get(bean);
  if (!entry) return { handler: '', source: '待核实', sourceEvidence: [], features: [], featureEvidence: {} };
  const featureEvidence = {};
  for (const [feature, pattern] of featureChecks) {
    const ref = entry.find(pattern, true);
    if (ref) featureEvidence[feature] = ref;
  }
  if (entry.freeRef && !featureEvidence['免费']) featureEvidence['免费'] = entry.freeRef;
  if (entry.seedRef) featureEvidence['种子回放'] = entry.seedRef;
  const rpcInit = entry.find(/\bgetCommand\s*\(/) && entry.find(/\.get\(\s*"jsonrpc"\s*\)/, true) &&
    entry.find(/"init"\.equals\(\s*\w+\.get\(\s*"method"\s*\)\s*\)/, true);
  return {
    handler: entry.path, base: entry.base, ...inspectSource(entry, handlers.classes),
    ...(rpcInit ? { initProtocol: 'JSON_RPC' } : {}),
    features: Object.keys(featureEvidence), featureEvidence
  };
}
