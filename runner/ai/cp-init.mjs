import { setTimeout as delay } from 'node:timers/promises';
import { gamePage, launchBrowser } from '../browser/cdp.mjs';
import { TaskError } from './codex.mjs';

// InnerCpV2RequestAspect 用会话确定业务游戏，initialData 则按原厂 gid 和 ai 分流。
function bound(request, url, link, auth) {
  const fields = new URLSearchParams(request.postData);
  for (const [key, value] of url.searchParams) fields.append(key, value);
  const q = link.searchParams;
  for (const key of ['gid', 'ai', 't', 'token']) {
    if (fields.getAll(key).some(value => value !== q.get(key))) return false;
  }
  if (!auth) return fields.has('gid') && fields.has('ai');
  if (fields.has('t') || fields.has('token')) return true;
  const headers = new Map(Object.entries(request.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  let token = headers.get('web-token') || headers.get('token') || headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1];
  if (!token && headers.has('referer')) {
    const ref = new URL(headers.get('referer'));
    if (ref.origin === link.origin) token = ref.searchParams.get('token') || ref.searchParams.get('t');
  }
  return token === q.get('t');
}

function success(reply, auth, playerId, gid) {
  const data = reply?.data;
  if (!data || reply.error || (reply.result !== undefined && reply.result !== 0) ||
    (reply.info !== undefined && reply.info !== 'ok')) return false;
  if (auth) return reply.code === 200 && typeof data.token === 'string' && data.token.trim().length > 0 &&
    String(data.player?.id) === playerId;
  return reply.code === 0 && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length > 0 &&
    (data.game_info?.gid === undefined || String(data.game_info.gid) === gid);
}

// CP 的 H5 取链不指定 API 主机。每次在独立无痕上下文中观察正式页面，不重发、不点击。
export async function initializeCpPage(link, { apiType, playerId, cwd, target, stopped }, launch = launchBrowser) {
  const auth = apiType === 'V2_AUTH';
  const paths = auth ? ['/cp/api/v1/auth/verify', '/cp/api/v1/auth/session'] : ['/cp/config/initialData'];
  const browser = await launch(cwd);
  try {
    const page = await gamePage(browser, link);
    let requestId, path, origin, failure, received = false, finished = false;
    browser.on(({ sessionId, method, params: p }) => {
      if (sessionId !== page.sessionId || failure || finished) return;
      try {
        if (method === 'Network.requestWillBeSent') {
          if (requestId) {
            if (requestId === p.requestId) failure = '初始化请求发生重定向。';
            return;
          }
          if (p.request.method !== 'POST') return;
          const url = new URL(p.request.url);
          if (!paths.includes(url.pathname)) return;
          target(url);
          if (p.redirectResponse || new URL(p.documentURL).origin !== link.origin || !bound(p.request, url, link, auth)) {
            failure = '初始化请求未绑定原始取链的页面、游戏或会话。';
            return;
          }
          requestId = p.requestId;
          path = url.pathname;
          origin = url.origin;
        } else if (requestId && requestId === p.requestId) {
          if (method === 'Network.responseReceived') {
            const r = p.response, url = new URL(r.url);
            if (!(r.status >= 200 && r.status < 300)) failure = '页面初始化接口 HTTP 状态为 ' + r.status;
            else if (url.origin !== origin || url.pathname !== path || r.fromDiskCache || r.fromServiceWorker || r.fromPrefetchCache) {
              failure = '未核实本次初始化的原始接口应答。';
            } else received = true;
          } else if (method === 'Network.loadingFailed') failure = '页面初始化接口加载失败。';
          else if (method === 'Network.loadingFinished') finished = true;
        }
      } catch { failure = '初始化请求地址或字段未通过测试环境校验。'; }
    });
    const nav = await page.send('Page.navigate', { url: link.href }, 45000);
    if (nav.errorText) throw new TaskError('CP 原始游戏页面加载失败。');
    const deadline = Date.now() + 45000;
    while (!finished && !failure && !stopped() && Date.now() < deadline) await delay(100);
    if (failure || !received || !finished) throw new TaskError(failure || '未观察到本款完整的页面初始化请求和应答。');
    const { body, base64Encoded } = await page.send('Network.getResponseBody', { requestId });
    const reply = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
    if (!success(reply, auth, playerId, link.searchParams.get('gid'))) throw new TaskError('页面初始化应答缺少有效的成功包装或会话信息。');
    return '原始页面 POST ' + path + (auth ? ' 已核对会话和玩家。' : ' 已核对游戏与初始化数据。');
  } catch (error) {
    throw error instanceof TaskError ? error : new TaskError('无法核实 CP 页面初始化应答。');
  } finally {
    await browser.close();
  }
}
