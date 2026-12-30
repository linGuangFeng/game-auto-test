import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { isolatedJava } from './java.mjs';

const pkg = 'com.hd.pg.appapi.business.vo.cq9game.wheelmoney';
const core = 'hd-pg-app/hd-app-games/hd-pg-app-game-cq9/src/main/java/' + pkg.replaceAll('.', '/');
const handler = 'hd-pg-app/hd-pg-app-service/src/main/java/com/hd/pg/appservice/business/service/game/cq9/Cq9WheelMoneyGameApiHandler.java';
const files = ['OfficialReels.java', 'NormalResultSource.java', 'BonusResultSource.java', 'WheelMoneyCore.java', 'WheelMoneyRules.java'];
const checks = {
  ZERO: ['零奖', '16 局零奖，无中奖线且未触发 Bonus'],
  NORMAL: ['普通中奖与倍率间隙', '11 个正奖档各 8 局，另测 1→0、9→8、499→300，中心线复算与实奖相符'],
  BONUS: ['Bonus 触发与完整轮盘', '核对三轴 B、触发倍数、1 至 3 轮晋级、逐步应答及整局奖金，目标 7 落到 5'],
  'NO-TARGET': ['Bonus 无合法目标', '目标 0 和 4 均明确失败，不跨场景']
};

function result(id, status, actual, evidence) {
  const [label, expected] = checks[id] ?? ['回放准备', '使用对应版本源码在独立目录完成编译和回放'];
  return { ruleId: 'REPLAY-CQ9-128-' + id, title: 'CQ9 128 离线核心 · ' + label, group: '离线核心回放', status, expected, actual, evidence };
}

export async function replay(job) {
  if (job.game?.vendor !== 'CQ9' || String(job.game.id) !== '7300001' || String(job.game.originId) !== '128') return [];
  const evidence = [];
  let stage = '准备隔离目录';
  try {
    if (!isAbsolute(job.workDir) || !isAbsolute(job.sourceRoot)) throw Error('缺少绝对路径');
    await mkdir(job.workDir, { recursive: true });
    const dir = await mkdtemp(join(job.workDir, 'cq9-128-'));
    const run = await isolatedJava(dir, job.signal);
    stage = '检查 CQ9 128 Handler 入参';
    const source = (await readFile(join(job.sourceRoot, handler), 'utf8')).replace(/\s+/g, '');
    if (!source.includes('newNormalResultSource(5,newint[]{100,100,100,100,100,100,100,100,100,20})') ||
        !source.includes('newBonusResultSource(normalSource,newint[][]{{100,100,100,100,20},{100,100,100,100,20},{100,100,20}},newint[]{100,100,100})')) {
      return [result('SETUP', 'BLOCKED', '当前 Handler 权重与回放配置不一致，须核对输入。', [handler])];
    }
    stage = '复制本次源码';
    for (const file of files) await copyFile(join(job.sourceRoot, core, file), join(dir, 'src', file));
    await copyFile(new URL('./WheelMoneyReplay.java', import.meta.url), join(dir, 'src', 'WheelMoneyReplay.java'));
    stage = '编译 Java 核心';
    await run('javac', ['-classpath', 'classes', ...[...files, 'WheelMoneyReplay.java'].map(file => join('src', file))]);
    stage = '执行 Java 核心回放';
    const output = await run('java', ['-cp', 'classes', pkg + '.WheelMoneyReplay']);
    const path = join(dir, 'rounds.tsv');
    await writeFile(path, 'scene\ttarget\tseed\tstops\tmultiplier\twin\ttrigger\twheel\n' + output);
    evidence.push(relative(job.workDir, path).replaceAll('\\', '/'));
    const rows = output.split(/\r?\n/).filter(line => line.startsWith('RESULT\t')).map(line => line.split('\t'));
    return Object.keys(checks).map(id => {
      const row = rows.find(fields => fields[1] === id);
      if (!row) return result(id, 'BLOCKED', '未取得该项回放输出', evidence);
      const [, , status, count, detail] = row;
      const label = status === 'FAIL' ? '离线复算失败，失败前已通过 ' : '离线复算通过 ';
      return result(id, status, (label + count + ' 次。' + detail).trim(), evidence);
    });
  } catch (error) {
    const reason = error.stderr?.split(/\r?\n/).find(line => /error:|Exception|Error:/.test(line));
    return [result('SETUP', 'BLOCKED', stage + '失败，' + (reason || error.code || '请核实 JDK 和源码版本'), evidence)];
  }
}
