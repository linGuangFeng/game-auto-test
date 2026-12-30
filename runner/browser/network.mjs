import { createHash } from 'node:crypto';
import { roundDigest } from './history.mjs';
import { initializedOffers, quoteReader } from './offers.mjs';

const digest = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
const noOffers = () => undefined;
const maxBody = 500000;
const assetTypes = new Set(['Script', 'Image', 'Font', 'Media', 'Stylesheet']);
const roundField = /^(?:round_?id|seq_no|order_?id|bid|oid|rid|grid)$/i;
const placement = /^(?:reels?|symbols?|screen|matrix|cards?|stops?|positions?|board|grid|layout|winlines?|paylines?|rl)$/i;
const amount = /^(?:bet|bet_gold|amount|total_?bet|balance|wallet|base_?bet|bet_?size|bet_?level|bet_?type|playbet|playdenom|reelpay|reward|payout|win|win_?amount|total_?win|free_?spins?|multiplier|bm|bl|bs|cs|ml|tw|aw|fsn|sc|purchased_feature_level)$/i;
const order = /^(?:order|round|term|wager|game_?round|transaction|bet)(?:_?(?:id|sn|no|number))$/i;
const commands = /^(?:init|launch|spin|bet|buy|bonus_buy|freespin_buy|freespin|respin|pick_cards|select_bonus|collect|gameResult|finish|close_session|bonus_chance|freespin_chance|freespin_and_bonus_chance)$/i;

// 选择值只保留按命令、字段、类型计算的摘要。不同请求里的选项不能拼成一次选择。
export const selectionFields = new Map([
  ['freespin', 'freespins_type'], ['select_bonus', 'name'], ['pick_cards', 'mode']
]);

export function selectionId(command, options) {
  const field = selectionFields.get(command);
  if (!field || typeof options?.[field] !== 'string' || !options[field]) return;
  const selected = [command, field, options[field]];
  if (command === 'pick_cards' && options.mode === 'any') {
    if (!Number.isSafeInteger(options.index) || options.index < 0) return;
    selected.push('index', options.index);
  }
  return createHash('sha256').update(JSON.stringify(selected)).digest('hex');
}

function stepFacts(data, result) {
  const command = data?.command ?? data?.flow?.command ?? data?.game?.action;
  if (typeof command !== 'string' || !commands.test(command)) return;
  result.command = command;
  const options = data.command ? data.options : data.flow ? data.features : { name: data.game?.freespins_variant_name };
  const id = selectionId(command, options);
  if (id) result.selection = id;
}

function parsed(text) {
  if (!text || text.length > maxBody) return;
  try { return JSON.parse(text); } catch {}
  if (text.includes('=') && text.length < 12000) return Array.from(new URLSearchParams(text), ([key, value]) => ({ [key]: value }));
}

// exchange 的业务包在 vals[1]。只读取明文 JSON，握手和非下注指令不能提供付费入口证据。
function cq9Fields(data, reply) {
  const outer = data?.req != null ? { req: data.req } : data;
  const request = data?.req === 2 && Object.keys(data).length === 2;
  if (!request && !(reply?.res === 2 && reply.err === 200 && reply.vals?.[0] === 1)) return outer;
  const frame = request ? data : reply;
  const text = Array.isArray(frame.vals) && frame.vals[1];
  if (typeof text !== 'string' || !text.startsWith('{')) return outer;
  let packet;
  try { packet = JSON.parse(text); } catch { return outer; }
  if (request) return { req: data.req, packet: packet.ID === 31 ? packet : { ID: packet.ID } };
  return [reply, { packet }];
}

function addRound(ids, info, value, playerId) {
  const id = roundDigest(value, playerId);
  if (id) ids.add(id);
  else if (playerId && roundDigest(value)) info.otherPlayer = true;
}

// 由包体大小限制工作量。迭代遍历，长列表或深层明细不能漏掉尾部的冲突局号。
function* fields(root) {
  const stack = [];
  function enter(value) {
    if (value && typeof value === 'object') {
      stack.push({ value, entries: Array.isArray(value) ? value.entries() : Object.entries(value).values() });
    }
  }
  enter(root);
  while (stack.length) {
    const { value, entries } = stack.at(-1);
    const field = entries.next();
    if (field.done) {
      stack.pop();
      continue;
    }
    const [key, item] = field.value;
    if (typeof key === 'string') yield { value, key, item, depth: stack.length - 1 };
    enter(item);
  }
}

// 完整摘要只用于本地核对和留证，页面定位只需要数量、金额和少量盘面样本。
export function observedRequest({ kind, status, request, response }) {
  function preview(info) {
    if (!info) return;
    const { boards, orders, rounds, ...rest } = info;
    return { ...rest, boards: boards.slice(0, 4), boardCount: boards.length,
      orderCount: orders.length, roundCount: rounds?.length || 0 };
  }
  return { kind, status, request: preview(request), response: preview(response) };
}

// 明确列出允许保留的业务字段。地址、请求头、票据、原始包和用户身份不入证据。
export function facts(text, kind, playerId, readOffers) {
  const result = { values: {}, boards: [] };
  const data = parsed(text);
  stepFacts(data, result);
  if (kind === '历史' && (!data || typeof data !== 'object')) result.bodyMissing = true;
  if (kind === '初始化') {
    const offers = readOffers ? readOffers(data) : initializedOffers(data?.options ?? data?.response?.options);
    if (offers) result.offers = offers;
  }
  const reply = kind === 'CQ9 通信' && Array.isArray(data) && data.length === 2 &&
    data[0]?.evt === 1 && data[1];
  const rounds = new Set(), orders = new Set(), modes = new Set();
  for (const { value, key, item, depth } of fields(kind === 'CQ9 通信' ? cq9Fields(data, reply) : data)) {
    if (roundField.test(key)) addRound(rounds, result, item, playerId);
    if (order.test(key) && (typeof item === 'string' || Number.isSafeInteger(item)) && item) orders.add(digest(item));
    if (placement.test(key) && Array.isArray(item)) {
      const flat = item.flat(3);
      if (flat.length && flat.length <= 120 && flat.every(x => (typeof x === 'number' && Number.isFinite(x)) ||
          (typeof x === 'string' && /^[A-Za-z0-9_-]{1,8}$/.test(x)))) {
        result.boards.push({ field: key, symbols: item });
      }
    }
    if (typeof item === 'number' || typeof item === 'string') {
      if (amount.test(key) && /^-?\d{1,14}(\.\d{1,8})?$/.test(item)) result.values[key] = String(item);
      if ((key === 'type' || key === 'game_type') && /^\d{1,3}$/.test(item)) result.values[key] = String(item);
      if (key === 'IsExtraBet' && /^[01]$/.test(item)) result.values.IsExtraBet = String(item);
      if (/^(id|cmd|req|res|commandId)$/i.test(key) && /^\d{1,3}$/.test(item)) result.values[key] = Number(item);
    }
    if (key === 'buy_feature' && item === true) modes.add(key);
    if (key === 'ReelSelected' && Array.isArray(item) && item.length === 5 && item.every(x => x === 0 || x === 1)) result.values.ReelSelected = item.join('');
    if (/^(command|action|method|mode|type|purchased_feature)$/i.test(key) && typeof item === 'string' && commands.test(item)) modes.add(item);
    if (/^(?:error|err|success|status|code)$/i.test(key) && depth <= 1) {
      // GameCq9ApiController.exchange 用 err=200 表示成功，握手应答不能代替游戏操作。
      const cq9 = value === reply && key === 'err' && item === 200 && (value.res === 1 || value.res === 2) &&
        Array.isArray(value.vals) && value.vals[0] === 1 && typeof value.vals[1] === 'string' && value.vals[1].length > 0;
      if (cq9 && value.res === 2) result.cq9Reply = true;
      if ((!cq9 && /^(?:error|err)$/i.test(key) && item && item !== '0') || (key === 'success' && item === false)) result.error = true;
      if (typeof item === 'number') result.values[key] = item;
    }
  }
  if (rounds.size) result.rounds = [...rounds];
  result.orders = [...orders];
  result.modes = [...modes];
  return result;
}

function route(path, method, info) {
  if (/history|log[-_](view|list)|userhistory|wager|detail_link|player_betting|order\/log/i.test(path)) return '历史';
  if (/\/(?:spin(?:-v2)?|gameResult)\/?$/i.test(path)) return '游戏操作';
  if (/\/bg\/api\/[^/]+\/[^/]+\/[^/]+/i.test(path) && method === 'POST') {
    return info.modes.some(m => /^(init|launch)$/i.test(m)) ? '初始化' : '游戏操作';
  }
  if (/initialData|initRoom|config-v2|clientinfo|auth\/(?:verify|session)|\/cp\/api\/v1\/[^/]+\/config$/i.test(path)) return '初始化';
  return '';
}

function resource(url) {
  const path = url.pathname;
  const name = path.split('/').at(-1);
  const filename = /^[\w.-]{1,80}\.(?:png|jpg|webp|js|css|json|mp3|woff2?|ttf|atlas|ogg|wasm)$/i.test(name) &&
    !/[\w-]{28,}|token|account|session|\d{10,}/i.test(name) ? name : '';
  return [filename, '#' + digest(url.origin + path)].filter(Boolean).join(' ');
}

// 只保留异常类别及脱敏后的脚本位置。异常原文、堆栈参数和查询串可能含登录信息。
function scriptFailure(details) {
  const frame = details?.stackTrace?.callFrames?.[0] ?? details;
  const url = URL.parse(frame?.url);
  const type = details?.exception?.className;
  const location = url && ['https:', 'http:'].includes(url.protocol) && Number.isInteger(frame.lineNumber)
    ? resource(url) + ':' + (frame.lineNumber + 1) + ':' + (frame.columnNumber + 1) : '';
  const kind = /^(?:Type|Syntax|Range|Reference|URI|Eval)?Error$/.test(type) ? type : '';
  return ['页面脚本异常', kind, location].filter(Boolean).join(' ');
}

export function monitor(browser, sampler, playerId, scope) {
  const sessions = new Map(), active = new Map(), requests = [], errors = [], resources = new Map();
  const quotes = quoteReader(scope);
  const readers = new Map();
  const pending = new Set();
  let phase = '加载', crashed = false, resourceCount = 0, visualChanges = 0;
  const visual = item => item.phase === phase && (item.type === 'Document' ||
    (assetTypes.has(item.type) && item.type !== 'Media'));
  function collect(item, call) {
    const task = call().catch(() => { item.bodyMissing = true; }).finally(() => pending.delete(task));
    pending.add(task);
  }
  function signal(type) {
    crashed = true;
    sampler?.signal('browser', type);
  }
  browser.on(({ method, params: p, sessionId }) => {
    if (method === 'Target.targetCrashed' && [...sessions.values()].some(t => t.targetId === p.targetId)) {
      signal(/oom/i.test(p.status) ? 'OOM' : 'CRASH');
    }
    const page = sessions.get(sessionId);
    if (!page) return;
    if (method === 'Inspector.targetCrashed') signal('CRASH');
    if (method === 'Runtime.exceptionThrown') errors.push(phase + ' · ' + scriptFailure(p.exceptionDetails));
    if (method === 'Runtime.consoleAPICalled' && p.type === 'error') errors.push(phase + ' · 控制台错误');
    if (!method.startsWith('Network.')) return;
    const id = sessionId + ':' + p.requestId;
    if (method === 'Network.requestWillBeSent') {
      const req = p.request;
      if (!/^https?:\/\//.test(req.url)) return;
      const url = new URL(req.url);
      const cq9 = req.method === 'POST' && /\/cq9\/?$/i.test(url.pathname) ? 'CQ9 通信' : undefined;
      const info = facts(req.postData, cq9, playerId);
      const kind = req.method === 'OPTIONS' || assetTypes.has(p.type) ? '' : cq9 ?? route(url.pathname, req.method, info);
      if (kind === '初始化' && req.method === 'POST') {
        const reader = quotes.forRequest(url.pathname, req.postData, url.searchParams);
        if (reader) readers.set(id, reader);
      }
      if (kind === '历史') {
        const ids = new Set(info.rounds);
        for (const [field, value] of url.searchParams) {
          if (field === 'round' || roundField.test(field)) addRound(ids, info, value, playerId);
        }
        if (ids.size) info.rounds = [...ids];
      }
      const item = { phase, kind, method: req.method, type: p.type, ref: resource(url), request: info, at: Date.now() };
      if (kind) requests.push(item);
      if (visual(item)) visualChanges++;
      active.set(id, item);
      return;
    }
    if (method === 'Network.webSocketFrameSent' || method === 'Network.webSocketFrameReceived') {
      const send = method.endsWith('Sent');
      const msg = { phase, kind: 'WS 通信', method: send ? '发送' : '接收', at: Date.now(),
        bytes: p.response.payloadData.length };
      if (p.response.opcode === 1) msg[send ? 'request' : 'response'] = facts(p.response.payloadData, undefined, playerId);
      requests.push(msg);
      return;
    }
    const item = active.get(id);
    if (!item) return;
    if (method === 'Network.responseReceived') {
      item.status = p.response.status;
      item.mime = p.response.mimeType;
      item.cached = !!(p.response.fromDiskCache || p.response.fromServiceWorker);
      item.type = p.type;
      if (item.status >= 400) errors.push(phase + ' · ' + item.type + ' HTTP ' + item.status + ' ' + item.ref);
      if (assetTypes.has(p.type) && /text\/html/.test(item.mime)) {
        errors.push(phase + ' · ' + item.type + ' 返回 HTML ' + item.ref);
      }
    }
    if (method === 'Network.loadingFailed' || method === 'Network.loadingFinished') {
      if (visual(item)) visualChanges++;
      active.delete(id);
      const readOffers = readers.get(id) ?? (scope ? noOffers : undefined);
      readers.delete(id);
      item.bytes = p.encodedDataLength;
      item.finished = Date.now();
      if (method === 'Network.loadingFailed') {
        item.failed = true;
        const cors = p.corsErrorStatus?.corsError;
        if (/^[A-Za-z]{1,80}$/.test(cors || '')) item.cors = cors;
        if (!p.canceled) errors.push(phase + ' · ' + (p.corsErrorStatus ? '跨域失败 ' : '资源或接口加载失败 ') +
          (item.cors ? item.cors + ' ' : '') + item.ref);
      } else if (item.kind && item.status >= 200 && item.status < 300 && item.type !== 'Document') {
        if (item.bytes >= 800000) item.bodyMissing = true;
        else collect(item, async () => {
          const { body, base64Encoded } = await page.send('Network.getResponseBody', { requestId: p.requestId }, 4000);
          item.response = facts(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body, item.kind, playerId, readOffers);
          if (item.response.bodyMissing) item.bodyMissing = true;
          item.hasBody = !item.bodyMissing && body.length > 0;
        });
      }
      if (!item.kind) {
        // 同阶段的相同资源应答合并次数，后续阶段的新资源和异常仍留证。
        const { request, at, finished, ...entry } = item;
        const key = JSON.stringify(entry);
        const previous = resources.get(key);
        resourceCount++;
        if (previous) {
          previous.count++;
          previous.lastFinished = finished;
        } else resources.set(key, { ...entry, at, finished, count: 1 });
      }
    }
  });
  return {
    requiresQuote: quotes.requiresQuote,
    attach(page) { sessions.set(page.sessionId, page); },
    begin(label) { phase = label; return requests.length; },
    async since(index) { await Promise.allSettled([...pending]); return requests.slice(index); },
    get loadingVisuals() { return [...active.values()].some(visual); },
    get visualChanges() { return visualChanges; },
    get crashed() { return crashed; },
    get errors() { return [...new Set(errors)]; },
    get evidence() { return { requests, resourceCount, resources: [...resources.values()], errors: [...new Set(errors)] }; }
  };
}

export async function samplePage(page, sampler, stage) {
  if (!sampler) return;
  const [heap, dom] = await Promise.all([
    page.send('Runtime.getHeapUsage').catch(() => null),
    page.send('Memory.getDOMCounters').catch(() => null)
  ]);
  await sampler.sample(stage, { browserHeapBytes: heap?.usedSize, browserNodes: dom?.nodes, browserDocuments: dom?.documents });
}
