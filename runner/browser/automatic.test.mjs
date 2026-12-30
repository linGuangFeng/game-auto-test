import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectPage, pageFailure } from '../ai/page.mjs';

test('页面异常只展示错误类型和项目位置，隐藏原始消息与外部地址', () => {
  const error = new TypeError('https://example.test/?secret=private');
  error.stack += '\n    at call (file:///project/runner/ai/live.mjs:123:9)';
  assert.equal(pageFailure(error), '页面或模型评估中断，保留已完成的证据。 TypeError live.mjs:123:9');
});

test('无编号适配的新游戏读帮助，低余额按实际费用补差，刷新重认后逐入口核账', async t => {
  let wallet = 25000, credits = 0, payments = 0, reads = 0, step = 0, redraw;
  const workDir = mkdtempSync(join(tmpdir(), 'game-auto-'));
  const server = createServer((req, res) => {
    if (req.url === '/redraw') {
      redraw = () => res.end('ready');
      return;
    }
    if (req.method === 'POST') {
      const cost = ++payments === 1 ? 2000 : 200000;
      wallet -= cost;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ balance: wallet, bet: cost, symbols: [2,3,4] }));
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<style>body{background:#145}button{width:300px;height:150px;font:24px sans-serif}</style>
      <button>Menu</button><button>${payments ? 'Buy' : 'Spin'}</button><main style="font:70px sans-serif;color:white">Spin 2.00 / Buy 200.00</main><script>
      document.body.style.visibility = "hidden";
      setTimeout(() => { document.body.style.visibility = "visible"; }, 1200);
      if (!${payments}) fetch('/redraw').then(() => { document.body.style.background='#fa8'; });
      const [help,spin]=document.querySelectorAll("button");
      const panel=document.querySelector("main");
      help.onclick=()=>{
        if(help.textContent==="Menu"){help.textContent="Help";document.body.style.background="#384";return;}
        help.textContent=help.textContent==="Help"?"Close":"Menu";
        document.body.style.background=help.textContent==="Menu"?"#145":"#975";
        panel.textContent=help.textContent==="Menu"?"Spin 2.00 / Buy 200.00":"Buy feature costs 100 times base"
      };
      spin.onclick=async()=>{const buy=spin.textContent==="Buy";
        await fetch("/bg/api/NewTitle/1/test",{method:"POST",body:JSON.stringify({command:"spin",options:buy?{purchased_feature:"bonus_buy"}:{}})});
        spin.textContent=buy?"Done":"Buy";document.body.style.background=buy?"#4a7":"#569";
        panel.textContent=(buy?"Feature":"Spin")+" 2 3 4 / Win 0"};
      </script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = new URL('http://127.0.0.1:' + server.address().port + '/');
  const game = { vendor: 'BG', id: '9999900', originId: 'NewTitle' };
  const job = { environment: 'local', game, workDir, pageTest: true, pageActions: ['SPIN', 'BUY'], playLimits: { automatic: true } };
  const src = 'if ("bonus_buy".equals(mode)) return base * 100;\nreturn spin();';
  const source = JSON.stringify({ game, sources: [{ kind: '业务', id: 'F1', path: 'NewHandler.java', text: src }] });
  const calls = [
    ['ready','MENU','Menu'], ['menu','HELP','Help'], ['help','CLOSE_HELP','Close'], ['ready','WAIT',''],
    ['ready','SPIN','Spin','2'],
    ['settled','BUY','Buy','200'], ['ready','BUY','Buy','200'], ['settled','DONE','Done']
  ];
  let links = 0;
  const result = await inspectPage(null, workDir, {
    job, source, log: () => {}, balance: async () => wallet, walletKind: 'transfer', freshLink: async () => {
      assert.ok(reads > 0);
      links++;
      return url;
    },
    topUp: async order => {
      assert.equal(payments, 1);
      assert.equal(order.amount, 177000);
      credits++;
      wallet += order.amount;
      return wallet;
    },
    ask: async (prompt, schema, images) => {
      if (schema.properties.goals) {
        if (++reads === 2) {
          assert.ok(images.length > 1);
          assert.match(prompt, /"help":\["2 3 4"\]/);
        }
        return {
          offers: [{ kind: 'BUY', id: 'bonus_buy', name: '购买', ratio: 100, field: '', outcomes: [],
            fileId: 'F1', quote: src.split('\n')[0], additional: [] }],
          goals: [{ kind: 'SPIN', variant: '', name: '普通零奖', test: 'LOSS', expect: '无中奖',
            fileId: 'F1', quote: 'return spin();' }], unresolved: []
        };
      }
      if (!schema.properties.netWin) {
        assert.match(prompt, /只核对游戏内规则页/);
        assert.ok(schema.properties.action.enum.includes('CLOSE_HELP'));
        assert.ok(!schema.properties.action.enum.includes('SPIN'));
      } else assert.match(prompt, /测试钱包余额不足不能 SKIP/);
      if (!step && images.at(-1).endsWith('open.png')) {
        redraw();
        await new Promise(resolve => setTimeout(resolve, 300));
        return { state: 'ready', action: 'MENU', label: 'Menu', confidence: 100, x: 55, y: 60, price: '' };
      }
      if (!step) assert.match(images.at(-1), /changed\.png$/);
      const [state, action, label, price = ''] = calls[step++];
      return { state, action, label, price, basePrice: '2', variant: action === 'BUY' ? 'bonus_buy' : '',
        board: '2 3 4', symbols: ['2','3','4'], amounts: '0', netWin: '0', lossBasis: '三个符号不同未成线',
        confidence: 100, x: action === 'MENU' || action.includes('HELP') ? 55 : 390, y: 60 };
    }
  });
  const stored = JSON.parse(readFileSync(join(workDir, 'page-state.json')));
  const why = result.rows.map(r => r.actual).join(' / ');
  assert.equal(reads, 2, why);
  assert.equal(credits, 1, why);
  assert.equal(links, 2, why);
  assert.equal(payments, 2, why);
  assert.equal(stored.spent, 202000, why);
  assert.equal(wallet, 0);
  assert.equal(result.uncertain, false, why);
  assert.ok(result.rows.every(r => r.status === 'PASS'), why);
  assert.ok(result.rows.some(r => r.ruleId === 'PAGE-BUY' && r.status === 'PASS'), why);
  assert.ok(result.rows.some(r => r.title === '玩法命中 · 普通零奖'), why);
  assert.ok(!result.rows.some(r => r.ruleId === 'PAGE-HALT'), why);
});

test('读规则时断线仅在未付费时重进一次，未读完不能直接付费，余额变化则暂停', async t => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<main style="font:80px sans-serif;background:#145;color:white">Game</main>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const link = new URL('http://127.0.0.1:' + server.address().port + '/');
  for (const fixture of ['interrupted', 'changed', 'paid', 'complete']) {
    const workDir = mkdtempSync(join(tmpdir(), 'game-reconnect-'));
    const game = { id: 'fixture', vendor: 'CP' };
    const job = { game, workDir, environment: 'local', pageActions: ['SPIN'], pageTest: true, playLimits: { automatic: true } };
    let links = 0;
    const path = join(workDir, 'page-state.json');
    writeFileSync(path, JSON.stringify({
      gameId: game.id, environment: job.environment, history: [], done: [], variants: [], steps: 0, shots: 0,
      rows: [], paid: Number(fixture === 'paid'), spent: 0, inHelp: fixture !== 'complete', readHelp: fixture === 'complete',
      gameplay: { entries: [], goals: [], missing: [] }
    }));
    let reads = 0;
    const result = await inspectPage(link, workDir, {
      job, source: '{}', log() {}, balance: async () => fixture === 'changed' && links ? 100 : 0,
      freshLink: async () => { links++; return link; },
      ask: async prompt => {
        if (reads++) {
          const context = JSON.parse(prompt.split('\n').at(-1));
          assert.equal(context.allowed.includes('SPIN'), fixture === 'complete');
          assert.equal(context.allowed.includes('HELP'), fixture !== 'complete');
        }
        return { state: 'disconnected', action: 'STOP', issue: 'Disconnect' };
      }
    });
    assert.equal(links, fixture === 'paid' ? 0 : 1);
    assert.equal(reads, fixture === 'paid' || fixture === 'changed' ? 1 : 2);
    assert.equal(result.uncertain, fixture === 'changed');
    assert.equal(result.rows.at(-1).status, 'BLOCKED');
    assert.ok(!result.rows.some(row => row.ruleId === 'PAGE-LOAD'));
    assert.ok(result.rows.some(row => row.ruleId === 'PAGE-HALT' && row.actual.includes(fixture === 'changed' ? '钱包变化' : '无法自动重进')));
  }
});

test('恢复后中断不能借用旧页面的加载结论，当前页有异常仍判失败', async t => {
  const workDir = mkdtempSync(join(tmpdir(), 'game-resume-'));
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<p>Loading</p>' + (req.url === '/error' ? '<script>console.error("test")</script>' : ''));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const game = { id: 'fixture', vendor: 'CP' };
  const job = { game, workDir, environment: 'local', pageActions: [], pageTest: true, playLimits: { automatic: true } };
  for (const path of ['/', '/error']) {
    const rows = [{ ruleId: 'PAGE-LOAD', status: 'PASS' }];
    writeFileSync(join(workDir, 'page-state.json'), JSON.stringify({
      rows, gameId: game.id, environment: job.environment, history: [], done: [], variants: [], steps: 0, shots: 0, paid: 0, spent: 0
    }));
    const link = new URL('http://127.0.0.1:' + server.address().port + path);
    const result = await inspectPage(link, workDir, {
      job, source: '{}', log() {}, balance: async () => 0, ask: async () => { throw new Error('interrupted'); }
    });
    assert.equal(result.rows.at(-1).ruleId, 'PAGE-RESOURCE');
    assert.equal(result.rows.at(-1).status, path === '/' ? 'BLOCKED' : 'FAIL');
  }
});
