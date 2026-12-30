import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspectPage, receipt } from '../ai/page.mjs';
import { verifiedOffers } from '../ai/gameplay.mjs';
import { modes, validateMode, wireMode, boardEvidence, historyEvidence } from './modes.mjs';
import { amount } from './vision.mjs';
import { facts } from './network.mjs';
import { launchBrowser } from './cdp.mjs';
import { capture, ChangedFrame, expandWinLines, selectHistoryRound, verifyPoint } from './screen.mjs';

test('原局明细核对总派奖，不把净到账当成总派奖，也不放宽下注实时结算', () => {
  const receipt = { bet: 1600, award: 16000, tax: 1000, currency: 'BRL' };
  const view = { currency: 'BRL', historyBet: '1.60', historyPayout: '16', netWin: '',
    symbols: ['30', '4', '10'], board: '元宝', amounts: '16.00',
    awards: [{ pattern: '元宝三连', positions: '7 号线', formula: '44×10×0.01' }] };
  assert.ok(historyEvidence(view, receipt));
  assert.ok(!boardEvidence(view));
  for (const change of [{ historyBet: '1.00' }, { historyPayout: '15', netWin: '16' },
      { currency: 'USD' }, { symbols: [] }, { awards: [] }]) {
    assert.ok(!historyEvidence({ ...view, ...change }, receipt));
  }
});

test('本机 CQ9 历史按原局搜索、退出输入框并展开中奖线，游戏画布只遮盖左下角编号', async () => {
  const browser = await launchBrowser(mkdtempSync(join(tmpdir(), 'cq9-history-')));
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<canvas></canvas><div><span class="idSearch-title"></span><label><input class="input"></label></div>
      <button class="ga_quicksearch_order focus" onclick="document.querySelector('.roundid').textContent=document.querySelector('input').value">Search</button>
      <div class="layout"><div class="data-list"><div class="roundid">1-1</div><div class="main-title">Game</div>
      <div class="date">Today</div><div class="wins">1</div><div class="arrow" style="width:40px;height:40px">&gt;</div></div></div>
      <div class="winLine-data-switch"><div class="add" onclick="this.classList.toggle('cross')">+</div></div>`);
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const page = await browser.tab(), renderer = await browser.tab();
    await page.send('Page.navigate', { url: origin + '/cq9/23/index.html' });
    await page.evaluate(() => new Promise(resolve => {
      if (document.readyState === 'complete') resolve();
      else window.addEventListener('load', () => resolve(), { once: true });
    }));
    const game = await capture(page, renderer);
    assert.ok(game.masks.some(r => r.y === 720 && r.x === 0 && r.w < 430 && r.y + r.h === 760));
    await assert.rejects(selectHistoryRound(page, origin, '1-2', () => false));
    assert.equal(await expandWinLines(page), false);
    await page.evaluate(() => history.replaceState(null, '', '/cq9/history/platform/index.html'));
    const expected = await selectHistoryRound(page, origin, '1-2', () => false);
    const list = await capture(page, renderer);
    assert.equal(list.historyRows[0].id, expected);
    assert.equal(await page.evaluate(() => document.activeElement.matches('input')), false);
    await page.evaluate(() => history.replaceState(null, '', '/cq9/history/playerodh5/index.html'));
    assert.equal(await expandWinLines(page), true);
    assert.equal(await expandWinLines(page), false);
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
});

test('CQ9 无文字历史箭头必须在前后两帧命中同一行和原局', async () => {
  const page = { evaluate: async () => ({ historyArrow: true }) };
  const row = { x: 700, y: 220, w: 60, h: 50, id: 'matched' };
  const frame = { width: 1280, height: 800, historyRows: [row], masks: [], surfaces: [], pixels: Array(128 * 80).fill(0) };
  const click = { action: 'DETAIL', state: 'list', historyRow: 1, x: 730, y: 245, label: '右箭头' };
  await verifyPoint(page, frame, frame, click, 'matched');
  assert.equal(await verifyPoint(page, frame, frame, { ...click, historyRow: 101 }, 'matched', 100), 'matched');
  await assert.rejects(verifyPoint(page, frame, frame, click, 'different'));
  await assert.rejects(verifyPoint(page, frame, { ...frame, historyRows: [{ ...row, id: 'changed' }] }, click));
  await assert.rejects(verifyPoint(page, frame, frame, { ...click, historyRow: 2 }));
  await assert.rejects(verifyPoint(page, frame, { ...frame, masks: [row] }, click), e => !(e instanceof ChangedFrame));
  await assert.rejects(verifyPoint(page, frame, { ...frame, pixels: frame.pixels.map(() => 100) }, click), ChangedFrame);
  await assert.rejects(verifyPoint(page, frame, frame, { ...click, action: 'SPIN' }));
});

test('已知多模式入口、实际请求及重复消费保护', () => {
  // 来源分别为扣款方法及引用的规则类、实际初始化报价、选择数组与档位映射。
  const game = { handler: 'Handler.java' };
  const handler = text => ({ id: 'F1', kind: '业务', path: game.handler, text });
  const rules = text => ({ id: 'F2', kind: '业务', path: 'SampleRules.java', text });
  const charge = body => 'public Long getBetScore(Long gameId, GameSpinDto dto, CfgGame cfg) {\n' + body + '\n}';
  const buy = [
    handler(charge('int buyMode = dto.getOtherParams() == null ? 0 : dto.getOtherParams().getInt("bm", 0);\n' +
      'return base.multiply(BigDecimal.valueOf(SampleRules.buyMultiplier(buyMode))).movePointRight(3).longValueExact();') +
      '\nif (dto.getOtherParams().getInt("bm", 0) > 0) dto.setFb(GameFbEnum.MUST_REWARD.getCode());'),
    rules('public static int buyMultiplier(int mode){return switch(mode){case 0->1;case 1->50;case 2->65;case 3->80;case 4->70;default->throw new IllegalArgumentException();};}')
  ];
  const tiers = [
    handler(charge('int entry = dto.getOtherParams().getInt("bet_type", 1);\n' +
      'return base.multiply(SampleRules.costMultiplier(entry)).movePointRight(3).longValueExact();') +
      '\nboolean purchase = entry >= 3 && entry <= 7;'),
    rules('public static BigDecimal costMultiplier(int type){return switch(type){case 1->BigDecimal.ONE;' +
      'case 3->BigDecimal.valueOf(70);case 4->BigDecimal.valueOf(200);case 5->BigDecimal.valueOf(600);' +
      'case 6->BigDecimal.valueOf(3600);case 7->BigDecimal.valueOf(175);case 8->new BigDecimal("2.5");default->throw new IllegalArgumentException();};}')
  ];
  const extra = verifiedOffers([{ kind: 'EXTRA', id: 'bet_type=8', ratio: 2.5, name: '加押', outcomes: [],
    fileId: 'F1', quote: 'getInt("bet_type", 1)', additional: [{ fileId: 'F2', quote: 'case 8->new BigDecimal("2.5");' }]
  }], tiers, ['BUY', 'EXTRA'], modes(game, tiers));
  assert.deepEqual(extra.missing, []);
  const reel = handler('var choices = request.getJSONArray("ReelSelected");\n' +
    'if (values.equals(List.of(1, 0, 0, 0, 0))) option = 1;\n' +
    'else if (values.equals(List.of(0, 1, 0, 0, 0))) option = 2;\n' +
    'dto.setPft(option == 0 ? null : option == 1 ? 1 : 0);\n' +
    'return Math.multiplyExact(base, Integer.valueOf(1).equals(dto.getPft()) ? 200L : 120L);');
  const selected = verifiedOffers([['10000', 200], ['01000', 120]].map(([mask, ratio]) => ({
    kind: 'BUY', id: 'ReelSelected=' + mask, ratio, name: mask, outcomes: [], fileId: 'F1', quote: reel.text
  })), [reel], ['BUY']);
  assert.deepEqual(selected.missing, []);
  const initialized = fees => modes(game, [{ kind: '初始化模板', text: JSON.stringify({ options: {
    feature_options: { feature_multipliers: fees, disabled_features: [] }
  } }) }]);
  const fixed = handler(charge('if (!buy(dto)) return super.getBetScore(gameId, dto, cfg);\n' +
    'return CoreUtils.mulRatio(dto.getCs() * dto.getMl() * cfg.getWinRewardLineNum()) * 75;') +
    '\nprivate boolean buy(GameSpinDto dto) {\nreturn Integer.valueOf(3).equals(dto.getOtherParams().getInt("bet_type"));\n}');
  for (const [entries, rates] of [
    [modes(game, buy), [50, 65, 80, 70]],
    [extra.entries, [70, 200, 600, 3600, 175, 2.5]],
    [modes(game, [fixed]), [75]],
    [initialized({ freespin_buy: 4800, bonus_buy: 4000, freespin_chance: 132, bonus_chance: 132, freespin_and_bonus_chance: 160 }),
      [48, 40, 1.32, 1.32, 1.6]],
    [initialized({ base_bet: 20, bonus_buy: 2000, bonus_chance: 30 }), [100, 1.5]],
    [selected.entries, [200, 120]]
  ]) {
    assert.equal(entries.length, rates.length);
    assert.deepEqual(entries.map(entry => entry.ratio), rates);
    const paid = [];
    for (const entry of entries) {
      const view = { action: entry.kind, variant: entry.id, basePrice: '1' };
      const cost = Math.round(1000 * entry.ratio);
      assert.equal(validateMode(entries, view, paid, cost), entry);
      assert.throws(() => validateMode(entries, view, paid, cost + 1));
      const [key, value] = entry.id.split('=');
      const body = key === 'ReelSelected' ? { ReelSelected: [...value].map(Number) } :
        value ? { [key]: value } : { options: { purchased_feature: entry.id } };
      const observed = [{ request: facts(JSON.stringify(body)) }];
      assert.ok(wireMode(entry, observed));
      assert.ok(entries.every(other => other.id === entry.id || !wireMode(other, observed)));
      paid.push(view.action + '/' + entry.id);
      assert.throws(() => validateMode(entries, view, paid, cost));
      assert.equal(validateMode(entries, view, paid, cost, {}, true), entry);
      assert.throws(() => validateMode(entries, view, paid, cost + 1, {}, true));
    }
  }
  assert.equal(boardEvidence({board:'可见', amounts:'1.00'}), false);
  assert.equal(boardEvidence({board:'可见', amounts:'1.00', symbols:['x','y','z'], netWin:'0'}), false);
});

const app = '<!DOCTYPE html><meta charset=utf-8><style>body{margin:0;background:#111;color:#fff;font:26px sans-serif}' +
  'button{width:260px;height:100px;position:absolute;top:400px;left:10px;font-size:22px}</style>' +
  '<canvas width=700 height=360></canvas><span id=player-name>private-test-account</span><button hidden></button>' +
  '<script>const c=document.querySelector("canvas"),b=document.querySelector("button"),g=c.getContext("2d");' +
  'const labels=["","Double","Spin extra","Options","Buy","Choose","History","Open 1","Next","Back","Open 2","End"];' +
  'let index=0;function draw(){g.fillStyle=index%2?"#1c6389":"#368140";g.fillRect(0,0,700,360);' +
  'g.fillStyle="#fff";g.font="28px sans-serif";g.fillText(index===0?"Spin 1.00":"Board "+index,70,110);' +
  'b.hidden=!index;b.innerText=labels[index];}draw();c.onclick=b.onclick=async()=>{' +
  'if([0,2,4].includes(index))await fetch("/bg/api/AlohaKingElvis/1/private-test-account",{method:"POST",body:JSON.stringify({index,command:"spin",options:{purchased_feature:({2:"freespin_chance",4:"bonus_buy"})[index]}})});' +
  'if(index>=6)await fetch("/history?token=never-persist-this&round=517-"+(index<10?103:102));index++;draw();};</script>';

test('CQ9 只认可点击后有业务内容的成功应答，排除握手和其他协议', () => {
  const kind = 'CQ9 通信';
  const packet = {res:2,err:200,vals:[1,'private-payload']};
  const observe = (reply, req = 2) => ({
    kind, request: facts(JSON.stringify({req})), status: 200, finished: 1, hasBody: true,
    response: facts(JSON.stringify([{evt:1,vals:[1,0]},reply]),kind)
  });
  assert.ok(receipt([observe(packet)]));
  assert.ok(!JSON.stringify(observe(packet)).includes('private-payload'));
  assert.ok(facts(JSON.stringify(packet)).error);
  assert.ok(!receipt([{...observe(packet),response:facts(JSON.stringify(packet),kind)}]));
  for (const change of [{err:400}, {err:0}, {res:1}, {vals:[]}, {vals:[0,false]}, {vals:[1,{}]}, {success:false}, {error:'failed'}]) {
    assert.ok(!receipt([observe({...packet,...change})]));
  }
  assert.ok(!receipt([observe(packet,1)]));
  assert.ok(!receipt([observe(packet), observe({...packet,err:400})]));
  assert.ok(!receipt([{...observe(packet),hasBody:false}]));
  assert.ok(!receipt([{...observe(packet),status:500}]));
});

test('货币换算与通信内容脱敏', () => {
  assert.equal(amount('1.02'), 1020);
  assert.equal(amount('1,000.00'), null);
  assert.equal(amount('1.0029'), null);
  const data = facts(JSON.stringify({ symbols: [2, 3, 5], token: 'never-persist-this', orderId: 'private-id', win: 5 }));
  assert.ok(!JSON.stringify(data).includes('private-id'));
  assert.ok(!JSON.stringify(data).includes('never-persist'));
  assert.deepEqual(data.boards[0].symbols, [2, 3, 5]);
});

const fixtureSource = JSON.stringify({ sources: [{ id: 'F1', kind: '业务', path: 'Handler.java', text: 'return spin();' }] });
const fixturePlan = { offers: [], goals: [{ kind: 'SPIN', variant: '', test: 'ROUND', name: '普通局',
  expect: '取得正常回执', fileId: 'F1', quote: 'return spin();' }], unresolved: [] };

test('维护暂停等原局免费选择和结算完成，不再开启下一局', async t => {
  const workDir = mkdtempSync(join(tmpdir(), 'page-maintenance-'));
  t.after(() => rmSync(workDir, { recursive: true, maxRetries: 4 }));
  const stopFile = join(workDir, 'stop');
  let payments = 0, step = 0;
  const server = createServer((req, res) => {
    if (req.method === 'POST') {
      payments++;
      writeFileSync(stopFile, 'maintenance');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ balance: 9000, bet: 1000, symbols: [2, 3, 5] }));
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(app);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = new URL('http://127.0.0.1:' + server.address().port + '/');
  const job = { environment: 'local', workDir, stopFile, pageTest: true, playLimits: { automatic: true },
    game: { id: '7200006', vendor: 'BG', originId: 'AlohaKingElvis' } };
  const result = await inspectPage(url, workDir, { job, source: fixtureSource, log() {},
    balance: async () => 10000 - payments * 1000,
    ask: async (_, schema, images, stop) => {
      if (schema.properties.goals) return fixturePlan;
      assert.equal(stop(), false);
      const point = { x: 110, y: 100, confidence: 100 };
      if (++step === 1) return { ...point, state: 'ready', action: 'SPIN', label: 'Spin 1.00', price: '1' };
      if (step === 2) return { ...point, state: 'free', action: 'CHOICE', y: 445, label: 'Double', free: true, freeStep: '选择' };
      return { ...point, state: 'settled', action: 'SPIN', label: 'Spin extra', price: '1', board: '2/3/5', netWin: '0' };
    } });
  const state = JSON.parse(readFileSync(join(workDir, 'page-state.json')));
  assert.equal(result.uncertain, false, JSON.stringify(result.rows));
  assert.equal(payments, 1);
  assert.equal(step, 3);
  assert.equal(state.spent, 1000);
  assert.equal(state.active, null);
  assert.equal(state.pending, null);
  assert.ok(!state.finished);
  assert.ok(state.rows.some(row => row.ruleId === 'PAGE-CHOICE' && row.status === 'PASS'));
});

test('本地 CQ9 领奖画面停留，核清钱包后只重进一次查历史，差额不符不重进', { timeout: 90000 }, async () => {
  let wallet, clicks = 0, reentries = 0;
  const server = createServer((req, res) => {
    if (req.url === '/cq9/') {
      clicks++;
      wallet += 81600;
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify([{evt:1,vals:[1,wallet]},{res:2,err:200,vals:[1,'fixture']}]));
      return;
    }
    const entry = req.url === '/?history';
    res.writeHead(200, {'Content-Type':'text/html'});
    res.end('<style>body{background:#111;color:white}button{width:250px;height:100px}</style>' +
      '<button>' + (entry ? 'History' : 'Spin') + '</button><script>const b=document.querySelector("button");' +
      'b.onclick=async()=>{if(b.innerText==="Spin"){await fetch("/cq9/",{method:"POST",body:JSON.stringify({req:2})});' +
      'document.body.style.background="#888";b.innerText="WIN 83.20"}' +
      'else if(b.innerText==="History"){b.innerText="Open";document.body.style.background="#444"}' +
      'else{document.body.style.background="#888";document.body.style.height="1500px";b.innerText="Detail"}}</script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = new URL('http://127.0.0.1:' + server.address().port + '/');
  try {
    for (const exact of [true, false]) {
      wallet = 100000;
      const cwd = mkdtempSync(join(tmpdir(), 'cq9-reentry-'));
      const job = {environment:'local',workDir:cwd,pageTest:true,game:{id:'7300041',vendor:'CQ9',originId:'23'},
        playLimits:{maxRounds:3,maxSpend:100000,maxHistory:2}};
      let count = 0, interrupted;
      const result = await inspectPage(address, cwd, {job, source:fixtureSource, log:()=>{}, balance:async()=>wallet,
        freshLink:async()=>{reentries++;return new URL('?history',address);},
        ask:async (prompt,schema,images)=>{
          if (schema.properties.goals) return fixturePlan;
          if (count === 1) {
            if (!interrupted) {
              interrupted = [...images];
              throw Object.assign(new Error('网络中断'), { network: true });
            }
            assert.deepEqual(images, interrupted);
            assert.equal(clicks, exact ? 1 : 2);
          }
          const point = {x:108,y:55,confidence:100};
          if (++count === 1) return {...point,state:'ready',action:'SPIN',label:'Spin',price:'1.60'};
          if (count <= 6) return {state:'free',action:'WAIT',free:true,freeStep:'免费第 2 步',payoutScreen:count >= 5,
            board:'2/3/5',visibleCredit:'98.40',visibleWin:exact?'83.20':'82.20'};
          const brief = JSON.parse(prompt.split('\n').at(-1));
          assert.equal(brief.availableRounds,0);
          assert.ok(!brief.allowed.includes('SPIN'));
          if (count === 7) return {...point,state:'ready',action:'HISTORY',label:'History',visibleCredit:'181.60'};
          if (count === 8) return {...point,state:'list',action:'DETAIL',label:'Open',historyRow:1};
          assert.ok(images.some(name=>name.endsWith('detail-scroll.png')));
          return {state:'detail',action:'DONE',historyComplete:true,historyRow:1,historyStep:1,lastDetail:true};
        }});
      const details = JSON.stringify(result.rows.map(r=>[r.ruleId,r.status,r.actual]));
      assert.ok(interrupted?.length, details);
      assert.equal(result.uncertain,!exact,details);
      assert.equal(result.paid,1,details);
      assert.equal(reentries,1,details);
      assert.equal(result.rows.some(r=>r.ruleId==='PAGE-RECOVERY' && r.status==='PASS'),exact,details);
      if (exact) assert.equal(count,9,details);
      assert.equal(clicks,exact?1:2,details);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('独立无头合成游戏逐步截图，拒绝重放未决付款', { timeout: 90000 }, async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'browser-contract-'));
  let wallet = 100000, clicks = 0;
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(app);
    }
    if (req.method === 'POST' && req.url.startsWith('/bg/api/')) {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        clicks++;
        const cost = { 0: 1000, 2: 1320, 4: 40000 }[JSON.parse(body).index];
        wallet -= cost;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ token: 'never-persist-this', balance: wallet, bet: cost, symbols: [2, 3, 5],
          round_id: '517-' + (100 + clicks) }));
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = new URL('http://127.0.0.1:' + server.address().port + '/');
  try {
    const script = [
      ['ready', 'SPIN', 'Spin 1.00', '1'], ['settled', 'EXTRA_ON', 'Double'], ['ready', 'EXTRA', 'Spin extra', '1.32'],
      ['settled', 'OPEN_BUY', 'Options'], ['offer', 'BUY', 'Buy', '40'], ['free', 'CHOICE', 'Choose'],
      ['settled', 'HISTORY', 'History'], ['list', 'DETAIL', 'Open 1', '', 1], ['detail', 'NEXT', 'Next', '', 1, 1],
      ['detail', 'BACK', 'Back', '', 1, 2], ['list', 'DETAIL', 'Open 2', '', 2], ['detail', 'DONE', 'End', '', 2, 1]
    ];
    const job = { environment: 'local', workDir: cwd, pageTest: true, game: { id: '7200006', vendor: 'BG', originId: 'AlohaKingElvis' },
      playLimits: { maxRounds: 3, maxSpend: 50000, maxHistory: 2 } };
    const metrics = [];
    let i = 0;
    const options = { job, source: fixtureSource, log: () => {}, balance: async () => wallet,
      modeSources: [{ kind: '初始化模板', text: JSON.stringify({ options: { feature_options: { disabled_features: [],
        feature_multipliers: { bonus_buy: 4000, freespin_buy: 4800, freespin_chance: 132,
          bonus_chance: 132, freespin_and_bonus_chance: 160 } } } }) }],
      sampler: { sample: (stage, current) => metrics.push(current), signal: () => {} },
      ask: async (prompt, schema, images) => {
        assert.ok(images.length && images.every(p => existsSync(p)));
        if (schema.properties.goals) return fixturePlan;
        const [state, action, label, price = '', historyRow = 0, historyStep = 0] = script[i++];
        return { state, action, label, price, historyRow, historyStep, netWin: '0', board: '2/3/5', amounts: '0.00',
          symbols: ['2','3','5'], lossBasis: '三个符号不同且未构成有效连线', basePrice: '1',
          variant: ({ EXTRA: 'freespin_chance', BUY: 'bonus_buy' })[action] || '',
          issue: '', duplicateLabel: i === 1 ? '右侧线数标识局部遮挡，左侧完整' : '',
          free: state === 'free', freeStep: state === 'free' ? '免费第 1 步' : '', x: 110, y: i === 1 ? 100 : 445, confidence: 100,
          lastDetail: historyStep === 2 || historyRow === 2, historyComplete: i === script.length };
      } };
    const result = await inspectPage(address, cwd, options);
    const details = JSON.stringify(result.rows.map(row => [row.ruleId, row.status, row.actual]));
    assert.equal(clicks, 3, details);
    assert.equal(result.paid, 3, details);
    assert.equal(result.uncertain, false, details);
    assert.ok(result.rows.some(row => row.ruleId === 'PAGE-LAYOUT' && row.status === 'BLOCKED'));
    assert.equal(result.rows.filter(row => row.ruleId === 'PAGE-DETAIL' && row.status === 'PASS').length, 3, details);
    assert.ok(result.rows.some(row => row.ruleId === 'PAGE-BUY-FREE' && row.status === 'PASS'));
    assert.ok(!result.rows.some(row => row.ruleId === 'PAGE-FREE' && row.status === 'PASS'));
    assert.equal(result.rows.filter(row => ['PAGE-BUY', 'PAGE-EXTRA'].includes(row.ruleId) && row.status === 'UNTESTED').length, 3);
    assert.ok(metrics[0].browserHeapBytes > 0 && metrics[0].browserNodes > 0);
    assert.ok(result.rows.every(row => row.screenshots.every(file => existsSync(join(cwd, 'screenshots', file)))));
    const state = JSON.parse(readFileSync(join(cwd, 'page-state.json')));
    assert.equal(state.spent, 42320);
    assert.equal(state.historyOrders.length, 3);
    assert.ok(!JSON.stringify(state).includes('517-103'));
    const bundle = readFileSync(join(cwd, result.rows.at(-1).evidence.find(item => item.startsWith('page-network'))), 'utf8');
    assert.ok(!bundle.includes('never-persist-this') && !bundle.includes('private-test-account'));
    await inspectPage(address, cwd, options);
    assert.equal(clicks, 3);
    const unknown = mkdtempSync(join(tmpdir(), 'browser-unknown-'));
    let calls = 0;
    const interrupt = { ...options, job: { ...job, workDir: unknown }, ask: async (_, schema) => {
      if (schema.properties.goals) return fixturePlan;
      if (calls++) throw Error('interrupted');
      return { state: 'ready', action: 'SPIN', price: '1', label: 'Spin 1.00', confidence: 100, x: 110, y: 100 };
    } };
    const stopped = await inspectPage(address, unknown, interrupt);
    assert.equal(stopped.uncertain, true);
    assert.equal(clicks, 4);
    assert.ok((await inspectPage(address, unknown, interrupt)).uncertain);
    assert.equal(clicks, 4);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
