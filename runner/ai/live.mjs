import { existsSync, readFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TaskError } from './codex.mjs';
import { shouldStop, stopReason } from './stop.mjs';
import { initializeCpPage } from './cp-init.mjs';
import { inspectPage } from './page.mjs';
import { confirmFunding } from './page-state.mjs';
import { fund } from './funding.mjs';
import { acquirePlayer } from './players.mjs';
import { readAccount, paymentOf, roundLookup } from './account.mjs';
import { interfacePlan } from '../catalog/checks.mjs';

// 只有这里接触测试票据。禁止把原始应答、URL、请求正文或异常转交给模型和管理页。
const authorized = { local: 'http://localhost:9090', innertest: 'https://apiexternal.pgf-nm2nd.com' };

function check(condition, failure) {
  if (!condition) throw new TaskError(failure);
}

function target(url, environment) {
  const parsed = new URL(url);
  const allowed = environment === 'local'
    ? ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) && ['http:', 'https:'].includes(parsed.protocol)
    : parsed.protocol === 'https:' && parsed.hostname.endsWith('.pgf-nm2nd.com') && !parsed.port;
  check(allowed && !parsed.username && !parsed.password, '链接目的地超出所选测试环境，未跟随。');
  return parsed;
}

// 本地取链可能使用已发布页面的域名，但会话只交给本机正式包和本机游戏接口。
async function launchLink(raw, game, environment) {
  if (game.vendor !== 'CQ9') return target(raw, environment);
  const mirror = environment === 'local' && process.env.GAME_TEST_LOCAL_CQ9_PAGE_ORIGIN;
  const source = new URL(raw);
  const address = source.searchParams.get('api');
  if (address) {
    const api = new URL(address);
    check(!api.username && !api.password && !api.search && !api.hash, 'CQ9 API 不是有效的服务基址。');
    if (mirror && api.origin === 'https://local-api.test') {
      const addresses = await lookup(api.hostname, { all: true });
      check(addresses.length && addresses.every(a => a.address === '127.0.0.1' || a.address === '::1'),
        '本地 CQ9 API 未指向本机，未跟随。');
    } else target(api, environment);
  }
  if (!mirror) return target(source, environment);
  const local = target(mirror, environment);
  check(local.pathname === '/' && !local.search && !local.hash, '本地 CQ9 页面服务必须配置为根地址。');
  check(source.origin === 'https://cp1.pgf-nm2nd.com' && !source.username && !source.password &&
    source.pathname === '/cq9/' + game.originId + '/index.html', '原始 CQ9 入口与本地发布包不匹配。');
  local.pathname = source.pathname;
  local.search = source.search;
  local.hash = source.hash;
  return local;
}

async function request(url, method, data, form = false, headers = {}) {
  const response = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: form ? {} : { 'Content-Type': 'application/json', ...headers },
    body: data && (form ? new URLSearchParams(data) : JSON.stringify(data)) });
  if (!response.ok) throw Object.assign(new TaskError('接口 HTTP 状态为 ' + response.status), { status: response.status });
  return response.json();
}

function verifyUrl(url, game, environment, playerId) {
  const q = url.searchParams;
  const { vendor, originId } = game;
  const required = vendor === 'BG' ? ['api', 'token', 'l'] :
    vendor === 'CQ9' ? ['api', 'token', 'gameid', 'language', 'country'] :
    game.urlVer === 'v1' ? ['t', 'token'] : ['gid', 'ai', 't', 'token', 'language', 'l'];
  const missing = required.filter(k => !q.get(k));
  if (missing.length) return '缺少 ' + missing.join('、');
  if (vendor === 'CP') {
    if (game.urlVer !== 'v1') {
      if (q.get('gid') !== originId) return 'gid 与原厂 ID 不一致';
      if (!q.get('ai')?.startsWith(game.aiPre)) return 'ai 与本款前缀不符';
      const cdn = [game.uriPre.replace(/^\/+|\/+$/g, ''), game.rid ?? originId].filter(Boolean).join('/');
      const path = game.urlVer === 'v3' ? '/index.html' : '/' + cdn + '/index.html';
      if (url.pathname !== path) return '游戏入口与本款 ' + game.urlVer + ' 的资源路径不符';
    } else if (game.initProtocol === 'V1_SSR') {
      // InnerCpRequestAspect 按第一个下划线拆分，链接中的游戏号会覆盖表单 gid。
      const parts = q.get('token').split('_');
      if (url.pathname !== '/index.html' || !parts[0] || parts.length !== 2 || parts[1] !== originId) return '旧版 SSR 入口或票据与本款不符';
    } else if (game.initProtocol === 'V1_AUTH') {
      if (url.pathname !== '/' + originId + '/index.html' || q.get('t').includes('_')) return '旧版 AUTH 入口或票据与本款不符';
    }
    if (q.get('t') !== q.get('token')) return 't 与 token 不一致';
  } else {
    if (vendor === 'CQ9' && q.get('gameid') !== originId) return 'gameid 与原厂 ID 不一致';
    if (vendor === 'BG') {
      const api = target(q.get('api'), environment);
      if (q.has('gameId')) return '原始取链包含额外 gameId 参数';
      if (!api.pathname.endsWith('/bg/api/' + originId + '/' + playerId + '/' + q.get('token'))) {
        return 'BG 路径未绑定本款、测试玩家与当前会话';
      }
    }
  }
  return '';
}

async function initialize(link, game, environment) {
  const q = link.searchParams;
  if (game.vendor === 'CQ9') {
    // 与正式包 cq9-http-bridge.js 一致，域名根路径只补一次 cq9/。
    const base = new URL(q.get('api'));
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    if (!base.pathname.endsWith('/cq9/')) base.pathname += 'cq9/';
    const ws = await request(new URL('clientinfo/ws', base), 'POST', {});
    const info = await request(new URL('clientinfo', base), 'GET');
    const toggle = await request(new URL('clientinfo/toggle?' + game.originId, base), 'GET');
    check(ws?.data?.ws === '.' && info?.data && Array.isArray(toggle?.data?.help),
      '客户端信息响应缺少预期数据。');
    return 'clientinfo/ws、clientinfo、toggle 应答结构通过，未执行游戏握手或下注。';
  }
  if (game.vendor === 'BG') {
    const api = target(q.get('api'), environment), token = q.get('token');
    if (game.initProtocol === 'JSON_RPC') {
      const id = randomUUID();
      const rpc = await request(api, 'POST', { jsonrpc: '2.0', id, method: 'init', params: { token } });
      const config = rpc?.result?.config;
      check(rpc?.jsonrpc === '2.0' && rpc.id === id && !rpc.error && rpc.result?.balance != null &&
        Array.isArray(config?.bet_limits) && config.bet_limits.length && Array.isArray(config.freebets_limits) &&
        config.default_bet != null, 'JSON-RPC init 缺少对应应答、余额或下注档位。');
      return 'JSON-RPC init 已核对应答编号、余额和档位，未发付费或续步命令。';
    }
    // InnerBgRequestAspect 对普通命令从 Header 取票据，对 RPC 从 params 取票据。
    const data = await request(api, 'POST', { command: 'init' }, false, { token });
    check(data && !data.error && (data.game || data.flow || data.balance != null || data.available_bets),
      'init 未见游戏状态、余额或档位，需按本款合同复核。');
    const bets = data.available_bets ?? data.game?.available_bets;
    return '普通 init 应答已确认' + (Array.isArray(bets) ? '，可用档位数 ' + bets.length : '') + '，未发付费或续步命令。';
  }
  const gid = q.get('gid'), ai = q.get('ai');
  if (game.apiType === 'V1' && game.initProtocol === 'V1_SSR') {
    const init = await request(new URL('/config/initialData', link), 'POST', { gid: game.originId, token: q.get('token') }, true);
    check(init?.code === 0 && init.result === 0 && init.data && !init.error, '旧版 SSR initialData 未返回有效初始化数据。');
    return '旧版 SSR initialData 返回 data，未进入下注或历史流程。';
  }
  if (game.apiType === 'V1' && game.initProtocol === 'V1_AUTH') {
    const auth = await request(new URL('/api/v1/auth/verify', link), 'POST', { gid: game.originId, t: q.get('t') }, true);
    check(auth?.code === 200 && auth.data?.token && !auth.error, '旧版 AUTH verify 未取得有效游戏会话。');
    return '旧版 AUTH verify 返回游戏会话，未发付费请求。';
  }
  if (game.apiType === 'V2_SSR') {
    const init = await request(new URL('/cp/config/initialData', link), 'POST', { gid, ai, token: q.get('token') }, true);
    check(init?.data && !init.error, 'SSR initialData 缺少有效 data，需核对真实响应包装。');
    return 'SSR initialData 返回 data，未进入下注或历史流程。';
  }
  if (game.apiType === 'V2_AUTH') {
    const auth = await request(new URL('/cp/api/v1/auth/verify', link), 'POST', { gid, ai, t: q.get('t') }, true);
    check(auth?.data?.token && !auth.error, 'AUTH verify 未取得有效游戏会话。');
    return 'AUTH verify 返回游戏会话，未发付费请求。';
  }
  throw new TaskError('旧版 CP 需要该款专用接口合同，未套用 V2。');
}

export async function live(job, ctx, log, cwd, ask, sampler, readMerchant = readAccount) {
  const { game, environment } = job;
  const results = [];
  let pageLink, lease, before, initial = 0, uncertain = !!job.reconcile;
  const stopped = () => shouldStop(job);
  const timed = (name, action) => sampler ? sampler.time(name, action) : action();
  const now = () => new Date().toISOString();
  const record = (name, title, status, expected, actual, fields = {}) => {
    results.push({ ruleId: 'LIVE-' + name, title, group: '环境与接口', status, expected, actual, ...fields, evidence: [environment + ' · ' + now() + ' · ' + actual] });
    log(title + ' · ' + status, results.at(-1));
  };
  let phase = '测试环境';
  try {
    const localPort = environment === 'local' && process.env.GAME_TEST_LOCAL_EXTERNAL_PORT;
    if (localPort) check(/^\d{1,5}$/.test(localPort) && +localPort > 0 && +localPort <= 65535, '本地取链服务端口无效。');
    const base = localPort ? 'http://localhost:' + localPort : authorized[environment];
    check(base, '测试环境没有已授权的接口地址。');
    check(ctx.mapped, '未核实业务 ID、原厂 ID 与 Handler 的对应关系，暂停真实调用。');
    const operator_token = process.env.GAME_TEST_OPERATOR_TOKEN;
    const automatic = environment === 'local' && game.vendor === 'CQ9' && process.env.GAME_TEST_AUTO_PLAYER === '1';
    let user_id = process.env.GAME_TEST_PLAYER;
    let createId = user_id;
    const pageState = (automatic || job.pageTest) && join(job.workDir, 'page-state.json');
    if (job.reconcile) check(pageState && existsSync(pageState), '未找到原局玩家进度，未发起新局。');
    let merchant = automatic || process.env.GAME_TEST_MANAGED_WALLET === '1' ? await readMerchant(job, cwd) : null;
    const currency = process.env.GAME_TEST_CURRENCY || merchant?.currency;
    check(operator_token && user_id && currency, automatic ? '本地测试商户或币种未就绪。' :
      '未配置 GAME_TEST_OPERATOR_TOKEN、GAME_TEST_PLAYER 或 GAME_TEST_CURRENCY。');
    if (merchant) check(currency === merchant.currency, '所选币种与该商户实际币种不符，未创建玩家或下注。请使用对应币种的商户。');
    const call = async (path, body = {}) => {
      phase = '/api/web/' + path;
      const result = await timed(path, () => request(base + phase, 'POST', {
        user_id, operator_token, ts: Math.floor(Date.now() / 1000), sign: 'selftest', ...body
      }));
      if (result?.status === 3006) throw Object.assign(new TaskError('该商户需要单一钱包测试回调。'), { rejected: true, single: true });
      check(result?.status === 0 && result?.data != null, '业务状态不为 0 或缺少 data。');
      return result.data;
    };
    // 使用当前环境测试商户的实际回调。保留已有本机 CQ9 显式余额配置。
    let wallet = merchant?.balanceUrl ?? (environment === 'local' && game.vendor === 'CQ9' &&
      process.env.GAME_TEST_LOCAL_CQ9_BALANCE_URL);
    const balance = async () => {
      let value;
      if (wallet) {
        const callback = target(wallet, environment);
        check(/^\/test\/getBalance\/\d+\/\d+$/.test(callback.pathname), '测试钱包查询路径不符。');
        phase = '单一钱包余额查询';
        const result = await timed('balance', () => request(callback, 'POST', { UseID: user_id }));
        check(result?.error == null, '单一钱包查询失败。');
        value = result?.data?.balance_amount;
      } else {
        try {
          value = (await call('balance')).balance;
        } catch (error) {
          if (!error.single || merchant) throw error;
          merchant = await readMerchant(job, cwd);
          check(merchant.balanceUrl && merchant.currency === currency, '单一钱包回调或币种未核实。');
          wallet = merchant.balanceUrl;
          return balance();
        }
      }
      check(Number.isSafeInteger(value), '余额缺失或超出千分单位安全整数范围。');
      return value;
    };
    const exclude = [];
    let session;
    for (;;) {
      if (stopped()) return { results, uncertain };
      before = undefined;
      if (automatic) {
        const root = process.env.GAME_TEST_LOCAL_PLAYER_DIR || join(process.env.LOCALAPPDATA || homedir(), 'GameAutoTest', 'players');
        const resume = existsSync(pageState);
        lease = acquirePlayer({ root, operator: operator_token, currency, owner: job.workDir, gameId: game.id, createId, exclude, resume });
        check(lease, '未找到本款原测试玩家的占用记录，已保留页面进度，未换号或重新下注。');
        process.env.GAME_TEST_PLAYER = user_id = lease.id;
      }
      const canPay = job.pageTest && job.pageActions?.length !== 0;
      initial = lease?.fresh && canPay && !job.playLimits.automatic ? job.playLimits.maxSpend : 0;
      const funding = initial > 0 ? { init_amount: initial, init_amount_order_no: randomUUID().replaceAll('-', '') } :
        canPay && job.playLimits.automatic && !job.reconcile ? { init_amount: 0 } : {};
      session = await call('user_session', { user_name: user_id, currency, ...funding });
      check(session.token && session.user_id === user_id && session.player_id && typeof session.is_new === 'boolean',
        '登录结果缺少本测试玩家的完整会话。');
      try {
        before = await balance();
      } catch (error) {
        if (/^\d+$/.test(String(session.player_id))) record('SESSION', '测试玩家登录', 'PASS',
          '本测试玩家登录成功', '已登录，钱包余额尚未确认。', { playerId: String(session.player_id), newPlayer: session.is_new });
        throw error;
      }
      if (!lease || !canPay || before > 0 || job.reconcile || !job.playLimits.maxSpend) break;
      check(!lease.fresh && !existsSync(pageState), '本局测试余额不足，未重复初始化或更换在测玩家。');
      exclude.push(user_id);
      if (createId === user_id) createId = 'gat' + randomUUID().replaceAll('-', '').slice(0, 23);
      lease.release();
      lease = null;
    }
    record('SESSION', '测试玩家登录', 'PASS', '同环境、同一玩家，有效会话', automatic
      ? (session.is_new ? '已自动创建' : '已复用') + '专用测试玩家，已核对 ' + currency + ' 钱包余额。'
      : 'user_session 成功，已核对玩家、is_new 与会话字段。',
      /^\d+$/.test(String(session.player_id)) ? { playerId: String(session.player_id), newPlayer: session.is_new } : {});
    const playerId = String(session.player_id);
    if (job.historyPlayer) check(job.historyPlayer === playerId && !session.is_new, '补查历史未匹配上次玩家，未查看其他玩家的历史。');
    const walletKind = wallet ? 'single' : 'transfer';
    const topUp = async order => {
      check(order.walletKind === walletKind, '原补款钱包类型已变化，只能在原钱包查单。');
      if (wallet && !merchant && !order.queryOnly) {
        try { merchant = await readMerchant(job, cwd); }
        catch { throw Object.assign(new TaskError('无法核实本机商户加款回调，未发起加款。'), { rejected: true }); }
      }
      return fund({ call, balance, request, wallet, incrUrl: merchant?.currency === currency && merchant.incrUrl,
        playerId, userId: user_id, currency, environment }, order);
    };
    const lookupRound = roundLookup(job, cwd, playerId, currency, balance, readMerchant);
    const reconcile = async () => {
      phase = '原局只读核账';
      const state = JSON.parse(readFileSync(pageState, 'utf8'));
      const verified = await lookupRound(paymentOf(job, state, playerId, session.is_new));
      record('RECONCILE', '原局注单与钱包核对', 'PASS', '原局唯一已结算注单，金额与当前钱包一致',
        '期初 ' + verified.before + '，实扣 ' + verified.bet + '，派彩 ' + verified.award +
        '，税 ' + verified.tax + '，期末 ' + verified.closing + '（千分单位）。仅补查历史，不再下注。');
      return verified;
    };
    // 补款发生在下注之前。进程中断后只核对同一笔补款，绝不按未结注单重放。
    if (pageState && existsSync(pageState)) {
      const state = JSON.parse(readFileSync(pageState, 'utf8'));
      if (state.funding || (job.reconcile && state.fundingChecked && !state.active && !state.pending)) {
        uncertain = true;
        check(state.gameId === game.id && state.environment === environment && state.playerId === playerId && !session.is_new,
          '未对应原测试玩家，未查询补款。');
        await confirmFunding(pageState, state, topUp);
        uncertain = false;
        record('RECONCILE', '测试余额核对', 'PASS', '原补款已到账，未发起下注', '已核实原补款和钱包，未重复转入或下注。');
        results.push(...state.rows);
        return { results, uncertain, release: lease?.release };
      }
    }
    const verified = job.reconcile ? await reconcile() : undefined;
    const plan = interfacePlan(job);
    for (const [path, field, title] of [['query_rtp', 'rtp', '玩家 RTP 查询'], ['query_welfare_pool', 'val', '放分池查询']]) {
      if (!plan.query(path)) continue;
      try {
        const result = await call(path);
        if (path === 'query_rtp') check(result.user_id === user_id, '未确认玩家归属。');
        if (path === 'query_rtp' && (result[field] === null || result[field] === '')) {
          record(path.toUpperCase(), title, 'PASS', '返回本玩家的个人 RTP 配置',
            '查询成功，玩家未单独设置 RTP。未验证实际生效值，未更改任何设置。');
          continue;
        }
        check(result[field] != null, '未返回该项。');
        record(path.toUpperCase(), title, 'PASS', path + ' 返回 ' + field, '已取得 ' + field + '，未更改任何设置。');
      } catch {
        record(path.toUpperCase(), title, 'BLOCKED', path + ' 返回 ' + field, '未确认有效应答，未修改设置。');
      }
    }
    for (const repeat of plan.launches) {
      if (stopped()) return { results, uncertain };
      const launch = await call('game_url', { user_token: session.token, game_code: Number(game.id), language: 'en' });
      const link = await launchLink(launch.url, game, environment);
      const mismatch = verifyUrl(link, game, environment, session.player_id);
      if (!repeat && link.origin !== new URL(launch.url).origin) {
        record('ORIGINAL', '原始页面地址实测', 'UNTESTED', '原始页面地址加载并完成实测',
          '本地仅替换页面来源，保留取链路径和参数。原始远端页面未访问，不能作为原始页面验收。');
      }
      record(repeat ? 'REENTRY' : 'URL', repeat ? '重新取链' : '首次取链', mismatch ? 'FAIL' : 'PASS',
        '游戏链接满足本款必要参数与身份字段约定', mismatch || (game.vendor === 'CP' ? 'CP ' + game.urlVer + ' · ' + game.apiType : game.vendor) +
          ' 必需参数齐全，已按本款核对。');
      if (mismatch) break;
      if (!plan.initialize(repeat)) continue;
      try {
        const cpPage = environment === 'innertest' && job.pageTest === true && game.vendor === 'CP' &&
          ['V2_AUTH', 'V2_SSR'].includes(game.apiType);
        const detail = await timed('初始化', () => cpPage
          ? initializeCpPage(link, { apiType: game.apiType, playerId, cwd, stopped, target: url => target(url, environment) })
          : initialize(link, game, environment));
        record(repeat ? 'REINIT' : 'INIT', repeat ? '重新初始化' : '首次初始化', 'PASS', '按厂商执行无下注的初始化步骤', detail);
      } catch (error) {
        record(repeat ? 'REINIT' : 'INIT', repeat ? '重新初始化' : '首次初始化', 'BLOCKED', '初始化应答可用',
          error instanceof TaskError ? error.message : '无法取得可解析的初始化应答。');
      }
      if (repeat) pageLink = link;
    }
    const after = await balance();
    const delta = BigInt(after) - BigInt(before);
    uncertain = !!job.reconcile || delta !== 0n;
    record('BALANCE', '未下注时的余额变化', delta === 0n ? 'PASS' : 'FAIL', '取链与初始查询前后余额差为 0',
      '测试玩家余额差为 ' + delta + ' 个千分单位。');
    if (job.pageTest && pageLink && !stopped()) {
      if (delta !== 0n) {
        uncertain = true;
      } else {
        // 页面使用未经手动初始化消费的新链接。此后余额变化由每个动作单独核对。
        // 只重查页面地址与余额，补款、登录、点击和续步不重放。
        const pageRead = async (name, read) => {
          try { return await read(); }
          catch (error) {
            const cause = error.status === 502 ? 'HTTP 502' : error.cause?.code;
            if (!['HTTP 502', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(cause) || stopped()) throw error;
            log(name + '出现 ' + cause + '，等待后重新获取一次。未重放页面操作。', null, 'page');
            await delay(1500);
            if (stopped()) throw error;
            return read();
          }
        };
        const freshLink = async () => {
          const launch = await pageRead('取链', () => call('game_url', {
            user_token: session.token, game_code: Number(game.id), language: 'en'
          }));
          const link = await launchLink(launch.url, game, environment);
          check(!verifyUrl(link, game, environment, session.player_id), '实盘原始链接未通过本款身份检查。');
          phase = '后台页面';
          return link;
        };
        log('开始后台实测，核对玩法、盘面、账变和历史详情', null, 'page');
        uncertain = true;
        const options = { job, ask, log, balance: () => pageRead('查余额', balance), freshLink, topUp, walletKind,
          source: ctx.prompt(), modeSources: ctx.files, protocol: ctx.protocol,
          sampler, verified, playerId, lookupRound };
        let page = await inspectPage(null, cwd, options);
        try {
          if (page.uncertain && !page.funding && !verified && !stopped()) {
            options.verified = await reconcile();
            if (!stopped()) page = await inspectPage(null, cwd, options);
          }
        } finally {
          results.push(...page.rows);
        }
        uncertain = page.uncertain === true;
        log('已发起付费局 ' + page.paid + ' 次' + (uncertain ? '，账务待核对' : ''));
      }
    }
  } catch (error) {
    // 新玩家的初始入账随登录发出。未确认首笔余额时，不能因维护重启自动续跑。
    if (initial > 0 && before === undefined && stopReason(job) === 'maintenance') uncertain = true;
    record('GATE', '环境实测前提', 'BLOCKED', '指定环境可用且测试玩家身份明确',
      phase + ' · ' + (error instanceof TaskError ? error.message : '无法取得或解析应答，未自动重试。'));
  }
  if (job.pageTest && !stopped() && !results.some(row => row.ruleId.startsWith('PAGE-'))) {
    results.push({ ruleId: 'PAGE-LOAD', title: '后台页面实测', group: '页面与动画', status: 'BLOCKED',
      expected: '原始取链后按本款逐步核实玩法、牌面和历史',
      actual: '前置步骤未完成，页面操作没有可验收结果。', evidence: [] });
  }
  // 由调用方在实测检查点写入后归还玩家。暂停或待核账时仍保留原占用。
  return { results, uncertain, release: !uncertain && Number.isSafeInteger(before) ? lease?.release : undefined };
}
