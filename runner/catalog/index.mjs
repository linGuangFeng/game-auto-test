import { readFile, readdir, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { candidateIds, loadRules } from './rules.mjs';
import { inspectHandler, javaSource, loadHandlers } from './handlers.mjs';

const common = 'hd-pg-common/src/main/java/com/hd/pg/common/business';
const registry = common + '/enums/game/GameIdEnum.java';
const vendors = { CQ9: 'Cq9', CP: 'Cp', BG: 'Bg' };

async function sourceFile(root, path) {
  return javaSource(path, await readFile(join(root, path), 'utf8'));
}

// 先以业务枚举建立关联，再读取厂商枚举的原厂号。CP 可共享 Handler 或资源目录。
function readGames(vendor, ids, aliases, protocols, warnings) {
  const names = new Map();
  for (const [i, line] of aliases.lines.entries()) {
    const match = /^\s*(\w+)\s*\(\s*(\w+)GameIDEnum\.(\w+)\s*\)/.exec(line);
    if (match?.[2] === vendors[vendor]) names.set(match[1], { key: match[3], ref: aliases.path + ':' + (i + 1) });
  }
  const records = new Map();
  for (const [i, line] of ids.lines.entries()) {
    const match = /^\s*(\w+)\s*\(\s*(\d+)[lL]?\s*,\s*"([^"]*)"\s*,\s*(?:null|"([^"]*)")\s*,\s*"(\w+)"\s*\)/.exec(line);
    if (!match) continue;
    const [, key, id, name, slug, bean] = match;
    records.set(key, { id, name, slug, bean, vendor, evidence: [ids.path + ':' + (i + 1)] });
  }
  const games = [];
  const known = new Set();
  for (const [i, line] of protocols.lines.entries()) {
    const match = /^\s*\w+\s*\(\s*GameIdEnum\.(\w+)\s*,\s*(.*)\)\s*[,;]/.exec(line);
    if (!match) continue;
    const alias = names.get(match[1]);
    const record = records.get(alias?.key);
    const ref = protocols.path + ':' + (i + 1);
    if (!record || known.has(record.id)) {
      warnings.push('业务 ID 映射缺失或重复 ' + ref);
      continue;
    }
    const game = { ...record, evidence: [...record.evidence, alias.ref, ref] };
    if (vendor === 'CP') {
      const data = /^(\d+)L,\s*(null|\d+L),\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]*)",\s*"([^"]*)"/.exec(match[2]);
      if (!data) {
        warnings.push('CP 取链信息不完整 ' + ref);
        continue;
      }
      const [, originId, rid, urlVer, apiType, aiPre, uriPre] = data;
      const shared = /GameIdEnum\.(\w+)\.getCode\(\)/.exec(match[2]);
      const shareGameId = shared ? records.get(names.get(shared[1])?.key)?.id : game.id;
      if (!shareGameId) warnings.push('CP 共享业务 ID 无法定位 ' + ref);
      Object.assign(game, { originId, rid: rid === 'null' ? null : rid.slice(0, -1), urlVer, apiType, aiPre, uriPre, shareGameId });
      // ExternalCpGameUrl 按平台枚举名分流旧版，不能按原厂编号的位数区分。
      if (apiType === 'V1' && urlVer === 'v1') game.initProtocol = match[1].startsWith('CP_SSR') ? 'V1_SSR' : 'V1_AUTH';
    } else {
      const values = [...match[2].matchAll(/"([^"]*)"/g)].map(value => value[1]);
      if (!values[0]) {
        warnings.push('原厂 ID 缺失 ' + ref);
        continue;
      }
      const [originId, language, ...aliases] = values;
      Object.assign(game, { originId, languages: language?.split(',') ?? [], aliases });
    }
    known.add(game.id);
    games.push(game);
  }
  for (const item of records.values()) {
    if (!known.has(item.id)) warnings.push(vendor + ' 未完成业务 ID 关联 ' + item.id);
  }
  if (!games.length || names.size !== games.length) {
    warnings.push(vendor + ' 实际关联 ' + games.length + ' 款，业务枚举 ' + names.size + ' 项，请核实源码完整性');
  }
  return games;
}

async function demoIndex(root, vendor, warnings) {
  if (!root) return [];
  // CP 仅允许按 server-api 下单款目录查 Java。generator 要在核实本款 Controller 后再按需检查。
  const sections = vendor === 'CP' ? ['server-api'] : ['server-api', 'protocol', 'core', 'generator', 'reports'];
  return Promise.all(sections.map(async section => {
    const dir = resolve(root, section);
    const matches = new Map();
    try {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.includes('-') || /\.(?:OLDDELETE|bak)(?:\.|$)/i.test(entry.name)) continue;
        const id = entry.name.split('-', 1)[0].toLowerCase();
        if (!matches.has(id)) matches.set(id, []);
        matches.get(id).push(join(dir, entry.name));
      }
    } catch (error) {
      warnings.push(vendor + ' 无法读取 demo ' + section + ' (' + error.code + ')');
    }
    return { section, matches };
  }));
}

async function demosFor(game, index, warnings) {
  const paths = [];
  const conflicts = [];
  // CpGameEnum 中的 oid 是协议 ID，rid 才是资源目录 ID。旧接口部分游戏未配置 rid。
  const key = (game.rid ?? game.originId).toLowerCase();
  for (const { section, matches } of index) {
    const candidates = [];
    for (const path of matches.get(key) ?? []) {
      if (game.vendor !== 'CP') candidates.push(path);
      else {
        const src = join(path, 'src');
        if ((await stat(src).catch(() => null))?.isDirectory()) candidates.push(src);
      }
    }
    if (candidates.length > 1) {
      conflicts.push(...candidates);
      const folders = candidates.map(path => basename(game.vendor === 'CP' ? dirname(path) : path));
      warnings.push(game.vendor + ' ' + game.id + ' 的 demo 不唯一 ' + section + ' 下有 ' + folders.join('、') + '，未选取任何候选');
    } else paths.push(...candidates);
  }
  return { demoPath: paths[0] ?? '', demoPaths: paths, demoConflicts: conflicts };
}

export async function discoverCatalog({ sourceRoot, rulesRoot, casesRoot, demos = {} }) {
  const warnings = [];
  const rules = await loadRules(rulesRoot, casesRoot);
  const aliases = await sourceFile(sourceRoot, registry);
  const results = await Promise.all(Object.entries(vendors).map(async ([vendor, prefix]) => {
    const idPath = common + '/enums/game/id/' + prefix + 'GameIDEnum.java';
    const protocolPath = common + '/util/' + vendor.toLowerCase() + 'game/' + prefix + 'GameEnum.java';
    const [ids, protocols, handlers, index] = await Promise.all([
      sourceFile(sourceRoot, idPath), sourceFile(sourceRoot, protocolPath),
      loadHandlers(sourceRoot, vendor, warnings), demoIndex(demos[vendor], vendor, warnings)
    ]);
    const games = readGames(vendor, ids, aliases, protocols, warnings);
    const catalog = await Promise.all(games.map(async game => {
      const info = inspectHandler(game.bean, handlers);
      if (!info.handler) warnings.push(vendor + ' ' + game.id + ' 未找到 Handler ' + game.bean);
      const refs = info.sourceEvidence.map(item => item.ref).concat(Object.values(info.featureEvidence));
      return {
        ...game, ...info, ...await demosFor(game, index, warnings),
        evidence: [...new Set([...game.evidence, ...refs])],
        ruleIds: candidateIds(rules, game, info.base)
      };
    }));
    const missing = catalog.filter(game => !game.demoPath && !game.demoConflicts.length);
    if (index.length && missing.length) {
      const targets = missing.map(game => vendor === 'CP' ? game.id + ' → ' + (game.rid ?? game.originId) + '-*/src' : game.id);
      warnings.push(vendor + ' 未定位 demo 目录 ' + (vendor === 'CP' ? 'server-api 下 ' : '') + targets.join('、'));
    }
    return catalog;
  }));
  const games = results.flat().sort((a, b) => Number(a.id) - Number(b.id));
  return { games, rules, warnings: warnings.sort() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
    process.stdout.write(JSON.stringify(await discoverCatalog(options)) + '\n');
  } catch (error) {
    process.stderr.write('目录发现失败 ' + error.message + '\n');
    process.exitCode = 1;
  }
}
