import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { javaSource } from '../catalog/handlers.mjs';

// 按 Handler 的实际调用和 import 识别入口。只接收 Java 标识符和十进制共享 ID，
// 不执行 Handler，不把任意表达式、配置路径、Redis 客户端或玩家数据带进探针。
const pkg = 'com.hd.pg.appapi.business.vo.cpgame';

function resolveEntry(code, name) {
  if (!name) return;
  const imports = [...code.matchAll(/\bimport\s+com\.hd\.pg\.appapi\.business\.vo\.cpgame\.([a-z]\w*)\.(\w+|\*)\s*;/g)];
  const folders = imports.filter(([, , type]) => type === name || type === '*').map(([, folder]) => folder);
  if (folders.length === 1) return { folder: folders[0], name };
}

export function mixedProbe(game, handler, base = '') {
  const sourceCode = javaSource('', handler).code;
  const code = sourceCode.replace(/\s+/g, '');
  let origin = sourceCode, name, call, setup = '', method = 'independentLoss';
  let mode = '独立零奖', evaluate = 'x.getBigDecimal("mul").intValueExact()', combined = true;
  const batch = /extendsCpGameBaseV2ApiHandler\b/.test(code) && /super\(CpGameEnum\.\w+,/.test(code) &&
    code.includes('booleangenerateOrdinaryZero(){returntrue;') && !code.includes('StringgetBetLog(');
  const generator = /(\w+)\s*=\s*new\s+(\w+RoundGenerator)\s*\(\s*\)/.exec(sourceCode);
  const loss = /(\w+)\s*=\s*new\s+(\w+IndependentLossGenerator)\s*\(\s*\)/.exec(sourceCode);
  if (batch) {
    origin = javaSource('', base).code;
    if (!/^\d+$/.test(game.shareGameId) ||
        !origin.replace(/\s+/g, '').includes('CpBatchRoundUtil.independentLoss(cpGameId(),dto.getCs(),dto.getMl())')) return;
    name = 'CpBatchRoundUtil';
    call = name + '.independentLoss(' + game.shareGameId + 'L,1.0,1)';
  } else if ((name = /(\w+RoundUtil)\s*(?:\.|::)\s*independentLoss\b/.exec(sourceCode)?.[1])) {
    call = name + '.independentLoss(1.0,1)';
  } else if (generator && code.includes(generator[1] + '.generateIndependentLoss(dto.getCs(),dto.getMl())')) {
    name = generator[2];
    method = 'generateIndependentLoss';
    call = 'new ' + name + '().generateIndependentLoss(1.0,1)';
  } else if (loss && code.includes(loss[1] + '.generate(')) {
    name = loss[2];
    setup = 'var source = new ' + name + '();';
    method = 'generate';
    call = 'source.generate(r)';
    evaluate = name.replace(/IndependentLossGenerator$/, 'ResultUtil') + '.evaluate(x).multiplierDeci()';
    combined = false;
  } else if ((name = /(\w+RuntimeUtil)\s*\.\s*collectCoin\s*\(/.exec(sourceCode)?.[1]) &&
      ['zeroPage', 'compose'].every(key => code.includes(name + '.' + key + '('))) {
    mode = '实时收集与零奖盘面';
    method = 'collectCoin,zeroPage,compose';
    setup = 'var state = GameRuleCore.CollectionState.initial();';
    call = '{ var coin = ' + name + '.collectCoin(r,state,t); return ' + name +
      '.compose(1,' + name + '.zeroPage(r,1),coin,java.util.List.of()); }';
    evaluate = 'ResultUtil.evaluate(x).multiplier()';
    combined = false;
  } else return;
  const entry = resolveEntry(origin, name);
  if (!entry) return;
  const namespace = pkg + '.' + entry.folder;
  const source = [
    'import ' + namespace + '.*;',
    ...(method.includes('collectCoin') ? ['import ' + namespace + '.core.*;'] : []),
    'final class Adapter {', '  static void run() {', '    ' + setup,
    '    GenerationProbe.measure("' + mode + '", 0, (t, r) -> ' + call + ', x -> {',
    '      int units = ' + evaluate + ';',
    '      if (units != 0) throw new IllegalStateException("expected independent loss");',
    '      return units;',
    '    });',
    '  }', '}'
  ].join('\n');
  return { ...entry, method, vendor: 'CP', cases: [mode], source, combined, batch, check: [] };
}

// 部分公共入口在 API 模块，同包规则核心在游戏模块。仅在隔离目录裁出可达方法，
// 保留原 Java 作对照，缺少实际依赖时直接阻塞，不引入替身。
export async function prepareMixed(job, entry, dir, run) {
  const path = pkg.replaceAll('.', '/') + '/' + entry.folder + '/' + entry.name + '.java';
  const api = 'hd-pg-app/hd-pg-app-api/src/main/java';
  const main = 'hd-pg-app/hd-app-games/hd-pg-app-game-cp/src/main/java';
  const load = file => readFile(join(job.sourceRoot, file), 'utf8');
  let code;
  try {
    code = await load(main + '/' + path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    code = await load(api + '/' + path);
    entry.jackson = code.includes('import com.fasterxml.jackson.');
    const target = join(dir, 'src', path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(job.sourceRoot, api, path), target);
    if (code.includes('import com.hd.pg.common.') || /\b\w+SiVo\b/.test(code)) {
      const args = [path, entry.method];
      if (code.includes('import com.hd.pg.common.skeleton.utils.LogUtil;')) {
        const log = 'com/hd/pg/common/skeleton/utils/LogUtil.java';
        await mkdir(dirname(join(dir, 'src', log)), { recursive: true });
        await copyFile(join(job.sourceRoot, 'hd-pg-common/src/main/java', log), join(dir, 'src', log));
        args.push(log, 'addLog');
      }
      await copyFile(new URL('./ProbeSources.java', import.meta.url), join(dir, 'ProbeSources.java'));
      await run('java', ['ProbeSources.java', ...args]);
      entry.isolated = true;
    }
  }
  if (entry.batch) {
    const packages = javaSource('', code).code.matchAll(/com\.hd\.pg\.appapi\.business\.vo\.cpgame\.([a-z]\w*)\./g);
    entry.dependencies = [...new Set(Array.from(packages, match => match[1]))];
  }
}
