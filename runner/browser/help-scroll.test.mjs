import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gamePage, launchBrowser } from './cdp.mjs';
import { textShift, scrollHelp } from './help.mjs';
import { inspect } from './vision.mjs';
import { capture, click, verifyPoint } from './screen.mjs';

const scroll = { action: 'HELP_SCROLL', state: 'help', x: 160, y: 150, label: '规则内容', helpTop: 30, helpBottom: 300 };

test('只合并能确认正文有重叠的小幅向上移动，停滞、重复图案和换屏均交回识别', () => {
  const frame = (offset, period = 1000) => ({ pixels: Array.from({ length: 128 * 80 }, (_, i) => {
    const row = (Math.floor(i / 128) + offset) % period;
    return (row * 37 + i % 128 * 77) % 256;
  }) });
  assert.equal(textShift(frame(0), frame(4), scroll), 40);
  assert.equal(textShift(frame(0), frame(0), scroll), 0);
  assert.equal(textShift(frame(0, 3), frame(1, 3), scroll), 0);
  assert.equal(textShift(frame(0), { pixels: Array(128 * 80).fill(0) }, scroll), 0);
});

test('规则连续平移时按重叠画面分批读，停止滚动后保留末帧，禁止点击', async () => {
  const frame = offset => ({ width: 1280, height: 800, name: offset + '.png', masks: [],
    pixels: Array.from({ length: 128 * 80 }, (_, i) => (Math.floor(i / 128 + offset) * 37 + i % 128 * 77) % 256) });
  const frames = [frame(0), frame(5), frame(10)];
  let steps = 0;
  const page = {
    evaluate: () => ({ top: 0, bottom: 300 }),
    send: (_, event) => { assert.equal(event.type, 'mouseWheel'); steps++; }
  };
  await scrollHelp(page, scroll, frames, stage => stage === 'verify' ? frames.at(-1) : frame(Math.min(30, 10 + steps * 10)), () => steps > 3);
  assert.equal(steps, 3);
  const ask = (prompt, schema, images) => {
    assert.deepEqual(images, ['0.png', '10.png', '20.png', '30.png', '30.png']);
    assert.equal(schema.properties.price.type, 'string');
    assert.ok(!schema.properties.netWin);
    return { state: 'help', action: 'CLOSE_HELP', board: '规则'.repeat(300) };
  };
  const result = await inspect(ask, '', frames, {}, { reading: true, allowed: ['CLOSE_HELP'], modes: [] });
  assert.equal(result.board.length, 600);
});

test('规则页以单次 CDP 滚轮向下滚动，不发送点击事件', async () => {
  const events = [];
  await click({ send: (method, event) => events.push({ method, event }) }, scroll);
  assert.equal(events.length, 1);
  assert.equal(events[0].method, 'Input.dispatchMouseEvent');
  assert.equal(events[0].event.type, 'mouseWheel');
  assert.equal(events[0].event.x, scroll.x);
  assert.equal(events[0].event.y, scroll.y);
  assert.equal(events[0].event.deltaY, 135);
});

test('无头规则页滚动 DOM 内容及画布，拒绝遮罩、按钮、非规则页和已到底的容器', async () => {
  const browser = await launchBrowser(mkdtempSync(join(tmpdir(), 'help-scroll-')));
  try {
    const page = await gamePage(browser, new URL('http://localhost/')), renderer = await browser.tab();
    await page.evaluate(() => {
      document.body.innerHTML = '<style>body{margin:0;height:2000px}#rules{width:400px;height:300px;overflow-y:auto}' +
        '#rules p{height:1200px;background:linear-gradient(white,blue);margin:0}' +
        'canvas{position:absolute;left:450px;top:0;background:navy}</style>' +
        '<section id="rules"><button>按钮</button><input><p>规则正文</p></section>' +
        '<canvas width="500" height="350"></canvas>';
      window.pressed = 0;
      window.wheels = 0;
      for (const type of ['mousedown', 'mouseup', 'click']) document.addEventListener(type, () => window.pressed++);
      document.querySelector('canvas').addEventListener('wheel', event => {
        if (event.deltaY > 0) window.wheels++;
        event.preventDefault();
      }, { passive: false });
    });
    const first = await capture(page, renderer);
    const verify = (action, latest = first) => verifyPoint(page, first, latest, action);
    await assert.rejects(verify({ ...scroll, state: 'ready' }));
    await assert.rejects(verify({ ...scroll, helpTop: 155 }));
    await assert.rejects(verify({ ...scroll, helpBottom: 305 }));
    await assert.rejects(verify({ ...scroll, x: 12, y: 10, helpTop: 0 }));
    await assert.rejects(verify({ ...scroll, x: 125, y: 10 }), /可操作范围/);
    await assert.rejects(verify(scroll, { ...first, masks: [{ x: 150, y: 140, w: 20, h: 20 }] }));
    await verify(scroll);
    await click(page, scroll);
    await delay(300);
    const moved = await page.evaluate(() => document.getElementById('rules').scrollTop);
    assert.equal(moved, 135);

    await page.evaluate(() => { document.getElementById('rules').scrollTop = 1200; });
    const end = await capture(page, renderer);
    await assert.rejects(verifyPoint(page, end, end, scroll), /规则内容区域/);
    const canvas = { ...scroll, x: 555, helpTop: 80, helpBottom: 235 };
    await assert.rejects(verifyPoint(page, end, end, { ...canvas, helpBottom: 480 }));
    await assert.rejects(verifyPoint(page, { ...end, surfaces: [] }, end, canvas));
    await verifyPoint(page, end, end, canvas);
    await click(page, canvas);
    await delay(300);
    assert.deepEqual(await page.evaluate(() => [window.wheels, window.pressed, scrollY]), [1, 0, 0]);
  } finally {
    await browser.close();
  }
});
