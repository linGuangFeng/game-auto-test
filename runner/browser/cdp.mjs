import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TaskError } from '../ai/codex.mjs';

function chromium() {
  const paths = process.platform === 'win32'
    ? ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'].flatMap(name =>
        [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
          .filter(Boolean).map(root => join(root, name)))
    : ['/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const path = paths.find(existsSync);
  if (!path) throw new TaskError('未安装支持独立无头模式的 Chrome 或 Edge。');
  return path;
}

// 仅对调用方已核验的本次 H5 来源启用自测规则要求的跨域访问。
// 临时上下文与桌面浏览器、其他游戏及截图处理页隔离，不改请求、应答或浏览器全局设置。
export async function gamePage(browser, link) {
  const { browserContextId } = await browser.command('Target.createBrowserContext', {
    disposeOnDetach: true, originsWithUniversalNetworkAccess: [link.origin]
  });
  const { targetId } = await browser.command('Target.createTarget', { browserContextId, background: true, url: 'about:blank' });
  return browser.attach(targetId);
}

// 单独用户目录和匿名管道。命令行不携带原始取链，不连接桌面浏览器。
export async function launchBrowser(cwd) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|SYSTEMROOT|WINDIR|LOCALAPPDATA|APPDATA|PROGRAMFILES|HOME|USERPROFILE|LANG)$/i.test(name)));
  Object.assign(env, { TMP: cwd, TEMP: cwd, TMPDIR: cwd });
  const child = spawn(chromium(), ['--headless=new', '--remote-debugging-pipe',
    '--user-data-dir=' + join(cwd, 'browser'), '--disable-background-networking',
    '--disable-extensions', '--disable-sync', '--no-first-run', '--no-default-browser-check',
    '--disable-crash-reporter', '--disable-component-update', '--disable-popup-blocking',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--mute-audio',
    '--disable-backgrounding-occluded-windows', '--window-size=1280,800', 'about:blank'],
  { cwd, env, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let sequence = 0, buffer = '', closed = false;
  const pending = new Map(), listeners = new Set();
  const unavailable = () => new TaskError('独立无头浏览器连接中断。');
  function disconnect() {
    closed = true;
    for (const handler of pending.values()) handler.reject(unavailable());
    pending.clear();
  }
  child.on('error', disconnect);
  const exit = new Promise(resolve => child.once('close', () => { disconnect(); resolve(); }));
  child.stdio[3].on('error', disconnect);
  child.stdio[4].on('error', disconnect).setEncoding('utf8').on('data', chunk => {
    if (closed) return;
    buffer += chunk;
    if (buffer.length > 24000000) return disconnect();
    const records = buffer.split('\0');
    buffer = records.pop();
    for (const record of records) {
      if (!record) continue;
      try {
        const msg = JSON.parse(record);
        if (msg.id) {
          const handler = pending.get(msg.id);
          if (msg.error) handler?.reject(new TaskError('浏览器无法完成 ' + handler.method + '。'));
          else handler?.resolve(msg.result);
        } else {
          for (const listener of listeners) listener(msg);
        }
      } catch { disconnect(); }
    }
  });
  async function command(method, params = {}, sessionId, timeout = 12000) {
    if (closed) throw unavailable();
    const id = ++sequence;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { method, resolve, reject });
        timer = setTimeout(() => reject(new TaskError('浏览器操作超时 ' + method + '。')), timeout);
        child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      });
    } finally {
      pending.delete(id);
      clearTimeout(timer);
    }
  }
  async function close() {
    if (!closed) await command('Browser.close', {}, undefined, 1500).catch(() => {});
    await Promise.race([exit, delay(1800, null, { ref: false })]);
    if (child.exitCode === null) child.kill();
  }
  async function attach(targetId) {
    const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params, timeout) => command(method, params, sessionId, timeout);
    const evaluate = async (fn, ...args) => {
      const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails || !result) throw new TaskError('页面状态读取失败。');
      return result.value;
    };
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable', { maxPostDataSize: 20000 });
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    return { targetId, sessionId, send, evaluate };
  }
  async function tab() {
    return attach((await command('Target.createTarget', { url: 'about:blank', background: true })).targetId);
  }
  try {
    await command('Browser.getVersion');
    await command('Target.setDiscoverTargets', { discover: true });
    return { attach, tab, command, close, on: listener => listeners.add(listener) };
  } catch (error) {
    await close();
    throw error;
  }
}
