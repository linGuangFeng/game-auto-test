import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TaskError } from './codex.mjs';
import { shouldStop } from './stop.mjs';
import { planGameplay, recordGameplay } from './gameplay.mjs';
import { store, prepareBalance, requiredBalance } from './page-state.mjs';
import { targets, pendingGoals, stepEvidence, observeGoals, settleGoals, trackProgress, skipTarget } from '../browser/targets.mjs';
import { gamePage, launchBrowser } from '../browser/cdp.mjs';
import { quoteReader } from '../browser/offers.mjs';
import { helpFrame, scrollHelp } from '../browser/help.mjs';
import { capture, ChangedFrame, click, difference, expandWinLines, persist, selectHistoryRound, verifyPoint } from '../browser/screen.mjs';
import { monitor, samplePage, observedRequest } from '../browser/network.mjs';
import { modes, coverageBudget, validateMode, wireMode, observeMode, boardEvidence, historyEvidence } from '../browser/modes.mjs';
import { allowed, beginClick, confirmNavigation, pagePlan } from '../browser/plan.mjs';
import { historyOrder, matchDetail, settledOrder } from '../browser/history.mjs';
import { actions, amount, clean, hints, inspect, payable } from '../browser/vision.mjs';

function requireIt(ok, message) {
  if (!ok) throw new TaskError(message);
}

// 只记录异常类型和本项目位置，避免把接口地址、响应或模型原文带进报告。
export function pageFailure(error) {
  if (error instanceof TaskError) return clean(error.message);
  const where = error?.stack?.match(/runner[\\/](?:ai|browser)[\\/]([\w-]+\.mjs:\d+:\d+)/)?.[1];
  const type = /^(?:Type|Range|Reference|Syntax|Timeout|Abort)Error$/.test(error?.name) ? error.name : '';
  return ['页面或模型评估中断，保留已完成的证据。', type, where].filter(Boolean).join(' ');
}

function testAddress(url, environment) {
  return !url.username && !url.password && (environment === 'local'
    ? ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && ['http:', 'https:'].includes(url.protocol)
    : environment === 'innertest' && url.protocol === 'https:' && url.hostname.endsWith('.pgf-nm2nd.com') && !url.port);
}

function success(item) {
  return item.status >= 200 && item.status < 300 && item.finished && item.hasBody && !item.failed &&
    !item.response?.error && ![401, 403, 500].includes(item.response?.values?.code);
}

export function receipt(requests) {
  const cq9 = requests.filter(r => r.kind === 'CQ9 通信' && r.request?.values?.req === 2);
  if (cq9.length) return cq9.every(r => success(r) && r.response?.cq9Reply);
  if (requests.some(r => r.kind === '游戏操作' && success(r))) return true;
  const sent = requests.findIndex(r => r.kind === 'WS 通信' && r.method === '发送');
  return sent >= 0 && requests.slice(sent + 1).some(r => r.kind === 'WS 通信' && r.method === '接收' &&
    r.response && (Object.keys(r.response.values).length || r.response.boards.length || r.response.orders.length));
}

function describe(items) {
  return items.slice(-6).map(item => {
    const mode = item.request?.modes?.join('、') || '';
    const boards = item.response?.boards?.length || 0;
    return [item.kind, mode, item.method, item.status, item.bytes == null ? '' : item.bytes + ' 字节',
      boards ? '盘面 ' + JSON.stringify(item.response.boards[0]).slice(0, 260) : '',
      item.response?.orders?.length ? '局号摘要 ' + item.response.orders.slice(0, 4).join('、') : '',
      item.response?.values && Object.keys(item.response.values).length ? '数值 ' + JSON.stringify(item.response.values).slice(0, 220) : '',
      item.ref].filter(Boolean).join(' ');
  });
}

const empty = { rows: [], paid: 0, spent: 0, pending: null, active: null, uncertain: false,
  previous: '', history: [], historyDone: [], variants: [], done: [], steps: 0, shots: 0 };

export async function inspectPage(link, cwd, { job, ask, log, balance, freshLink, topUp, walletKind, source, modeSources, protocol,
  sampler, playerId, verified, lookupRound }) {
  const { game, environment, workDir, playLimits } = job;
  const bgCommands = game.vendor === 'BG' && game.initProtocol !== 'JSON_RPC';
  const automatic = playLimits.automatic === true;
  const { maxRounds, maxSpend, maxHistory } = automatic ?
    { maxRounds: Infinity, maxSpend: Infinity, maxHistory: Infinity } : playLimits;
  const statePath = join(workDir, 'page-state.json');
  const directory = join(workDir, 'screenshots');
  const current = () => ({ rows: state.rows, paid: state.paid, funding: !!state.funding,
    uncertain: Boolean(state.uncertain || state.pending || state.active || state.funding) });
  const identity = { gameId: game.id, environment };
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { ...identity, ...structuredClone(empty) };
  const stop = () => shouldStop(job, state.active);
  const save = () => store(statePath, state);
  requireIt(state.gameId === game.id && state.environment === environment, '页面进度与测试目标不一致。');
  requireIt(!state.playerId || state.playerId === playerId, '登录玩家与原局不一致，禁止换号续测。');
  if (playerId) state.playerId = playerId;
  state.historyOrders ??= job.historyOrders?.slice() || [];
  state.samples ??= {};
  state.automatic = automatic;
  if (verified) {
    const saved = !state.active && !state.pending && state.reconciled;
    const round = saved ? saved.round : state.active;
    const pending = round?.payment || (saved ? saved.pending : state.pending);
    requireIt(round?.before === verified.before && pending?.cost === verified.bet &&
      await balance() === verified.closing, '核账后原局状态发生变化，保留现场。');
    const { roundId, ...amounts } = verified;
    state.reconciled = { ...amounts, pending, round };
    const order = historyOrder(verified);
    requireIt(order, '核账结果缺少有效局号，未选择其他记录。');
    state.historyOrders = [order];
    state.active = state.pending = null;
    state.wallet = verified.closing;
    state.uncertain = false;
    save();
  }
  requireIt(!job.reconcile || state.reconciled, '原局未核清，不执行页面操作。');
  if (state.finished) return current();
  mkdirSync(directory, { recursive: true });
  const context = hints(source, game);
  const plan = pagePlan(job, state.reconciled || state.recovery);
  const inScope = entry => plan.payments.includes(entry.kind);
  const declared = modes(game, modeSources, protocol).filter(inScope);
  let entries = (state.gameplay?.entries ?? state.offers ?? declared).filter(inScope);
  const planning = plan.payments.length && !state.historyStarted;
  // 每次继续都会打开新页面，保留已确认的清单和进度，丢弃之前的面板位置。
  if (state.inHelp) state.helpPending = true;
  state.inHelp = false;
  const sensitive = [process.env.GAME_TEST_PLAYER].filter(Boolean);
  const run = randomUUID().slice(0, 8);
  const filename = 'page-network-' + run + '.json';
  const networkPath = join(workDir, filename);
  let loaded = false, browser, network, page, renderer, frames = [], since = 0, last = '';
  let phase = state.historyStarted || (!plan.payments.length && plan.history) ? '历史' : '游戏';
  const pages = [], popups = [], closed = new Set();
  function record(id, title, status, expected, actual, pictures = frames, evidence = [], metrics = []) {
    const group = ({ PLAN: '玩法清单', HISTORY: '历史记录', DETAIL: '历史明细', RESOURCE: '资源与异常', LAYOUT: '盘面与动画',
      BOARD: '盘面与动画', FREE: '自然免费', 'BUY-FREE': '购买触发免费', 'EXTRA-FREE': '加押触发免费', BUY: '购买', EXTRA: '加押', CHOICE: '选择与续步',
      SPIN: '普通下注', STEP: '页面操作', LOAD: '页面加载', HALT: '执行状态', RECOVERY: '执行状态' })[id];
    const row = { ruleId: 'PAGE-' + id, title, status, expected, actual, group,
      screenshots: pictures.map(f => typeof f === 'string' ? f : f.name),
      evidence: [environment + ' · ' + new Date().toISOString(), ...evidence], metrics };
    state.rows.push(row);
    log(title + ' · ' + status, row);
  }
  async function account() {
    const result = await balance();
    requireIt(Number.isSafeInteger(result) && result >= 0, '未取得可复核的测试钱包余额。');
    return result;
  }
  async function assess(prompt, schema, images) {
    try {
      return await ask(prompt, schema, images, stop);
    } catch (error) {
      // CLI 内部重连不影响页面。原会话因网络失败退出后，只重读同一组证据。
      if (!error.network || stop()) throw error;
      log('模型连接中断，换会话复核原截图，不重放页面操作。', null, 'page');
      return ask(prompt, schema, images, stop);
    }
  }
  async function switchPage() {
    while (popups.length) {
      const next = popups.shift();
      if (closed.has(next.targetId)) continue;
      requireIt(phase === '历史', '游戏操作出现额外窗口，已停止点击。');
      page = await browser.attach(next.targetId);
      network.attach(page);
      pages.push(page);
    }
    while (pages.length && closed.has(pages.at(-1).targetId)) pages.pop();
    page = pages.at(-1);
    requireIt(page && !network.crashed, '浏览器页面已退出。');
  }
  async function take(stage, saveImage = true) {
    await switchPage();
    const origin = await page.evaluate(() => location.origin);
    requireIt(origin !== 'null' && testAddress(new URL(origin), environment), '页面离开所选测试环境，未再操作。');
    const frame = await capture(page, renderer, sensitive);
    return saveImage ? saveFrame(frame, stage) : frame;
  }
  function saveFrame(frame, stage) {
    persist(frame, directory, run + '-' + String(++state.shots).padStart(4, '0') + '-' + stage);
    return frame;
  }
  async function opening(stage) {
    // 有些页面在文档加载完成后才绘制游戏画布，补款重进也会短暂黑屏。
    const until = Date.now() + 20000;
    let frame;
    do {
      await delay(500);
      if (stop()) return;
      if (!await page.evaluate(() => document.readyState === 'complete' && !!document.body)) continue;
      frame = await take(stage, false);
      if (!frame.blank) break;
    } while (Date.now() < until);
    return saveFrame(frame ?? await take(stage, false), stage);
  }
  async function captureDetail() {
    if (environment === 'local' && await expandWinLines(page)) {
      await delay(500);
      frames.push(await take('detail-lines'));
    }
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    const step = frames.at(-1).height - 80;
    if (height <= frames.at(-1).height) return;
    requireIt(step > 0, '未取得可滚动的历史页面高度。');
    for (let y = step; y < height - 80; y += step) {
      if (stop()) return;
      await page.evaluate(top => window.scrollTo({ top, behavior: 'instant' }), y);
      await delay(250);
      frames.push(await take('detail-scroll'));
      requireIt(await page.evaluate(() => scrollY > 0), '未能滚动历史详情。');
    }
    requireIt(await page.evaluate(() => scrollY + innerHeight >= document.documentElement.scrollHeight - 1),
      '历史明细仍有未展示部分。');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    frames.push(await take('detail-top'));
  }
  try {
    requireIt(!state.pending && !state.uncertain && !state.active && !state.funding, '上次操作结果尚未核实，禁止重复点击，请先核对原局。');
    if (stop()) return current();
    requireIt(job.pageTest === true && typeof ask === 'function' &&
      typeof balance === 'function', '缺少页面测试授权、专用测试会话或图像评估能力。');
    requireIt(automatic || [maxRounds, maxSpend, maxHistory].every(v => Number.isSafeInteger(v) && v >= 0), '缺少明确有效的单款测试预算。');
    await confirmNavigation(state, account);
    save();
    // 先读本款源码再取正式游戏链接，避免等待模型时空耗游戏会话。动态价格仍等页面实际报价。
    if (!link && planning && !state.gameplay && !quoteReader({ game, modeSources, declared }).requiresQuote) {
      log('AI 正在按本款源码和规则整理玩法，取链后核对页面与报价', null, 'page');
      state.gameplay = await planGameplay(assess, source, plan.payments, entries, playLimits, []);
      entries = state.gameplay.entries;
      save();
      if (stop()) return current();
      log('本款初步确认购买和加押入口 ' + entries.length + ' 个，分项核对目标 ' + state.gameplay.goals.length + ' 个', null, 'page');
    }
    link ??= await freshLink();
    requireIt(testAddress(link, environment), '页面链接不属于选定的测试环境。');
    sensitive.push(...[link.searchParams.get('token'), link.searchParams.get('t')].filter(Boolean));
    state.wallet = await account();
    browser = await launchBrowser(cwd);
    network = monitor(browser, sampler, playerId, { game, modeSources, declared, ai: link.searchParams.get('ai') });
    page = await gamePage(browser, link);
    renderer = await browser.tab();
    pages.push(page);
    network.attach(page);
    browser.on(({ method, params }) => {
      if (method === 'Target.targetCreated' && params.targetInfo.type === 'page' &&
          pages.some(p => p.targetId === params.targetInfo.openerId)) popups.push(params.targetInfo);
      if (method === 'Target.targetDestroyed') closed.add(params.targetId);
    });
    log(environment === 'local' && game.vendor === 'CQ9' && process.env.GAME_TEST_LOCAL_CQ9_PAGE_ORIGIN
      ? '正在加载本机 CQ9 正式包，使用独立无头浏览器' : '正在加载原始链接，使用独立无头浏览器');
    const nav = await page.send('Page.navigate', { url: link.href }, 45000);
    requireIt(!nav.errorText, '游戏主文档导航失败。');
    frames = [await opening('open')];
    if (stop()) return current();
    await samplePage(page, sampler, '页面加载');
    let waits = 0, historyOpened = false, previousClick, rowSelected = 0;
    let done = false, expectedRound, selectedOrder, detailOrder, historyOffset = 0;
    let quoteReady = !network.requiresQuote && !state.offers, lastWait, waitingSince;
    const navigation = new Set();
    async function reopen(reason, stage) {
      const fresh = await freshLink();
      requireIt(fresh.origin === link.origin && fresh.pathname === link.pathname &&
        (!network.requiresQuote || fresh.searchParams.get('ai') === link.searchParams.get('ai')), '重进页面与原游戏不一致。');
      sensitive.push(...[fresh.searchParams.get('token'), fresh.searchParams.get('t')].filter(Boolean));
      since = network.begin(reason);
      quoteReady = !network.requiresQuote && !state.offers;
      loaded = false;
      const reload = await page.send('Page.navigate', { url: fresh.href }, 45000);
      requireIt(!reload.errorText, reason + '失败，未下注。');
      frames = [await opening(stage)];
      last = '';
      waits = 0;
      previousClick = undefined;
      state.inHelp = false;
      delete state.previous;
      navigation.clear();
    }
    while (!done) {
      await confirmNavigation(state, account);
      if (stop()) break;
      if (last && !state.active && last !== 'WAIT') {
        if (last === 'HISTORY' && game.vendor === 'CQ9' && verified?.roundId) {
          expectedRound = await selectHistoryRound(page, link.origin, verified.roundId, stop);
          frames.push(await take('history-match'));
        }
        if (last === 'DETAIL' && game.vendor === 'CQ9') await captureDetail();
        if (stop()) break;
      }
      const latest = frames.at(-1);
      const items = await network.since(since);
      store(networkPath, network.evidence);
      const offers = items.findLast(item => item.kind === '初始化' && success(item) && item.response?.offers)?.response.offers;
      if (offers && planning) {
        quoteReady = true;
        const conflict = offers.some(offer => entries.some(entry => entry.id === offer.id &&
          (entry.ratio !== offer.ratio || entry.kind !== offer.kind)));
        requireIt(!conflict, '初始化报价与本款合同不一致，未点击付费入口。');
        state.offers = offers;
        entries = offers.filter(inScope).map(offer => ({
          ...entries.find(entry => entry.id === offer.id), ...offer
        }));
        if (state.gameplay) state.gameplay.entries = entries;
      }
      if (planning && (!state.gameplay || state.reviewHelp)) {
        log('AI 正在按本款源码、规则和实际报价逐项确认玩法', null, 'page');
        // 逐屏识别过的规则保留原图供报告复核。汇总时发送其内容及尚未读出的图片，避免整组重复上传。
        const help = state.help || [];
        const pictures = help.filter((name, index) => !state.helpNotes?.[name] || index === help.length - 1);
        const gameplay = await planGameplay(assess, source, plan.payments, entries, playLimits,
          [...pictures, latest.name].map(name => join(directory, name)), help.map(name => state.helpNotes?.[name]).filter(Boolean));
        if (stop()) break;
        // 明确返回的初始化清单为准。仅凭模型推断不能启用停用档或动态未报价入口。
        if (state.offers || network.requiresQuote) {
          gameplay.entries = gameplay.entries.filter(entry => state.offers?.some(o => o.id === entry.id));
        }
        entries = gameplay.entries;
        state.gameplay = gameplay;
        delete state.reviewHelp;
        log('本款确认购买和加押入口 ' + entries.length + ' 个，分项核对目标 ' + gameplay.goals.length + ' 个', null, 'page');
        save();
        // 分析源码期间可能刚加载完游戏并收到实际报价。定位前重新采集，不能沿用加载图。
        if (!last) {
          frames = [await take('planned')];
          continue;
        }
      }
      if (state.recovery || state.reconciled) phase = '历史';
      const canPay = phase === '游戏' && plan.payments.length;
      const left = canPay ? Math.max(0, maxRounds - state.paid) : 0;
      const funds = canPay ? Math.max(0, maxSpend - state.spent) : 0;
      if (plan.history && state.paid && !state.active && (!left || !funds)) phase = '历史';
      const choices = allowed(plan, state, phase, left, funds);
      if (state.active) {
        const round = state.active;
        const responses = items.filter(item => item.kind === '游戏操作' && success(item));
        round.orders = [...new Set([...(round.orders || []), ...responses.flatMap(item => item.response?.rounds || [])])];
        // BG 的选择与原局续步另核本次应答，不能补作之前的起局凭证。
        if (!bgCommands || payable.has(state.pending?.action)) {
          round.outcome ??= observeMode(round.entry, responses);
          if (items.some(item => item.kind === 'CQ9 通信')) round.received = receipt(items);
          else round.received ||= receipt(items);
          round.wire ||= wireMode(round.entry, bgCommands ? responses : items);
        }
        save();
      }
      // 按确认的操作和应答计进度，重复等待、光效变化和普通日志不延后巡检。
      const replies = items.filter(r => r.response?.cq9Reply && success(r)).length;
      const progress = state.active && replies ? '应答/' + state.paid + '/' + replies :
        last && last !== 'WAIT' && !state.active ? [phase, last, state.paid, state.history.length].join('/') : undefined;
      log('正在核对' + phase + '第 ' + (state.steps + 1) + ' 步画面及实际应答', null, 'page', progress);
      const observed = items.slice(-5).map(observedRequest);
      const todo = left && funds ? targets(state, plan.payments, entries, funds) : [];
      // 规则页可能是分页，也可能是长列表。同一动作未推动内容时改用其他导航或关闭。
      const helpStuck = ['HELP_NEXT', 'HELP_SCROLL'].includes(last) && difference(frames[0], latest) < 0.003;
      if (helpStuck && choices.includes(last)) choices.splice(choices.indexOf(last), 1);
      const remaining = entries.filter(entry => todo.some(t => t.kind === entry.kind && t.id === entry.id));
      const view = await inspect(assess, directory, frames, state, { game: context, modes: entries, remaining, phase,
        targets: todo, goals: pendingGoals(state), allowed: choices, left, funds, observed,
        reading: state.inHelp && last !== 'CLOSE_HELP' });
      const { action } = view;
      if (view.state === 'disconnected') {
        record('BOARD', '游戏连接中断', 'BLOCKED', '游戏会话保持连接', view.issue, frames, [filename]);
        // 只重开未付费的规则阅读会话。中途断线必须重新进入规则并确认读完。
        requireIt(action === 'STOP' && view.issue && !latest.invalid && !latest.blank && !latest.incomplete &&
          phase === '游戏' && (state.readHelp || state.helpPending) && !state.reconnected && freshLink &&
          !state.paid && !state.active && !state.pending && !state.navigation && !state.uncertain && !state.funding,
          '游戏连接中断，当前状态无法自动重进。');
        const checkWallet = async () => {
          if (await account() === state.wallet) return;
          state.uncertain = true;
          throw new TaskError('断线重进期间钱包变化，保留原记录。');
        };
        await checkWallet();
        if (stop()) break;
        state.reconnected = true;
        save();
        await reopen('断线重进', 'reconnect');
        if (stop()) break;
        await checkWallet();
        log('规则核对期间断线，已重新进入本款游戏并核对余额。', null, 'page');
        continue;
      }
      if (state.inHelp && view.state === 'help' && !state.help?.includes(latest.name)) {
        (state.help ??= []).push(latest.name);
        if (view.board && !view.issue && !latest.invalid) (state.helpNotes ??= {})[latest.name] = view.board;
      }
      const changed = frames.length > 1 && frames.slice(1).some(f => difference(frames[0], f) >= 0.003);
      const evidence = [filename, ...describe(items)];
      const board = [view.board, view.lossBasis,
        ...(view.awards || []).slice(0, 20).map(item => clean([item.pattern, item.positions, item.formula].join(' · ')))].filter(Boolean).join('。');
      if (view.state === 'detail' && (last !== 'NEXT' || detailOrder)) {
        // 翻步可以没有新请求，但新返回的明细不能指向另一局。
        detailOrder = matchDetail(state.historyOrders, detailOrder?.id || selectedOrder, items);
      }
      const matchedDetail = view.state === 'detail' && detailOrder;
      const boardChecked = (matchedDetail?.currency ? historyEvidence(view, matchedDetail) : boardEvidence(view)) &&
        !latest.invalid && !latest.blank && !view.issue;
      if (view.duplicateLabel && !state.rows.some(row => row.ruleId === 'PAGE-LAYOUT')) {
        record('LAYOUT', '重复线数标识局部遮挡待复核', 'BLOCKED', '两侧线数标识完整可见', view.duplicateLabel, frames, evidence);
      }
      if (view.issue || latest.invalid) record('BOARD', '画面异常待复核', latest.invalid ? 'FAIL' : 'BLOCKED',
        '数值有效、布局完整、画面与实际玩法一致', view.issue || '可见内容存在非数值或未定义字段。', frames, evidence);
      if (!loaded && !latest.blank && latest.ready && !['loading', 'unknown'].includes(view.state)) {
        loaded = true;
        record('LOAD', '游戏可见界面', 'PASS', '主页面已加载且能辨认游戏操作阶段',
          '无头浏览器已确认界面阶段 ' + view.state + '。' + view.amounts, [latest], evidence);
      }
      if (last && !state.active && last !== 'WAIT') {
        const id = last === 'HISTORY' ? 'HISTORY' : 'STEP';
        const ok = changed && (last !== 'HISTORY' || ['list', 'detail'].includes(view.state)) &&
          (last !== 'CLOSE_HELP' || ['ready', 'menu'].includes(view.state));
        record(id, actions[last], ok ? 'PASS' : 'BLOCKED', '点击后出现对应的可辨识界面',
          '当前阶段 ' + view.state + '。' + view.amounts, frames, evidence);
        if (last === 'CLOSE_HELP' && ok && !view.issue && !latest.invalid && !latest.blank) {
          state.inHelp = false;
          delete state.helpPending;
          state.readHelp = state.reviewHelp = true;
          save();
          last = '';
          continue;
        }
      }
      if (state.active) {
        const round = state.active;
        round.frames ||= changed;
        if (view.free && (!view.board || !view.freeStep)) round.freeUnknown = true;
        const step = stepEvidence(state, round, view, changed && !latest.invalid && !latest.blank, bgCommands ? items : [], success);
        observeGoals(state, round, view, step?.action, step?.ok, latest.name, step);
        round.evidence = [...new Set([...round.evidence, ...evidence])].slice(-18);
        if (view.free && view.board && view.freeStep && !round.free) {
          round.free = true;
          const id = round.kind === 'SPIN' ? 'FREE' : round.kind + '-FREE';
          state.done.push(id);
          record(id, actions[round.kind] + '触发免费 · ' + (round.variant || '普通入口'),
            round.received && round.wire ? 'PASS' : 'BLOCKED', '实际观察对应来源的免费阶段、盘面和轮次',
            view.freeStep + ' ' + board + ' ' + view.amounts, frames, evidence);
        }
        if (step) {
          record('CHOICE', actions[step.action], step.ok ? 'PASS' : 'BLOCKED', '原局续步后产生可见变化，有业务命令时另核本步应答',
            step.detail + ' · ' + view.board + ' ' + view.amounts, frames, evidence);
        }
        if (state.recovery) {
          if (view.state === 'ready') {
            const after = await account();
            requireIt(!view.issue && !latest.invalid && !latest.blank && after === state.recovery.balance &&
              amount(view.visibleCredit) === after, '重进后的画面余额与原局钱包未对齐，保留待核记录。');
            record('RECOVERY', '原局重进余额核对', 'PASS', '原局钱包与重进余额一致，后续限查历史',
              '费用 ' + round.cost + '，画面奖 ' + state.recovery.win + '，余额 ' + after + '（千分单位）。未重复下注。',
              [...state.recovery.screenshots, latest.name], round.evidence);
            state.wallet = after;
            const order = await settledOrder(round, lookupRound);
            if (order) state.historyOrders.push(order);
            state.active = null;
            state.pending = null;
          } else requireIt(action === 'WAIT', '重进后未见主界面，禁止操作。');
        } else if (['ready', 'settled'].includes(view.state)) {
          const after = await account();
          const received = amount(view.netWin);
          const exact = received !== null && after - round.before === received - round.cost;
          const known = round.received && exact && !!view.board && round.frames;
          let origin = round.entry ? round.entry.rule + ' · ' + round.entry.id + ' · ' + round.entry.ratio + 'B' : actions[round.kind];
          if (round.outcome) origin += ' · 随机结果 ' + round.entry.field + '=' + round.outcome;
          const captures = [...new Set([...round.screenshots, ...frames.map(f => f.name)])];
          record(round.kind, '第 ' + state.paid + ' 局 · ' + actions[round.kind] + (round.variant ? ' · ' + round.variant : ''), known && round.wire ? 'PASS' : 'BLOCKED',
            '单次点击、游戏应答、终态盘面、可见金额和钱包变化相符',
            origin + (round.wire ? '，' : '，缺少协议内的入口标识，') + '费用 ' + round.cost + '，净奖 ' + (received ?? '未知') + '，余额差 ' + (after - round.before) +
            '（千分单位），' + (round.received ? '已取得操作应答。' : '缺可核对应答。') + view.amounts,
            captures, round.evidence, [{ name: '累计测试费用', value: state.spent, unit: '千分单位', limit: maxSpend }]);
          record('BOARD', '第 ' + state.paid + ' 局盘面与动画',
            boardChecked && round.frames ? 'PASS' : 'BLOCKED',
            '逐格核对可见盘面、实际有效线或未中奖依据及金额', origin + ' · ' + (board || '未识别终态牌面。') + (boardChecked ? '' : '。盘面、有效线或计算依据不足。'), captures, round.evidence);
          requireIt(known, '本局结算、盘面或操作应答尚未核清，不再点击或发起下一局。');
          const hits = settleGoals(state, round, received, boardChecked && round.frames);
          const newOutcome = round.wire && round.outcome && !state.samples[round.kind + '/' + round.variant]?.includes(round.outcome);
          trackProgress(state, round, hits, newOutcome);
          for (const { goal, proof, screenshot } of hits) {
            record(round.kind, '玩法命中 · ' + goal.name, 'PASS', goal.expect, origin + ' · 第 ' + state.paid + ' 局 · ' +
              (proof || board), [...new Set([...captures, ...(screenshot ? [screenshot] : [])])],
              [goal.evidence, ...(goal.selection?.refs || []), ...round.evidence]);
          }
          state.done.push(round.kind);
          if (round.kind !== 'SPIN') {
            const key = round.kind + '/' + round.variant;
            state.variants.push(key);
            if (!round.wire) (state.unverified ??= []).push(key);
            if (round.wire && round.outcome) (state.samples[key] ||= []).push(round.outcome);
          }
          const order = await settledOrder(round, lookupRound);
          if (order) state.historyOrders.push(order);
          state.active = null;
          state.pending = null;
          state.wallet = after;
        }
      }
      if (view.state === 'list' || view.state === 'detail') {
        phase = '历史';
        historyOpened = true;
        if (view.state === 'detail') {
          const number = Number(view.historyRow);
          const step = Number(view.historyStep);
          const marker = number + '-' + step;
          requireIt(number > 0 && number <= maxHistory && step > 0 && (!rowSelected || number === rowSelected),
            '当前明细与所选历史序号不一致，未继续。');
          requireIt(step === 1 || state.history.includes(number + '-' + (step - 1)), '明细步骤不连续，当前历史未完整核实。');
          if (!state.history.includes(marker)) {
            const ok = matchedDetail && boardChecked && changed;
            const identity = matchedDetail ? '已匹配本次下注局号。' : '未能关联本次下注局号，仅记录展示。';
            record('DETAIL', '历史第 ' + number + ' 条 · 第 ' + step + ' 步', ok ? 'PASS' : 'BLOCKED',
              '按原局展开本步明细，核对盘面、计算、币种及布局', identity + board + ' ' + view.amounts + ' ' + view.currency,
              frames, matchedDetail ? [...evidence, '原局明细核对 · 押注 ' + (amount(view.historyBet) ?? '未知') +
                '，总派奖 ' + (amount(view.historyPayout) ?? '未知') + '（千分单位），币种 ' + (view.currency || '未知')] : evidence);
            state.history.push(marker);
          }
          if (view.lastDetail && !state.historyDone.includes(number)) state.historyDone.push(number);
          if (view.lastDetail && number >= maxHistory) {
            if (!view.historyComplete) record('HISTORY', '历史核对上限', 'BLOCKED', '核对全部可见记录',
              '已达历史条目预算，其余记录未核对。', [latest]);
            done = true;
          }
        }
      }
      state.previous = [actions[last] || '打开页面', view.state, view.board, view.amounts].join(' · ');
      state.steps++;
      save();
      if (stop() || done) break;
      if (latest.invalid || view.issue) throw new TaskError('已保留异常画面，暂停后续点击。');
      requireIt(choices.includes(action), '识别出的动作超出当前阶段或测试范围，未点击。');
      const pending = left && funds ? targets(state, plan.payments, entries, funds) : [];
      const next = pending[0];
      if (action === 'SKIP') {
        requireIt(next && view.reason && !state.active && ['ready', 'settled'].includes(view.state),
          '当前入口或无法执行的原因不明确。');
        skipTarget(state, next, view.reason);
        record(next.kind, '入口受阻 · ' + next.name, 'BLOCKED', '确认实际可用的入口和总价', view.reason, frames, evidence);
        save();
        last = '';
        continue;
      }
      if (next && ['DONE', 'HISTORY'].includes(action)) {
        requireIt(!navigation.has('retry/' + state.paid), '仍有可测目标，页面未能继续定位，已保留未覆盖项。');
        navigation.add('retry/' + state.paid);
        last = '';
        continue;
      }
      if (action === 'DONE') {
        requireIt(!state.active && (plan.history ? historyOpened && view.historyComplete &&
          (view.state !== 'detail' || view.lastDetail) : loaded),
          '历史范围未核实，不能标记完成。');
        done = true;
        break;
      }
      if (action === 'STOP') throw new TaskError('界面无法可靠定位。' + view.reason);
      if (action === 'WAIT') {
        // 仅在本地免费局连续显示相同奖金、扣款和实收均对齐时重进一次。
        const round = state.active;
        const win = view.payoutScreen ? amount(view.visibleWin) : null;
        if (waits >= 4 && plan.history && !state.recovery && environment === 'local' &&
            freshLink && round?.kind === 'SPIN' && round.free &&
            round.received && round.wire && round.frames && ['playing', 'free'].includes(view.state) &&
            !latest.blank && !latest.incomplete && win > 0 && round.lastWin === win && round.lastCount === items.length &&
            amount(view.visibleCredit) === round.before - round.cost) {
          const after = await account();
          requireIt(after === round.before - round.cost + win, '原局钱包与画面奖未对齐，未重进或重放。');
          state.recovery = { balance: after, win, screenshots: [...round.screenshots, latest.name] };
          record('HALT', '原局画面停留', 'BLOCKED', '原局完成并回显余额',
            '画面仍显示扣注后余额，钱包已与画面奖对齐。停止原局点击，重进核对余额和历史。', frames, round.evidence);
          save();
          if (stop()) break;
          const next = await freshLink();
          requireIt(next.origin === link.origin && next.pathname === link.pathname, '重进页面与原游戏不一致。');
          sensitive.push(next.searchParams.get('token'));
          since = network.begin('重进核账');
          const nav = await page.send('Page.navigate', { url: next.href }, 45000);
          requireIt(!nav.errorText, '重进页面导航失败。');
          waits = 0;
          last = '';
          await delay(2000);
          frames = [await take('reentry')];
          continue;
        }
        if (round) {
          round.lastWin = win;
          round.lastCount = items.length;
        }
        // 加载页的宣传文字和模型对同一画面的不同描述不代表游戏进展。
        const waiting = ['loading', 'unknown'].includes(view.state)
          ? [view.state, network.evidence.resourceCount, items.length].join('/')
          : [view.state, view.board, view.freeStep, items.length, state.paid].join('/');
        if (lastWait !== waiting || !waits) {
          waitingSince = Date.now();
          waits = 0;
        }
        lastWait = waiting;
        waits++;
        requireIt(waits <= 4 || Date.now() - waitingSince < 45000, '持续等待未见新的盘面、步骤或应答，已保留现场。');
        last = 'WAIT';
        await delay(1500);
        frames = [...frames.slice(-2), await take('wait')];
        continue;
      }
      waits = 0;
      if (state.active) delete state.active.lastWin;
      requireIt(loaded && !latest.blank && !latest.incomplete, '页面未就绪或含无法核实的跨域画面。');
      requireIt(view.confidence >= 92 && view.confidence <= 100 && view.label &&
        !/自动|充值|提现|转账|存款|auto.?play|auto.?spin|deposit|withdraw/i.test(view.label), '按钮含义或坐标不明确，未点击。');
      if (action === 'ENTER') requireIt(view.state === 'intro', '未明确识别为游戏入口。');
      if (action === 'HELP') requireIt(['ready', 'menu'].includes(view.state), '未确认游戏内的免费帮助入口。');
      if (['HELP_NEXT', 'HELP_SCROLL', 'CLOSE_HELP'].includes(action)) requireIt(view.state === 'help', '当前不是本款规则页面。');
      if (action === 'CLOSE_MENU') requireIt(view.state === 'menu', '未确认可收起的游戏菜单。');
      if (action === 'CLOSE_OFFER') requireIt(['ready', 'offer'].includes(view.state), '未确认可无费关闭的选项。');
      if (state.active) requireIt(['CHOICE', 'CONTINUE'].includes(action), '本局尚未完成，禁止再次下注。');
      if (['CHOICE', 'CONTINUE'].includes(action)) requireIt(state.active && ['free', 'choosing', 'playing'].includes(view.state),
        '当前阶段没有确认可续步的原局。');
      // 打开菜单也可能是为读规则，只有确定要查历史时才切换阶段。
      if ((action === 'MENU' && !next && plan.history) || ['HISTORY', 'DETAIL', 'NEXT', 'BACK'].includes(action)) {
        requireIt(plan.history, '本次未选择历史核对，未点击。');
        phase = '历史';
        state.historyStarted = true;
        if (!maxHistory) { done = true; break; }
        if (action === 'NEXT') requireIt(['detail', 'list'].includes(view.state), '当前不在历史列表或明细。');
        if (action === 'DETAIL') {
          const next = state.historyDone.length + 1;
          requireIt(view.historyRow === next, '历史条目序号不连续，未继续。');
          rowSelected = view.historyRow;
          requireIt(view.state === 'list' && view.historyRow > 0 && view.historyRow <= maxHistory &&
            !state.historyDone.includes(view.historyRow), '该历史条目已核对或超出预算。');
        }
        if (action === 'BACK') requireIt(view.state === 'detail' && view.lastDetail, '历史尚有未核对的明细步骤。');
      }
      const paid = payable.has(action);
      const cost = amount(view.price);
      let entry;
      if (paid) {
        requireIt(plan.payments.includes(action) && phase === '游戏' && ['ready', 'offer', 'settled'].includes(view.state) && left > 0 &&
          cost > 0 && cost <= funds, '未识别明确总价或剩余预算不足。');
        requireIt(action === 'SPIN' || (quoteReady && entries.some(e => e.kind === action)),
          '本次初始化未提供可核实的付费入口，未点击。');
        const target = pending.find(t => t.kind === action && t.id === view.variant);
        requireIt(target && target.tries === next.tries, '当前付费按钮不对应待测目标，未点击。');
        entry = validateMode(entries, view, state.variants, cost, state.samples, target.goals.length > 0);
      } else requireIt(!view.price || cost === 0, '非付费步骤存在费用风险，未点击。');
      const key = [state.paid, latest.hash, action, view.x, view.y].join('/');
      requireIt(key !== previousClick, '画面与控件未变化，未重复点击。');
      const before = await account();
      if (paid && before < cost) {
        requireIt(topUp && freshLink, '测试钱包余额不足，未点击。');
        const base = entry ? amount(view.basePrice) : cost;
        if (stop()) break;
        const total = requiredBalance(pending, entries, base, cost, left, funds);
        await prepareBalance(statePath, state, before, total, topUp, walletKind);
        record('FUND', '测试钱包补差', 'PASS', '按本轮已核实入口的费用准备测试余额',
          '原余额 ' + before + '，补入 ' + (state.wallet - before) + '，复查余额 ' + state.wallet + '（千分单位）。未下注。', []);
        if (stop()) break;
        await reopen('补款后刷新', 'funded');
        continue;
      }
      const fresh = await take('verify', false);
      try {
        const selected = await verifyPoint(page, latest, fresh, view, expectedRound, historyOffset);
        if (action === 'DETAIL') {
          selectedOrder = selected;
          detailOrder = undefined;
        }
      } catch (error) {
        // 尚未发送操作。画面更新后重新识别，旧的报价、坐标和按钮均不沿用。
        if (!(error instanceof ChangedFrame) || state.active) throw error;
        const marker = ['changed', state.paid, latest.hash, action].join('/');
        requireIt(!navigation.has(marker), '相同画面反复变化，未能定位稳定的控件。');
        navigation.add(marker);
        log('等待期间画面变化，已丢弃旧坐标，重新识别当前页面。', null, 'page');
        frames = [saveFrame(fresh, 'changed')];
        last = '';
        continue;
      }
      if (stop()) break;
      const step = actions[action];
      if (paid && !state.paid) {
        state.base = entry ? amount(view.basePrice) : cost;
        const budget = coverageBudget(entries, state.base, plan.payments.includes('SPIN'));
        if (budget.rounds > maxRounds || budget.cost > maxSpend) {
          state.budgetGap = '按当前基础总注核算，所选入口及已知分支各一次至少需 ' + budget.rounds + ' 局、' +
            budget.cost / 1000 + ' 个货币单位。已保留手动上限。';
          log(state.budgetGap);
        }
      }
      if (!paid && !state.active) {
        const marker = [state.paid, state.history.length, Object.keys(state.skipped || {}).length,
          latest.hash, action, view.x, view.y].join('/');
        requireIt(!navigation.has(marker), '相同画面和导航动作没有推进测试，已保留未覆盖项。');
        navigation.add(marker);
      }
      if (action === 'HELP') state.helpPending = state.inHelp = true;
      if (action === 'CHOICE' && view.choiceId) {
        const choice = pendingGoals(state).find(g => g.id === view.choiceId && g.test === 'CHOICE' &&
          g.kind === state.active.kind && g.variant === state.active.variant);
        requireIt(choice, '选择项与当前入口的待测分支不一致。');
        state.active.choice = { id: choice.id, label: clean(view.label) };
      }
      if (paid) delete state.fundingChecked;
      const operation = beginClick(state, view, before, cost, entry, latest.name);
      save();
      since = network.begin(step);
      previousClick = key;
      last = action;
      log((action === 'HELP_SCROLL' ? '页面滚动' : '页面点击') + ' · ' + step);
      await click(page, view);
      if (action === 'NEXT' && view.state === 'list') historyOffset = state.historyDone.length;
      await delay(280);
      const middle = await take('middle');
      await delay(paid || state.active ? 2100 : 850);
      const after = state.inHelp ? saveFrame(await helpFrame(network, take, stop), 'after') : await take('after');
      frames = [latest, middle, after];
      if (action === 'HELP_SCROLL') await scrollHelp(page, view, frames, take, stop);
      if (paid) state.active.screenshots = frames.map(f => f.name);
      // 模型核对前先保存当前截图及动作，异常退出后也能看到现场。
      operation.screenshots = frames.map(f => f.name);
      save();
      await samplePage(page, sampler, step);
    }
    await confirmNavigation(state, account);
    if (!stop()) {
      state.finished = !state.active && !state.pending;
    }
  } catch (error) {
    if (state.navigation && !state.uncertain) {
      try { await confirmNavigation(state, account); } catch { state.uncertain = true; }
    }
    if (!stop()) record('HALT', '页面测试暂停', 'BLOCKED', '仅在可核实的安全边界继续',
      pageFailure(error), frames, network ? [filename] : []);
  } finally {
    if (!stop() && planning) recordGameplay(state, entries, record);
    state.uncertain = Boolean(state.funding || state.pending || state.active || state.uncertain);
    if (browser) await browser.close();
    if (network) {
      store(networkPath, network.evidence);
      const issues = network.errors;
      record('RESOURCE', issues.length ? '【归因待核】浏览器异常' : '本轮页面资源与脚本',
        issues.length ? 'FAIL' : loaded ? 'PASS' : 'BLOCKED', '本轮实际加载过程中无脚本、网络、跨域或资源错误',
        '已记录 ' + network.evidence.resourceCount + ' 条资源应答，' + issues.length +
        ' 类异常。仅限观察到的场景，不推断源站责任。', [], [filename, ...issues.slice(0, 16)]);
    }
    save();
  }
  return current();
}
