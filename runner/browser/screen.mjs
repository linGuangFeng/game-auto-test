import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TaskError } from '../ai/codex.mjs';
import { roundDigest } from './history.mjs';

// 只读布局。表单、账号标识和票据所在区域先定位，再在空白隔离页中遮盖像素。
function layout() {
  const masks = [], controls = [], surfaces = [], labels = [], historyRows = [];
  const sensitive = /(?:https?:|[?&]\w+=|password|authorization|account|player.?id|user.?id|session|ticket|token|用户名|账号|帳號|玩家编号|密码|凭据|\b\d{10,}\b|[A-Za-z0-9+/_=-]{26,}|[\w.-]+@[\w.-]+\.\w+)/i;
  let invalid = false, incomplete = false;
  function scan(doc, dx, dy, depth) {
    if (!doc?.body || depth > 4) return;
    const rect = r => ({ x: r.left + dx, y: r.top + dy, w: r.width, h: r.height });
    const visible = r => r.w > 0 && r.h > 0 && r.x < innerWidth && r.y < innerHeight && r.x + r.w > 0 && r.y + r.h > 0;
    // CQ9 历史详情是整行绑定点击事件，尾部的 SVG 箭头没有文字标签。
    if (depth === 0 && /^\/cq9\/history\/platform\/index(?:\.html)?$/.test(doc.location.pathname)) {
      for (const row of doc.querySelectorAll('.layout > .data-list')) {
        const arrow = row.querySelector(':scope > .arrow');
        const id = row.querySelector(':scope > .roundid')?.textContent.trim();
        if (!arrow || !/^(?:\d{1,20}-)?\d{1,20}$/.test(id || '') || !row.querySelector(':scope > .main-title') ||
          !row.querySelector(':scope > .date') || !row.querySelector(':scope > .wins')) continue;
        const box = rect(arrow.getBoundingClientRect());
        if (visible(box)) historyRows.push({ ...box, id });
      }
    }
    for (const element of doc.querySelectorAll('input,textarea,[contenteditable=true],iframe,canvas,button,a,[role=button],[role=menuitem],summary,[onclick],[id],[class]')) {
      const r = rect(element.getBoundingClientRect());
      if (!visible(r)) continue;
      const tag = element.localName;
      if (tag === 'iframe') {
        if (element.contentDocument?.body) scan(element.contentDocument, r.x, r.y, depth + 1);
        else { masks.push(r); incomplete = true; }
      } else if (tag === 'canvas') surfaces.push(r);
      else if (element.matches('input,textarea,[contenteditable=true]') ||
        /(?:user[-_]?name|avatar|nick[-_]?name|player[-_]?(?:id|name)|account[-_]?(?:name|id)|session[-_]?id|access[-_]?token)/i.test(element.id + ' ' + element.className)) {
        masks.push(r);
      } else if (controls.length < 65 && !element.disabled && element.getAttribute('aria-disabled') !== 'true' &&
          element.matches('button,a,[role=button],[role=menuitem],summary,[onclick]')) {
        const text = (element.getAttribute('aria-label') || element.innerText || element.title || '').trim();
        if (text && text.length <= 64 && !sensitive.test(text)) controls.push({ ...r, text });
      }
    }
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (!node.parentElement || node.parentElement.matches('script,style,noscript')) continue;
      const text = node.data.trim();
      if (!text) continue;
      const problem = /\b(?:NaN|undefined|Infinity)\b/.test(text);
      if (!problem && !sensitive.test(text) && (text.length > 120 || labels.length > 1200)) continue;
      const range = doc.createRange();
      range.selectNodeContents(node);
      const r = rect(range.getBoundingClientRect());
      if (!visible(r)) continue;
      if (problem) invalid = true;
      if (sensitive.test(text)) masks.push(r); else labels.push({ ...r, text });
    }
  }
  scan(document, 0, 0, 0);
  // 元宝和跳高高 2 在 16:9 游戏画布的左下角绘制局号，DOM 文本遍历无法识别。
  if (/^\/cq9\/(?:23|24)\/index\.html$/.test(location.pathname) && surfaces.length) {
    const w = Math.min(innerWidth, innerHeight * 16 / 9), h = w * 9 / 16;
    masks.push({ x: (innerWidth - w) / 2, y: (innerHeight + h) / 2 - h / 18, w: w / 3, h: h / 18 });
  }
  return { width: innerWidth, height: innerHeight, surfaces, controls, masks, invalid, incomplete, labels, historyRows,
    ready: document.readyState === 'complete' };
}

async function processPixels(encoded, masks) {
  const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const canvas = document.createElement('canvas');
  const w = canvas.width = img.width, h = canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  ctx.fillStyle = '#20242d';
  for (const { x, y, w: width, h: height } of masks) ctx.fillRect(x - 2, y - 2, width + 4, height + 4);
  const small = document.createElement('canvas');
  small.width = 128;
  small.height = 80;
  const sample = small.getContext('2d');
  sample.drawImage(canvas, 0, 0, 128, 80);
  const data = sample.getImageData(0, 0, 128, 80).data;
  const pixels = [];
  for (let i = 0; i < data.length; i += 4) pixels.push((data[i] * 3 + data[i + 1] * 6 + data[i + 2]) / 10 | 0);
  return { encoded: canvas.toDataURL('image/png').split(',')[1], pixels, w, h };
}

export function difference(a, b, point) {
  if (!a || !b) return 1;
  let changed = 0, total = 0;
  for (let i = 0; i < a.pixels.length; i++) {
    if (point && (Math.abs(i % 128 - point.x / 10) > 4 || Math.abs(Math.floor(i / 128) - point.y / 10) > 4)) continue;
    if (Math.abs(a.pixels[i] - b.pixels[i]) >= 18) changed++;
    total++;
  }
  return total ? changed / total : 1;
}

export async function capture(page, renderer, privateNames = []) {
  const meta = await page.evaluate(layout);
  for (const row of meta.historyRows) row.id = roundDigest(row.id);
  const hidden = meta.controls.filter(c => privateNames.some(n => n && c.text.includes(n)));
  for (const {text, ...box} of [...hidden, ...meta.labels]) if (privateNames.some(n => n && text.includes(n))) meta.masks.push(box);
  delete meta.labels;
  meta.controls = meta.controls.filter(c => !hidden.includes(c));
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const { encoded, pixels, w, h } = await renderer.evaluate(processPixels, data, meta.masks);
  if (w !== meta.width || h !== meta.height || !encoded) throw new TaskError('截图尺寸与页面不一致，已停止定位。');
  const png = Buffer.from(encoded, 'base64');
  const hash = createHash('sha256').update(png).digest('hex').slice(0, 12);
  return { ...meta, hash, png, pixels, blank: Math.max(...pixels) - Math.min(...pixels) < 10 };
}

export function persist(frame, directory, name) {
  const file = name + '.png';
  writeFileSync(join(directory, file), frame.png, { mode: 0o600, flag: 'wx' });
  frame.name = file;
  return file;
}

// 本机补查时按核账返回的局号查询，避免默认时间窗口过期后选中其他局。
export async function selectHistoryRound(page, origin, roundId, stop) {
  const entered = await page.evaluate((origin, id) => {
    if (location.origin !== origin || !/^\/cq9\/history\/platform\/index(?:\.html)?$/.test(location.pathname)) return false;
    const input = [...document.querySelectorAll('input.input')].find(el => el.offsetWidth > 0);
    if (!input || input.disabled || !input.closest('label')?.parentElement.querySelector('.idSearch-title')) return false;
    input.focus();
    input.value = id;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value === id;
  }, origin, roundId);
  if (!entered) throw new TaskError('未确认本机历史局号搜索框，未选择其他记录。');
  const searched = await page.evaluate(() => {
    const button = document.querySelector('.ga_quicksearch_order.focus');
    if (!button || button.innerText.trim() !== 'Search') return false;
    button.click();
    return true;
  });
  if (!searched) throw new TaskError('未确认历史查询控件，未继续。');
  for (let i = 0; i < 60 && !stop(); i++) {
    await delay(250);
    if (await page.evaluate(id => {
      const rows = document.querySelectorAll('.layout > .data-list > .roundid');
      if (rows.length !== 1 || rows[0].textContent.trim() !== id) return false;
      if (document.activeElement?.matches('input.input')) document.activeElement.blur();
      return true;
    }, roundId)) {
      await delay(500);
      return roundDigest(roundId);
    }
  }
  throw new TaskError('未找到唯一匹配的原局，未选择其他记录。');
}

export async function expandWinLines(page) {
  return page.evaluate(() => {
    if (location.pathname !== '/cq9/history/playerodh5/index.html') return false;
    const buttons = document.querySelectorAll('.winLine-data-switch:not(.disabled) > .add:not(.cross)');
    if (buttons.length !== 1 || !buttons[0].offsetWidth) return false;
    buttons[0].click();
    return true;
  });
}

function hit(x, y, history, scroll) {
  let doc = document, dy = 0, top = 0, bottom = innerHeight;
  for (let level = 0; level < 5; level++) {
    const node = doc.elementFromPoint(x, y);
    if (!node) break;
    if (node.localName === 'iframe') {
      if (!node.contentDocument) break;
      const rect = node.getBoundingClientRect();
      dy += rect.y;
      top = Math.max(top, dy);
      bottom = Math.min(bottom, dy + rect.height);
      x -= rect.x; y -= rect.y; doc = node.contentDocument;
      continue;
    }
    if (node.closest('input,textarea,select,form,[contenteditable=true],[disabled],[aria-disabled=true]')) break;
    if (scroll && node.closest('button,a,[role=button],[role=menuitem],summary')) break;
    if (node.localName === 'canvas') return { canvas: true };
    if (scroll) {
      if (node.closest('[onclick]')) break;
      for (let area = node; area; area = area.parentElement) {
        const overflow = doc.defaultView.getComputedStyle(area).overflowY;
        if (area !== doc.scrollingElement && !['scroll', 'auto', 'overlay'].includes(overflow)) continue;
        if (['hidden', 'clip'].includes(overflow) || area.scrollHeight <= area.clientHeight) continue;
        // 到达内部规则区底部时不能继续滚动背景页。
        if (area.scrollTop + area.clientHeight >= area.scrollHeight - 1) break;
        const rect = area.getBoundingClientRect();
        return { top: Math.max(top, dy + rect.top), bottom: Math.min(bottom, dy + rect.bottom) };
      }
      break;
    }
    if (history && node.closest('.layout > .data-list > .arrow') && !node.closest('button,a,[role=button],[onclick]')) {
      return { historyArrow: true };
    }
    const button = node.closest('button,a,[role=button],[role=menuitem],summary,[onclick]') || node;
    const label = (button.getAttribute('aria-label') || button.innerText || button.title || '').trim();
    if (label.length > 90 || !label || /充值|存款|提现|购物车|转账|自动播放|自动旋转|自动下注|auto.?play|auto.?spin|deposit|withdraw|cashier|login/i.test(label)) break;
    if (button.href && new URL(button.href, doc.location.href).origin !== doc.location.origin) break;
    return { label };
  }
  return null;
}

export class ChangedFrame extends TaskError {}

export async function verifyPoint(page, first, latest, action, expectedRound, historyOffset = 0) {
  const { x, y } = action;
  const contains = r => r.x <= x && r.y <= y && x < r.x + r.w && y < r.y + r.h;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 1 || x >= latest.width || y < 1 || y >= latest.height ||
      latest.masks.some(contains) || first.masks.some(contains) || latest.blank) {
    throw new TaskError('目标不在可操作范围内，未点击。');
  }
  if (difference(first, latest, action) > 0.25 || difference(first, latest) > 0.4) {
    throw new ChangedFrame('等待期间画面已变，未点击。');
  }
  const history = action.action === 'DETAIL' && action.state === 'list' && action.historyRow > 0;
  const scroll = action.action === 'HELP_SCROLL';
  const element = await page.evaluate(hit, x, y, history, scroll);
  if (scroll) {
    const { helpTop, helpBottom } = action;
    const covers = r => contains(r) && r.y <= helpTop && r.y + r.h >= helpBottom;
    const inside = element?.canvas ? first.surfaces.some(covers) && latest.surfaces.some(covers)
      : element?.top <= helpTop && element?.bottom >= helpBottom;
    if (action.state !== 'help' || !Number.isInteger(helpTop) || !Number.isInteger(helpBottom) ||
        helpTop < 0 || helpTop >= y || helpBottom <= y || helpBottom > latest.height || !inside) {
      throw new TaskError('未确认可向下滚动的规则内容区域，未操作。');
    }
    return;
  }
  if (history && element?.historyArrow) {
    const previous = first.historyRows.find(contains);
    const current = latest.historyRows.find(contains);
    const row = action.historyRow - historyOffset;
    if (previous?.id && previous.id === current?.id && (!expectedRound || previous.id === expectedRound) &&
        first.historyRows.indexOf(previous) + 1 === row && latest.historyRows.indexOf(current) + 1 === row) return previous.id;
  }
  if (expectedRound && action.action === 'DETAIL') throw new TaskError('历史条目与核账原局不一致，未点击。');
  if (element?.canvas && first.surfaces.some(contains) && latest.surfaces.some(contains)) return;
  const text = value => value.replace(/\s+/g, '').toLowerCase();
  if (!element?.label || !action.label || text(element.label) !== text(action.label)) {
    throw new TaskError('实际控件与定位结果不一致，未点击。');
  }
}

export async function click(page, { x, y, action, helpTop, helpBottom }) {
  if (action === 'HELP_SCROLL') {
    // 仅滚过已核实正文的一半，前后截图保留重叠，不触发按下和松开。
    const deltaY = Math.round((helpBottom - helpTop) / 2);
    return page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  }
  const dispatch = (type, buttons) => page.send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons, clickCount: 1
  });
  await dispatch('mousePressed', 1);
  await dispatch('mouseReleased', 0);
}
