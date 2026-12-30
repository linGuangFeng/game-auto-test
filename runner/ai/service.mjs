import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

// 运行机已有监控可定期写入所选环境的 JSON 快照。只取本次实测时间窗的新值。
export function observeService(job, sampler) {
  const file = process.env['GAME_TEST_' + job.environment.toUpperCase() + '_METRICS_FILE'];
  if (!file || !isAbsolute(file)) return async () => {};
  let last = Date.now() - 1, pending;
  async function poll() {
    let fd;
    try {
      fd = await open(file, 'r');
      const stat = await fd.stat();
      if (!stat.isFile() || stat.size > 16384) return;
      const record = JSON.parse(await fd.readFile('utf8'));
      const { timestampMs, environment, serviceHeapBytes, serviceRssBytes } = record;
      if (environment !== job.environment || !Number.isSafeInteger(timestampMs) || timestampMs <= last ||
          timestampMs > Date.now()) return;
      const sample = {};
      for (const [key, value] of Object.entries({ serviceHeapBytes, serviceRssBytes })) {
        if (Number.isSafeInteger(value) && value > 0) sample[key] = value;
      }
      if (!Object.keys(sample).length) return;
      last = timestampMs;
      sampler.sample('服务端监控', sample);
    } catch {
      // 监控源不可读时不推测服务内存，也不影响实测步骤。
    } finally {
      if (fd) await fd.close();
    }
  }
  const timer = setInterval(() => {
    pending ??= poll().finally(() => { pending = null; });
  }, 1000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    await pending;
    await poll();
  };
}
