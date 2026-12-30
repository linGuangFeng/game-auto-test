import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const fingerprint = value => createHash('sha256').update(value).digest('hex');

// 只移动刚刚看到的那一代文件。其他执行器已接手时，旧文件名不再存在。
function move(from, to) {
  try {
    renameSync(from, to);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export function acquirePlayer({ root, operator, currency, owner, gameId, createId, exclude = [], resume = false }) {
  if (!isAbsolute(root)) throw new Error('本地测试玩家目录必须是绝对路径。');
  const pool = join(root, fingerprint(JSON.stringify([operator, currency.toUpperCase()])));
  const task = fingerprint(owner);
  const game = String(gameId);
  const skip = new Set(exclude.map(fingerprint));
  const candidates = [];
  mkdirSync(pool, { recursive: true, mode: 0o700 });
  for (const entry of readdirSync(pool, { withFileTypes: true })) {
    if (!entry.isDirectory() || skip.has(entry.name)) continue;
    const dir = join(pool, entry.name);
    const file = readdirSync(dir).find(name => name.endsWith('.json'));
    if (!file) continue;
    const [last, holder] = file.split('.');
    // 原任务续测优先认回原账号。未确认的占用不按时间回收。
    if (holder === task && last === game) candidates.push({ dir, file, priority: 0 });
    else if (!resume && holder === 'idle') candidates.push({ dir, file, priority: last === game ? 1 : 2 });
  }

  const generation = randomUUID();
  const held = `${game}.${task}.${generation}.json`;
  const idle = `${game}.idle.${generation}.json`;
  function lease(dir, id, fresh) {
    return { id, fresh, release() { move(join(dir, held), join(dir, idle)); } };
  }
  for (const { dir, file } of candidates.sort((a, b) => a.priority - b.priority)) {
    const path = join(dir, held);
    if (!move(join(dir, file), path)) continue;
    const { id } = JSON.parse(readFileSync(path, 'utf8'));
    return lease(dir, id, false);
  }

  if (resume) return null;
  // 每个账号单独建目录，注册冲突时不覆盖已有占用。完整写入后才发布。
  const dir = join(pool, fingerprint(createId));
  mkdirSync(dir, { mode: 0o700 });
  const pending = join(dir, 'pending');
  writeFileSync(pending, JSON.stringify({ id: createId }), { flag: 'wx', mode: 0o600, flush: true });
  renameSync(pending, join(dir, held));
  return lease(dir, createId, true);
}
