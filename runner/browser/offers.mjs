import { javaSource } from '../catalog/handlers.mjs';

// 只保留初始化协议中与费用有关的明确字段。面板仍需单独确认基础总注和本次实扣。
const features = new Set(['bonus_buy', 'freespin_buy', 'bonus_chance', 'freespin_chance', 'freespin_and_bonus_chance']);

export function initializedOffers(options) {
  if (!options) return;
  const { feature_multipliers: fees, disabled_features: disabled } = options.feature_options || {};
  const offers = [];
  if (fees && Array.isArray(disabled)) {
    // 有 base_bet 的合同按基准份额报价，另一种按百分比报价。
    const base = fees.base_bet ?? 100;
    if (!Number.isSafeInteger(base) || base <= 0) return [];
    for (const [feature, price] of Object.entries(fees)) {
      if (!features.has(feature) || disabled.includes(feature)) continue;
      const kind = feature.endsWith('_chance') ? 'EXTRA' : 'BUY';
      const tiers = typeof price === 'number' ? [[undefined, price]] :
        price && typeof price === 'object' && !Array.isArray(price) ? Object.entries(price) : [];
      for (const [level, fee] of tiers) {
        if (level !== undefined && !/^\d{1,3}$/.test(level)) continue;
        if (!Number.isSafeInteger(fee) || fee <= 0 || fee * 100 % base) continue;
        const id = level === undefined ? feature : feature + ':' + level;
        offers.push({ rule: '初始化', kind, id, ratio: fee / base, name: id, feature, level });
      }
    }
    return offers;
  }
  const ratio = options.buy_feature_value;
  if (Number.isSafeInteger(ratio) && ratio > 0) {
    return [{ rule: '初始化', kind: 'BUY', id: 'buy_feature', ratio, name: '购买特色玩法' }];
  }
}

// 同一缩进的结束括号界定方法体，避免跟进本款之外或下一方法中的参数分支。
function method(text, name) {
  const declaration = '^([ \\t]*)(?:public|private|protected)\\s+(?:static\\s+)?\\w+\\s+' + name;
  return text.match(new RegExp(declaration + '\\([^{}]*\\)\\s*\\{([\\s\\S]*?)\\n\\1\\}', 'm'))?.[2];
}

// 读取实际参与扣款的配置字段、购买指令和子模式。只认本款 Handler 及其引用的规则类。
function configuredPurchase(game, sources) {
  const handler = sources.find(file => file.kind === '业务' && file.path === game.handler);
  if (!handler) return;
  const text = javaSource(handler.path, handler.text).source;
  const charge = method(text, 'getBetScore');
  const calculation = charge?.match(/if\s*\((\w+)\(dto\)\)\s*\{\s*\w+\s*=\s*Math\.multiplyExact\(\w+,\s*(\w+)\(cfgGame\)\)/);
  if (!calculation) return;
  const rate = method(text, calculation[2]);
  if (!rate?.includes('gameConfig(cfgGame).getJSONObject("game_info")') ||
      !rate.includes('getInt("buy_free_multiplier")')) return;
  const check = method(text, calculation[1]);
  const guard = check?.match(/if\s*\(type\s*!=\s*(\w+)\)\s*throw [^;]+;\s*(\w+)\(dto\);\s*return true;/);
  if (!guard || !check.includes('getInt("type")')) return;
  const type = text.match(new RegExp('\\bint\\s+' + guard[1] + '\\s*=\\s*(\\d+);'))?.[1];
  const choice = method(text, guard[2]);
  const allowed = choice?.match(/if\s*\(type == null \|\| (type != \d+(?: && type != \d+)*)\) throw/);
  if (!type || !choice?.includes('getInt("game_type")') || !allowed) return;
  const variants = allowed[1].match(/\d+/g);
  const alternate = check.includes('if (type == null) type = dto.getOtherParams().getInt("bet_type")');
  const fallback = rate.match(/if\s*\(configured != null && configured > 0\) return configured;\s*return (\w+)\.(\w+);/);
  let base;
  if (fallback) {
    const file = sources.find(item => item.kind === '业务' && item.path.endsWith('/' + fallback[1] + '.java'));
    const value = file && javaSource(file.path, file.text).source.match(new RegExp('\\bint\\s+' + fallback[2] + '\\s*=\\s*(\\d+);'));
    if (value) base = Number(value[1]);
  }
  // initialData 和扣款使用同一运营商、游戏 ext2 合并值。未收到成功的本款应答不使用默认倍率。
  return payload => {
    const info = payload?.data?.game_info;
    if (payload?.code !== 0 || payload.result !== 0 || String(info?.gid) !== game.originId) return [];
    const configured = info.buy_free_multiplier;
    if (configured != null && (!['number', 'string'].includes(typeof configured) || !/^-?\d+$/.test(String(configured)))) return [];
    const ratio = Number(configured) > 0 ? Number(configured) : base;
    if (!Number.isSafeInteger(ratio) || ratio <= 0) return [];
    return variants.map(value => ({
      rule: '初始化', kind: 'BUY', id: 'type=' + type + '&game_type=' + value, name: 'game_type=' + value,
      fields: { type, game_type: value }, alternate, ratio
    }));
  };
}

export function matchesOffer(entry, values) {
  const { type, game_type } = entry.fields;
  const actual = values.type ?? (entry.alternate ? values.bet_type : undefined);
  return actual === type && (values.bet_type === undefined || values.bet_type === type) && values.game_type === game_type;
}

// 对象按协议中的 bm 键取价，数组按已有扣款合同的档位顺序对照。不能从下标猜测购买指令。
export function quoteReader({ game, modeSources = [], declared = [], ai } = {}) {
  const ssr = game?.apiType === 'V2_SSR' && configuredPurchase(game, modeSources);
  const prices = declared.filter(entry => entry.rule === '扣款合同' && /^bm=\d+$/.test(entry.id));
  return {
    requiresQuote: !!ssr,
    forRequest(path, body, query) {
      if (game?.vendor === 'BG' && path.includes('/bg/api/' + game.originId + '/')) {
        return payload => initializedOffers(payload?.options ?? payload?.response?.options);
      }
      if (game?.vendor !== 'CP') return;
      const params = new URLSearchParams(body);
      function parameter(name) {
        const values = new Set([...params.getAll(name), ...(query?.getAll(name) ?? [])]);
        if (values.size === 1) return values.values().next().value;
      }
      if (parameter('gid') !== game.originId) return;
      // SSR initialData 按 ai 选择商户并区分同原厂号的业务款，必须与本次启动链接相同。
      if (ssr && path === '/cp/config/initialData' && ai?.startsWith(game.aiPre) &&
          /^\d+$/.test(ai.slice(game.aiPre.length)) && parameter('ai') === ai) return ssr;
      if (game.apiType === 'V2_AUTH' && prices.length && /^\/cp\/api\/v1\/[^/]+\/config(?:-v2)?$/.test(path)) {
        return payload => {
          const buy = payload?.data?.buy;
          if (buy === undefined) return;
          if (payload.code !== 200 || !buy || typeof buy !== 'object' || Object.keys(buy).length !== prices.length) return [];
          const fees = Array.isArray(buy) ? buy : prices.map(entry => buy[entry.id.slice('bm='.length)]);
          if (!fees.every(value => Number.isSafeInteger(value) && value > 0)) return [];
          return prices.map((entry, index) => ({ ...entry, ratio: fees[index] }));
        };
      }
    }
  };
}

// 仅解析单一收费条件和直接乘数。动态运营商配置、多个同名常量或不明确的方式保留缺口。
function singlePurchase(text, charge, rules, offer) {
  function constant(name) {
    if (/^\d+$/.test(name)) return name;
    if (!name) return;
    const pattern = new RegExp('\\b' + name + '\\s*=\\s*(?:new BigDecimal\\(")?(\\d+(?:\\.\\d+)?)(?:"\\))?\\s*[,;]', 'g');
    const values = Array.from(rules.matchAll(pattern), match => match[1]);
    if (values.length === 1) return values[0];
  }
  if (text.includes('getInt("bm"')) {
    const mode = charge.match(/buyMode\(dto\)\s*!=\s*(\d+)\)\s*return super\.getBetScore/);
    const positive = charge.match(/buyMode\s*>\s*0\s*\?\s*(\d+)\s*:\s*1\b/);
    if (mode) offer('bm', mode[1], constant('BUY_MULTIPLIER'));
    if (positive) offer('bm', 'positive', positive[1]);
  }
  const direct = charge.match(/getInt\("(type|bet_type)",\s*1\)\s*==\s*(\d+)\s*\?\s*(\d+)L?\s*:\s*1L?\b/);
  if (direct) offer(direct[1], direct[2], direct[3]);
  const test = charge.match(/\b(buy\w*|isFeatureBuy)\(dto\)/);
  if (!test) return;
  const predicate = method(text, test[1]);
  if (!predicate) return;
  const fixed = predicate.match(/Integer\.valueOf\((\d+|FEATURE_BUY_TYPE)\)\.equals\(dto\.getOtherParams\(\)\.getInt\("(type|bet_type)"\)\)/);
  if (fixed) {
    const value = fixed[1] === 'FEATURE_BUY_TYPE' ? text.match(/\bFEATURE_BUY_TYPE\s*=\s*(\d+);/)?.[1] : fixed[1];
    const ratio = charge.match(/(?:\)\s*\*|betScore\s*\*=|int multiplier\s*=)\s*(\d+);/);
    if (value && ratio) offer(fixed[2], value, ratio[1]);
  }
  const request = predicate.match(/(requested(?:Bet)?Type)\(dto\)\s*==\s*(?:\w+\.)?(\w+)/);
  const rate = charge.match(/multiplyExact\(baseBet,\s*\w+\.(BUY_\w+_MULTIPLE)\)/);
  if (request && rate) {
    const field = method(text, request[1])?.match(/getInt\("(type|bet_type)"/)?.[1];
    const value = constant(request[2]);
    if (field && value) offer(field, value, constant(rate[1]));
  }
}

// 按本款 Handler 的扣款方法识别明确的协议分档。没有取值与倍率的映射时不自行编号。
export function sourceOffers(game, sources) {
  const handler = sources.find(file => file.kind === '业务' && file.path === game.handler);
  if (!handler) return [];
  const text = javaSource(handler.path, handler.text).source;
  const charge = method(text, 'getBetScore');
  if (!charge) return [];
  const entries = [];
  function offer(key, value, ratio, kind = 'BUY') {
    if (!ratio || !Number.isFinite(+ratio) || +ratio <= 0) return;
    const id = key + '=' + value;
    entries.push({ rule: '扣款合同', kind, id, ratio: +ratio, name: id });
  }
  const files = sources.filter(file => file.kind === '业务' && /Rules\.java$/.test(file.path) &&
    charge.includes(file.path.split('/').at(-1).slice(0, -5) + '.')).map(file => javaSource(file.path, file.text).source);
  singlePurchase(text, charge, files.join('\n'), offer);
  if (files.length === 1) switchPrices(text, charge, files[0], offer);
  // 只有购买与加押在请求中分别显式标记时，才按各自的扣款分支计算。
  if (text.includes('"ReelPay"') && text.includes('"IsExtraBet"') && charge.includes('GameFbEnum.mustReward')) {
    const buy = charge.match(/return Math\.multiplyExact\(CoreUtils\.mulRatio\([^;]+\),\s*(\d+)L\);/);
    const extra = charge.match(/equals\(dto\.getAb\(\)\)[\s\S]+?multiply\(new BigDecimal\("([\d.]+)"\)\)/);
    if (buy) offer('ReelPay', 'positive', buy[1]);
    if (extra) offer('IsExtraBet', '1', extra[1], 'EXTRA');
  }
  if (text.includes('getStr("bm")') && charge.includes('.debitAmount(')) {
    for (const rules of files) {
      const offset = rules.match(/BUY\.get\(buyMode\s*-\s*(\d+)\)/);
      const fees = rules.match(/\bBUY\s*=\s*List\.of\(([\d,\s]+)\)/);
      if (offset && fees) fees[1].split(',').forEach((fee, i) => offer('bm', +offset[1] + i, fee));
    }
  }
  if (/switch\s*\(buyType\(dto\)\)/.test(charge) && text.includes('getInt("type")')) {
    for (const [, value, ratio] of charge.matchAll(/case\s+(\d+)\s*->\s*(\d+);/g)) offer('type', value, ratio);
  }
  if (charge.includes('getInt("bet_type")')) {
    for (const [, value, symbol] of charge.matchAll(/entry\s*==\s*(\d+)\s*\?\s*\w+\.(BUY_\w+_MULTIPLIER)\b/g)) {
      for (const rules of files) {
        const constant = rules.match(new RegExp('\\b' + symbol + '\\s*=\\s*(\\d+)\\b'));
        if (constant) offer('bet_type', value, constant[1]);
      }
    }
  }
  if (charge.includes('entryType(dto)') && charge.includes('.charge(')) {
    const purchase = text.match(/if\s*\(([^;{}]+)\)\s*dto\.setFb\(GameFbEnum\.MUST_REWARD/);
    const types = new Set(Array.from((purchase?.[1] || '').matchAll(/\btype\s*==\s*(\d+)/g), match => match[1]));
    for (const rules of files) {
      const multiplier = rules.match(/\bcharge\([^{}]+\)\s*\{[^{}]+switch\s*\(betType\)\s*\{([^}]+)\}/);
      if (!multiplier) continue;
      for (const [, value, ratio] of multiplier[1].matchAll(/case\s+(\d+)\s*->\s*new BigDecimal\("([\d.]+)"\)/g)) {
        if (types.has(value)) offer('type', value, ratio);
      }
    }
  }
  return new Set(entries.map(entry => entry.id)).size === entries.length ? entries : [];
}

// 扣款方法将请求值原样传给规则类的 switch。只提取明确属于购买的常数分支，
// 不把其余收费分支猜成加押，后者需单独核对玩法依据。
function switchPrices(text, charge, rules, offer) {
  const input = charge.match(/\bint\s+(\w+)\s*=[^;]*\.getInt\("(bm|bet_type|type)",\s*\d+\);/);
  const call = charge.match(/\b\w+Rules\.(buyMultiplier|costMultiplier)\((\w+)\)/);
  if (!input || !call || input[1] !== call[2]) return;
  const declaration = new RegExp('\\b' + call[1] + '\\s*\\(int\\s+(\\w+)\\)\\s*\\{\\s*return\\s+switch\\s*\\(\\1\\)\\s*\\{([^{}]+)\\}');
  const body = rules.match(declaration)?.[2];
  if (!body) return;
  const field = input[2];
  const purchase = text.match(/\bboolean\s+purchase\s*=\s*(\w+)\s*>=\s*(\d+)\s*&&\s*\1\s*<=\s*(\d+)\s*;/);
  const positive = call[1] === 'buyMultiplier' && field === 'bm' &&
    /getInt\("bm",\s*0\)\s*>\s*0\)\s*dto\.setFb\(GameFbEnum\.MUST_REWARD/.test(text);
  for (const [, value, literal] of body.matchAll(/\bcase\s+(\d+)\s*->\s*([^;]+);/g)) {
    const rate = literal.match(/^(?:BigDecimal\.valueOf\((\d+(?:\.\d+)?)\)|new BigDecimal\("(\d+(?:\.\d+)?)"\)|(\d+))$/);
    if (!rate) continue;
    if ((positive && +value > 0) || (purchase && purchase[1] === input[1] && +value >= +purchase[2] && +value <= +purchase[3])) {
      offer(field, value, rate[1] || rate[2] || rate[3]);
    }
  }
}
