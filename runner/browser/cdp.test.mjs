import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gamePage, launchBrowser } from './cdp.mjs';

test('本次 H5 测试页能读取独立接口源，其他上下文保持默认策略', async t => {
  async function server(body) {
    const server = createServer((req, res) => res.end(body));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return new URL('http://127.0.0.1:' + server.address().port);
  }
  const page = await server('<p>test</p>'), api = await server('fixture');
  const browser = await launchBrowser(mkdtempSync(join(tmpdir(), 'h5-test-')));
  t.after(() => browser.close());
  async function load(tab) {
    await tab.send('Page.navigate', { url: page.href });
    await tab.evaluate(() => document.readyState === 'complete' || new Promise(resolve => addEventListener('load', () => resolve(true))));
    return tab.evaluate(url => fetch(url).then(response => response.text()).catch(() => 'blocked'), api.href);
  }
  assert.equal(await load(await gamePage(browser, page)), 'fixture');
  assert.equal(await load(await browser.tab()), 'blocked');
});
