import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { TaskError } from './codex.mjs';

export async function readAccount(job, cwd, args = []) {
  const inner = job.environment === 'innertest';
  const variable = inner ? 'GAME_TEST_INNERTEST_PROFILE' : 'GAME_TEST_LOCAL_DEV_PROFILE';
  const profile = process.env[variable] || join(job.projectRoot, 'hd-pg-app', 'hd-pg-app-web', 'src', 'main', 'resources',
    inner ? 'application-innertest.properties' : 'application-dev.properties');
  const repo = process.env.MAVEN_REPO_LOCAL || join(homedir(), '.m2', 'repository');
  const driver = process.env.GAME_TEST_LOCAL_MYSQL_JAR ||
    join(repo, 'com', 'mysql', 'mysql-connector-j', '8.0.33', 'mysql-connector-j-8.0.33.jar');
  if (!existsSync(profile) || !existsSync(driver)) throw new TaskError('未找到对应环境配置或 MySQL 驱动。');
  const source = fileURLToPath(new URL('./TestAccount.java', import.meta.url));
  try {
    const query = [...args, job.environment];
    const { stdout } = await promisify(execFile)('java', ['-Djava.io.tmpdir=' + cwd, '-cp', driver, source, ...query],
      { cwd, timeout: 25000, windowsHide: true, env: { ...process.env, [variable]: profile } });
    return JSON.parse(stdout);
  } catch (error) {
    const reason = error.stderr?.trim();
    throw new TaskError(/^[\p{Script=Han}，。 A-Za-z]{1,90}$/u.test(reason || '') ? reason : '原环境商户或注单查询失败。');
  }
}

// 选择和免费续步可以更新 pending，但只有发起该局的付费点击可作为注单起点。
export function paymentOf(job, state, playerId, isNew) {
  const saved = !state.active && !state.pending && state.reconciled;
  const round = saved ? saved.round : state.active;
  const payment = round?.payment || (saved ? saved.pending : state.pending);
  if (state.gameId !== job.game.id || state.environment !== job.environment || state.playerId !== playerId ||
      (job.reconcile && isNew) || !['SPIN', 'BUY', 'EXTRA'].includes(round?.kind) ||
      payment?.action !== round.kind || payment.before !== round.before || payment.cost !== round.cost ||
      !round.received || !round.wire) {
    throw new TaskError('未确认原局玩家、付费点击和应答，禁止重放。');
  }
  return payment;
}

export function roundLookup(job, cwd, playerId, currency, balance, read) {
  return async ({ at, before, cost }) => {
    if (!Number.isSafeInteger(at) || at <= 0 || at > Date.now()) throw new TaskError('未确认原局点击时间。');
    const receipt = await read(job, cwd, [playerId, job.game.id, String(at)]);
    const { bet, award, tax, balance: closing } = receipt;
    const after = await balance();
    if (![bet, award, tax, closing, before].every(Number.isSafeInteger) || bet !== cost || bet <= 0 ||
        closing !== after || BigInt(before) - BigInt(bet) + BigInt(award) - BigInt(tax) !== BigInt(after)) {
      throw new TaskError('原局注单、扣派与钱包未对齐，禁止重放。');
    }
    return { bet, award, tax, closing, currency, before, roundId: receipt.round };
  };
}
