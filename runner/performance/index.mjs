import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { isolatedJava } from '../replay/java.mjs';
import { adapterFor } from './adapters.mjs';
import { mixedProbe, prepareMixed } from './mixed.mjs';
import { distribution, evidenceDir, latencyMetrics, measured, memorySummary, memoryTrend, metric } from './sampler.mjs';
export { createSampler } from './sampler.mjs';

const group = '离线实时生成';
const expected = '在隔离 JVM 内对实际游戏核心预热、分批计时并记录生成结果，不代替在线下注或服务端性能验收';

function pending(status, actual, evidence = [], suffix = 'SETUP') {
  return { ruleId: 'PERF-JAVA-' + suffix, title: 'Java 核心生成采样', group, expected, status, actual, evidence };
}

// 仅复制目标款的 Java 源文件及同包规则索引。javac 按依赖编译，不执行 Maven 构建、仓库脚本或注解处理器。
async function copySources(job, dir, entry) {
  const vendor = entry.vendor.toLowerCase();
  const pkg = 'com/hd/pg/appapi/business/vo/' + vendor + 'game';
  const main = 'hd-pg-app/hd-app-games/hd-pg-app-game-' + vendor + '/src/main';
  const from = join(job.sourceRoot, main, 'java', pkg);
  const to = join(dir, 'src', pkg);
  const list = [...entry.shared ?? []];
  async function collect(path) {
    for (const file of await readdir(join(from, path), { withFileTypes: true })) {
      const relative = join(path, file.name);
      if (file.isDirectory()) await collect(relative);
      else if (file.isFile() && file.name.endsWith('.java')) list.push(relative);
    }
  }
  for (const folder of new Set([entry.folder, ...entry.dependencies ?? []])) await collect(folder);
  if (vendor === 'cp') list.push('CpWireJson.java');
  for (const path of list) {
    await mkdir(dirname(join(to, path)), { recursive: true });
    await copyFile(join(from, path), join(to, path));
    if (vendor !== 'cp') continue;
    const java = await readFile(join(to, path), 'utf8');
    if (entry.method && java.includes('import com.fasterxml.jackson.')) entry.jackson = true;
    for (const [, name] of java.matchAll(/\.getResourceAsStream\(\s*"([\w-]+\.bin)"\s*\)/g)) {
      const resource = join(pkg, dirname(path), name).replaceAll('\\', '/');
      const dest = join(dir, 'classes', resource);
      await mkdir(dirname(dest), { recursive: true });
      // hd-pg-app-service 自身的同包资源排在依赖的游戏模块之前。
      const candidates = ['hd-pg-app/hd-pg-app-service/src/main', main].map(base => base + '/resources/' + resource);
      let copied = false;
      for (const candidate of candidates) {
        try {
          await copyFile(join(job.sourceRoot, candidate), dest);
          copied = true;
          break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      if (!copied) {
        const source = join(main, 'java', pkg, path).replaceAll('\\', '/');
        return pending('BLOCKED', '当前源码缺少核心读取的同包规则索引 ' + entry.folder + '/' + name +
          '，无法执行该款实时生成采样。', [source, ...candidates]);
      }
    }
  }
  await copyFile(new URL('./GenerationProbe.java', import.meta.url), join(dir, 'src/GenerationProbe.java'));
  await writeFile(join(dir, 'src/Adapter.java'), entry.source);
}

async function cpLibraries(job, dir, entry) {
  const pom = await readFile(join(job.sourceRoot, 'pom.xml'), 'utf8');
  const version = /<fastjson\.version>([\d.]+)<\/fastjson\.version>/.exec(pom)?.[1];
  if (!version) throw Error('没有找到 CP 模块的 fastjson 版本');
  const repo = process.env.MAVEN_REPO_LOCAL || join(homedir(), '.m2/repository');
  await mkdir(join(dir, 'lib'));
  const libs = [];
  for (const artifact of ['fastjson', 'fastjson2/fastjson2', 'fastjson2/fastjson2-extension']) {
    const name = artifact.split('/').at(-1) + '-' + version + '.jar';
    const path = join('lib', name);
    await copyFile(join(repo, 'com/alibaba', artifact, version, name), join(dir, path));
    libs.push(path);
  }
  if (entry.jackson) {
    const boot = /<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([\d.]+)<\/version>/.exec(pom)?.[1];
    const parent = await readFile(join(repo, 'org/springframework/boot/spring-boot-dependencies', boot,
      'spring-boot-dependencies-' + boot + '.pom'), 'utf8');
    const jackson = /<jackson-bom.version>([\d.]+)<\/jackson-bom.version>/.exec(parent)?.[1];
    for (const artifact of ['jackson-core', 'jackson-annotations', 'jackson-databind']) {
      const name = artifact + '-' + jackson + '.jar';
      const path = join('lib', name);
      await copyFile(join(repo, 'com/fasterxml/jackson/core', artifact, jackson, name), join(dir, path));
      libs.push(path);
    }
  }
  return libs;
}

// TSV 只含数值、静态场景名和异常类。随机种子是外部参数，不代表内部自行取随机数的旧入口可复现。
export function summarize(job, entry, text, evidence) {
  const [header, ...lines] = text.trimEnd().split(/\r?\n/).map(line => line.split('\t'));
  const [, warmup, windows, size, jdk, heapLimit] = header;
  const details = [];
  const rows = [];
  for (const [index, mode] of entry.cases.entries()) {
    const suffix = String(index + 1);
    const scoped = lines.filter(parts => parts[1] === mode);
    const error = scoped.find(parts => parts[0] === 'ERROR');
    const rounds = scoped.filter(parts => parts[0] === 'ROUND');
    const batches = scoped.filter(parts => parts[0] === 'WINDOW');
    if (error || rounds.length !== Number(windows) * Number(size) || batches.length !== Number(windows)) {
      const reason = error ? '目标 ' + error[2] + '，核心返回 ' + error[3] : '采样窗口不完整';
      rows.push(pending('BLOCKED', mode + ' · ' + reason + '，需核实该入口的实际可达范围。', evidence, suffix));
      continue;
    }
    const generation = distribution(rounds.map(row => Number(row[6]) / 1e6));
    const evaluation = entry.combined ? null : distribution(rounds.map(row => Number(row[7]) / 1e6));
    const units = rounds.map(row => Number(row[5]));
    const metrics = [
      metric(job, '实测样本', rounds.length, '次'),
      ...latencyMetrics(job, entry.combined ? '生成及投影' : '生成', generation, 'generationP95Ms')
    ];
    if (evaluation) metrics.push(...latencyMetrics(job, '复算', evaluation, 'evaluationP95Ms'));
    const heap = memorySummary(batches.map(row => Number(row[3])));
    const afterGc = memorySummary(batches.filter(row => row[5] === 'true').map(row => Number(row[4])));
    const allocated = batches.map(row => Number(row[6]));
    const gc = batches.reduce((total, row) => total + Number(row[7]), 0);
    metrics.push(metric(job, '批末堆峰值', heap.peak, 'MiB', 'javaHeapMiB'), metric(job, '计时窗口内回收', gc, '次'));
    if (allocated.every(n => n >= 0)) {
      metrics.push(metric(job, '线程每次分配含采样开销', Math.round(allocated.reduce((a,b) => a+b, 0) / rounds.length), 'B'));
    }
    const actual = [
      ...(entry.method ? ['仅测混合来源的实时分支，未测缓存读取' + (entry.combined ? '，离线注额及级别均为 1' : '') +
        (entry.isolated ? '，隔离保留入口依赖的源码声明' : '')] : []),
      '目标 ' + rounds[0][4] + '，实际 ' + Math.min(...units) + ' 至 ' + Math.max(...units) + '（本款核心单位）',
      '预热 ' + warmup + ' 次，采样 ' + windows + ' 批共 ' + rounds.length + ' 次',
      (entry.combined ? '含计奖与投影的入口' : '生成') + ' P95 ' + generation.p95 + ' ms',
      evaluation ? '另行复算 P95 ' + evaluation.p95 + ' ms' : '未单独计复算耗时',
      afterGc ? memoryTrend('回收后堆', afterGc) : '无已确认的回收后样本',
      '离线 JVM 堆变化不能单独判定泄漏'
    ].join('，');
    details.push({ mode, generation, evaluation, heap, afterGc, gc });
    rows.push(measured(job, 'PERF-JAVA-' + suffix, '核心采样 · ' + mode, group, expected, actual, metrics, evidence));
  }
  return { gameId: job.game.id, jdk, jvmMaxBytes: Number(heapLimit), warmup: Number(warmup), windows: Number(windows),
    size: Number(size), timing: '毫秒。预热、编译、写文件及批间显式 GC 请求不计时。计时窗口内自然 GC 不剔除。',
    random: entry.combined ? '该入口自行选择随机数，记录的外部种子不能复现内部随机结果' : '向核心传入有固定种子的 java.util.Random',
    format: { ROUND: '场景、批次、外部种子、目标、结果、生成纳秒、复算或字段提取纳秒',
      WINDOW: '场景、批次、批末堆字节、回收请求后的堆字节、是否观察到回收、线程分配字节（-1 为不可用）、计时窗口内 GC 次数' },
    details, rows };
}

export async function benchmark(job) {
  let entry = adapterFor(job.game);
  const mixed = job.game.source === '混合' && job.game.vendor === 'CP';
  if (!entry && !mixed) {
    if (['缓存', '种子回放'].includes(job.game.source)) {
      return [pending('NA', '当前目录的结果来源为' + job.game.source + '，不按实时生成测量。', job.game.sourceEvidence?.map(item => item.ref) ?? [])];
    }
    return [pending('UNTESTED', '该款实时生成分支尚未接入隔离计时。')];
  }
  let stage = '核实当前 Handler 及生成参数';
  try {
    if (!isAbsolute(job.sourceRoot)) throw Error('需要源码绝对路径');
    const handler = job.game.handler;
    const code = await readFile(join(job.sourceRoot, handler), 'utf8');
    if (!entry) {
      const base = job.game.base === 'CpGameBaseV2ApiHandler' && /\bgenerateOrdinaryZero\s*\(/.test(code)
        ? await readFile(join(job.sourceRoot, dirname(handler), 'CpGameBaseV2ApiHandler.java'), 'utf8') : '';
      entry = mixedProbe(job.game, code, base);
      if (!entry) return [pending('UNTESTED', '混合来源的实时入口或调用参数尚未核实。', [handler])];
    }
    const normalized = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|\s+/g, '');
    if (!entry.check.every(token => normalized.includes(token.replace(/\s+/g, '')))) {
      return [pending('BLOCKED', '当前 Handler 的调用或权重已变化，请核实本款入口。', [handler])];
    }
    stage = '准备隔离目录和源码';
    const { dir, ref } = await evidenceDir(job);
    const run = await isolatedJava(dir, job.signal);
    if (entry.method) await prepareMixed(job, entry, dir, run);
    const missing = await copySources(job, dir, entry);
    if (missing) return [missing];
    const cp = ['classes'];
    if (entry.vendor === 'CP') {
      stage = '读取本机 Maven 仓库中的 CP 依赖';
      cp.push(...await cpLibraries(job, dir, entry));
    }
    const classpath = cp.join(delimiter);
    stage = '编译本款核心';
    await run('javac', ['-classpath', classpath, 'src/GenerationProbe.java', 'src/Adapter.java']);
    stage = '执行隔离 JVM 生成采样';
    await run('java', ['-cp', classpath, 'GenerationProbe']);
    const text = await readFile(join(dir, 'samples.tsv'), 'utf8');
    const report = summarize(job, entry, text, [ref('summary.json'), ref('samples.tsv'), ref('src/Adapter.java')]);
    await writeFile(join(dir, 'summary.json'), JSON.stringify(report, null, 2));
    return report.rows;
  } catch (error) {
    const reason = error.stderr?.split(/\r?\n/).find(line => /error:|Exception|Error:|错误:/.test(line));
    if (error.stderr?.includes('java.lang.OutOfMemoryError')) {
      return [pending('BLOCKED', stage + '遇到 OutOfMemoryError，隔离 JVM 的堆上限为 192 MiB。需另查服务端证据。')];
    }
    return [pending('BLOCKED', stage + '失败，' + (reason || error.code || '请核实 JDK 和源码版本'))];
  }
}
