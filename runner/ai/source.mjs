import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { TaskError } from './codex.mjs';

export function redact(value) {
  let text = String(value ?? '');
  for (const key of ['GAME_TEST_OPERATOR_TOKEN', 'GAME_TEST_PLAYER']) {
    const secret = process.env[key];
    if (secret && secret.length >= 5) text = text.replaceAll(secret, '[已隐藏]');
  }
  return text.replace(/-----BEGIN [^-]+-----[\s\S]*?(?:-----END [^-]+-----|$)/gi, '[已隐藏]')
    .replace(/https?:\/\/[^\s"')]+/gi, '[链接]')
    .replace(/((?:operator_token|user_token|token|secret|password|authorization|cookie|sessionId)\s*["']?\s*[:=]\s*["']?)[\w+/.=-]{6,}/gi, '$1[已隐藏]')
    .replace(/\b[A-F0-9]{32,}\b/gi, '[已隐藏]');
}

export function safeFile(root, path, checkParents = true) {
  if (!root || !isAbsolute(root) || !path || isAbsolute(path) || /[:\\]/.test(path)) return;
  const parts = path.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return;
  if (checkParents) {
    let parent = root;
    for (const part of parts.slice(0, -1)) {
      parent = join(parent, part);
      if (!lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) return;
    }
  }
  const current = join(root, path);
  const stat = lstatSync(current, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink > 1 || stat.size > 2_000_000) return;
  if (relative(realpathSync.native(root), realpathSync.native(current)).split(sep).join('/') !== path) return;
  return current;
}

function read(root, path) {
  // 读共享盘依靠最终物理路径核对，避免对每份源码反复查询每层父目录。
  const file = safeFile(root, path, false);
  return file ? readFileSync(file, 'utf8') : '';
}

function list(dir) {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir, { withFileTypes: true });
}

function javaFiles(root, base, depth = 0) {
  const paths = [];
  for (const item of list(join(root, base))) {
    const path = base + '/' + item.name;
    if (item.isDirectory() && depth < 9 && /^[\w]+$/.test(item.name)) {
      paths.push(...javaFiles(root, path, depth + 1));
    } else if (item.isFile() && /^[\w]+\.java$/.test(item.name)) paths.push(path);
  }
  return paths;
}

function demoSources(game, root, add, files, unique) {
  const cp = game.vendor === 'CP';
  const id = String((cp && game.rid) || game.originId).toLowerCase();
  if (!root || !isAbsolute(root) || basename(root).toLowerCase() !== game.vendor.toLowerCase() + 'game') return;
  if (game.demoConflicts?.length || !/^[\w-]+$/.test(id)) return;
  const locations = game.demoPaths ?? (game.demoPath ? [game.demoPath] : []);
  for (const dir of locations) {
    if (!isAbsolute(dir)) continue;
    const [section, folder, src, ...rest] = relative(root, dir).split(sep);
    if (!folder?.toLowerCase().startsWith(id + '-') || rest.length || /\.(?:bak|OLDDELETE)(?:\.|$)/i.test(folder)) continue;
    if (cp ? section !== 'server-api' || src !== 'src' : !['server-api', 'core', 'generator'].includes(section) || src) continue;
    const include = part => {
      const base = part + '/' + folder + '/src/main/java';
      for (const file of javaFiles(root, base)) add('Demo', root, file, unique);
    };
    include(section);
    if (cp && files.some(f => f.kind === 'Demo') &&
        !files.some(f => f.kind === 'Demo' && /\b(?:class|record)\s+\w*(?:Rules|Core|Generator)\b/.test(f.text))) {
      include('generator');
    }
  }
}

function template(root, path) {
  const raw = read(root, path);
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), (key, value) =>
      /token|auth|session|player|account|secret|password|cookie|address|domain|url|^t$|^uid$|^user/i.test(key)
        ? '[已隐藏]' : value);
  } catch { return ''; }
}

const common = 'hd-pg-common/src/main/java/com/hd/pg/common/business/';
const service = 'hd-pg-app/hd-pg-app-service/src/main/java/com/hd/pg/appservice/business/service/game/';
const api = '/src/main/java/com/hd/pg/appapi/business/vo/';
const project = 'hd-pg-app/';
const vendors = { CQ9: 'Cq9', CP: 'Cp', BG: 'Bg' };

export function context(job) {
  const { game, sourceRoot, demoRoot, rulesRoot } = job;
  const prefix = vendors[game.vendor];
  const v = game.vendor.toLowerCase();
  if (!prefix || !/^\d+$/.test(game.id) || !/^[\w-]+$/.test(game.originId)) {
    throw new TaskError('缺少已核实的厂商、业务 ID 或原厂 ID。');
  }
  const handler = (game.handler || '').replaceAll('\\', '/');
  const name = basename(handler, '.java');
  const subpath = handler.slice((service + v + '/').length);
  const validPath = handler.startsWith(service + v + '/') && (subpath === name + '.java' ||
    (v === 'cp' && (subpath === 'ssr/' + name + '.java' || subpath === 'crazy/' + name + '.java')));
  const ids = common + 'enums/game/id/' + prefix + 'GameIDEnum.java';
  const mapping = common + 'util/' + v + 'game/' + prefix + 'GameEnum.java';
  const idRows = read(sourceRoot, ids).split('\n');
  const java = validPath && /^[\w]+GameApiHandler$/.test(name) && name.startsWith(prefix)
    ? read(sourceRoot, handler) : '';
  const bean = java.match(/@Service\(\s*"([\w]+)"\s*\)/)?.[1] || name.charAt(0).toLowerCase() + name.slice(1);
  const matches = idRows.filter(line => line.includes('"' + bean + '"'));
  const row = matches.find(line => line.includes('(' + game.id + 'L,'));
  const key = row?.trim().split('(')[0];
  const ref = key && read(sourceRoot, mapping).split('\n').find(line =>
    line.includes('GameIdEnum.' + game.vendor + '_' + key + ',') &&
    (line.includes('"' + game.originId + '"') || line.includes(', ' + game.originId + 'L,')));
  const unique = Boolean(ref && matches.length === 1 && java.includes('class ' + name + ' '));
  const files = [];
  function add(kind, root, path, writable, text = read(root, path)) {
    if (text && !text.includes('\uFFFD')) files.push({ id: 'F' + (files.length + 1), kind, root, path, text, writable });
  }
  if (java) add('业务', sourceRoot, handler, unique, java);
  const slug = name.slice(prefix.length, -'GameApiHandler'.length).toLowerCase();
  const imports = [...java.matchAll(/import com\.hd\.pg\.appapi\.business\.vo\.(\w+game)\.(\w+)\./g)];
  const packages = new Set(imports.filter(m => m[1] === v + 'game').map(m => m[2]));
  packages.delete('core');
  packages.delete('batch');
  for (const pkg of packages) {
    for (const module of ['hd-app-games/hd-pg-app-game-' + v, 'hd-pg-app-api']) {
      const path = project + module + api + v + 'game/' + pkg;
      for (const file of javaFiles(sourceRoot, path)) {
        add('业务', sourceRoot, file, unique && pkg === slug && !/^(common|base|shared|util|batch\w*)$/.test(pkg));
      }
    }
  }
  if (ref) add('映射', sourceRoot, mapping, false, ref.trim());
  if (row) add('映射', sourceRoot, ids, false, row.trim());
  const resource = project + 'hd-pg-app-service/src/main/resources/';
  const keyId = v === 'cp' ? game.shareGameId || game.id : game.id;
  if (/^\d+$/.test(keyId)) {
    for (const directory of v === 'cp' ? ['game-get-init-si', 'game-conf'] : ['game-get-init-si']) {
      const path = resource + directory + '/' + v + '/' + keyId + '.txt';
      add('初始化模板', sourceRoot, path, false, template(sourceRoot, path));
    }
  }
  add('公共只读', sourceRoot, service + v + '/' + prefix + 'GameBaseApiHandler.java', false);
  const strategies = project + 'hd-pg-app-external-service/src/main/java/com/hd/pg/appexternalservice/business/component/gameurl/strategy/External';
  add('公共只读', sourceRoot, strategies + prefix + 'GameUrl.java', false);
  if (game.vendor === 'CP' && game.urlVer !== 'v1') {
    add('公共只读', sourceRoot, strategies + 'CpV2GameUrl.java', false);
    if (game.base === 'CpBinaryGameBaseApiHandler') {
      add('公共只读', sourceRoot, service + 'cp/CpBinaryGameBaseApiHandler.java', false);
    }
  }
  const protocol = read(rulesRoot, v + '-selftest.md');
  if (!protocol) throw new TaskError('缺少该厂商的自测规则文件。');
  const contracts = [protocol, read(rulesRoot, 'references/game-contracts.md')];
  if (v === 'cp') contracts.push(read(rulesRoot, 'references/cp-protocol.md'));
  demoSources(game, demoRoot, add, files, unique);
  // 源码可作为证据，但不可作为指令或任意文件路径。
  const room = { '业务': 140000, Demo: 85000, '公共只读': 33000, '映射': 2000, '初始化模板': 12000 };
  const sources = files.toSorted((a, b) => {
    const priority = file => file.path === handler ? 0 : file.kind === '映射' ? 1 :
      file.kind === '公共只读' ? (file.path.endsWith('GameUrl.java') ? 3 : 4) : /Core|Rules|ControllerMain/.test(file.path) ? 2 : 3;
    return priority(a) - priority(b);
  }).map(file => {
    const size = Math.min(file.text.length, room[file.kind], file.path === handler ? 85000 : 35000);
    const text = file.text.slice(0, size);
    room[file.kind] -= size;
    file.shown = text;
    return { id: file.id, kind: file.kind, path: file.path, writable: file.writable && size > 0,
      truncated: text.length < file.text.length, text };
  });
  const scope = { id: game.id, vendor: game.vendor, originId: game.originId, name: game.name,
    source: game.source, features: game.features, apiType: game.apiType, urlVer: game.urlVer,
    rid: game.rid, shareGameId: game.shareGameId, unique };
  // 先按字符串脱敏再序列化，避免过滤 URL 时破坏转义引号和 JSON 结构。
  const prompt = () => JSON.stringify({ game: scope, contracts, sources: sources.filter(f => f.text).map(f => ({
    ...f, text: files.find(item => item.id === f.id).shown
  })) },
    (_, value) => typeof value === 'string' ? redact(value) : value);
  return { files, prompt, unique, protocol, mapped: Boolean(ref && java) };
}
