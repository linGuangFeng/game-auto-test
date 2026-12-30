import { test } from 'node:test';
import assert from 'node:assert/strict';
import { live } from './live.mjs';
import { observations, pageGaps, report } from './report.mjs';
import { loadRules } from '../catalog/rules.mjs';
import { fileURLToPath } from 'node:url';

const rules = await loadRules(fileURLToPath(new URL('../../rules/', import.meta.url)),
  fileURLToPath(new URL('../../cases/', import.meta.url)));
const job = { environment: 'innertest', pageTest: true };
const ctx = { unique: true, files: [{ id: 'F1', kind: '业务', path: 'Test.java', shown: 'runGame()', writable: true }] };
const cite = [{ fileId: 'F1', quote: 'runGame()' }];
const passed = ids => observations(ids.map(ruleId => ({ruleId, status:'PASS',actual:'已实测',evidence:['记录']})));
const output = (ruleId, probes, status = 'PASS') => ({results:[{
  ruleId, status, actual:'实测', citations:cite, live:probes.map(p => p.ref), missing:[]
}]});
const run = (id, rows, data = output(id, rows)) => report(job, ctx, rules.filter(r=>r.id===id), rows, data);

test('原始规则归入机制，页面实测缺口不随候选项消失', () => {
  assert.equal(rules.length, 70);
  assert.ok(rules.every(r => r.group));
  assert.equal(new Set(rules.map(r => r.group)).size, 14);
  const rows = passed(['PAGE-LOAD','PAGE-SPIN','PAGE-SPIN']);
  assert.equal(rows[2].ref, 'PAGE-SPIN#2');
  assert.ok(pageGaps(job, rows).some(p => p.ruleId === 'PAGE-DETAIL' && p.status === 'UNTESTED'));
  assert.ok(pageGaps(job, rows).every(p => p.ruleId !== 'PAGE-SPIN'));
  assert.deepEqual(pageGaps({...job,pageTest:false}, []), []);
});

test('同一局基本操作不能替代历史、页面、审计和完整验收', () => {
  const rows = passed(['LIVE-SESSION','LIVE-URL','LIVE-REENTRY','LIVE-INIT','LIVE-REINIT','PAGE-SPIN','PAGE-LOAD']);
  for (const id of ['CQ-18','CP-21','BG-22','CQ-15','CP-19','BG-23','CP-24','BG-20']) {
    assert.equal(run(id, rows).results.at(-1).status, 'BLOCKED', id);
  }
  assert.equal(run('CP-01', rows).results.at(-1).status, 'PASS');
  const result = output('CP-01',rows);
  result.results[0].missing=['配置覆盖来源待核实'];
  assert.equal(run('CP-01',rows,result).results.at(-1).status,'BLOCKED');
  result.results[0].missing=[];
  result.results[0].live.push('PAGE-DETAIL#89');
  assert.equal(run('CP-01',rows,result).results.at(-1).status,'BLOCKED');
});

test('资源归因待核和源站故障不发起平台单款修复', () => {
  const data = output('CP-23', [], 'FAIL');
  for (const title of ['缺字形','【归因待核】403','【源站 Bug】缺字形','【第三方】请求失败']) {
    data.bugs = [{ruleId:'CP-23',scope:'game',confirmed:true,title,detail:'证据'}];
    const [bug] = run('CP-23', [], data).bugs;
    assert.equal(bug.scope,'unknown');
    assert.equal(bug.confirmed,false);
  }
});

test('只用隔离应答核实 CP v2/v3 路径、API 类型、余额和凭据隔离', async t => {
  const env = { GAME_TEST_PLAYER:'fixture_user',GAME_TEST_OPERATOR_TOKEN:'fixture_operator',GAME_TEST_CURRENCY:'TEST' };
  const previous = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  t.after(() => {
    for (const [k,v] of Object.entries(previous)) {
      if (v===undefined) delete process.env[k];
      else process.env[k]=v;
    }
  });
  let url;
  const calls = [];
  t.mock.method(globalThis,'fetch', async (raw,options) => {
    const path = new URL(raw).pathname;
    calls.push(path);
    assert.equal(options.method,'POST');
    const data = {
      '/api/web/user_session':{user_id:'fixture_user',player_id:1,token:'fixture_token',is_new:false},
      '/api/web/balance':{balance:50000},'/api/web/query_rtp':{user_id:'fixture_user',rtp:'0'},'/api/web/query_welfare_pool':{val:0},
      '/api/web/game_url':{url},'/cp/api/v1/auth/verify':{token:'fixture_auth'},'/cp/config/initialData':{ok:true}
    }[path];
    return Response.json({data,status:0});
  });
  for (const [originId,apiType,urlVer,uriPre,path] of [
    ['2330','V2_SSR','v2','/v2','/v2/2330/index.html'], ['100001','V2_AUTH','v3','','/index.html']
  ]) {
    const game={vendor:'CP',id:'123',originId,apiType,urlVer,uriPre,aiPre:'luck_single_'};
    const execute = () => live({game,environment:'local',pageTest:false},{mapped:true},()=>{});
    const query='?gid='+originId+'&ai=luck_single_1&t=fixture_token&token=fixture_token&language=en&l=en';
    url='http://localhost'+path+query;
    const {results,uncertain}=await execute();
    assert.equal(uncertain,false);
    assert.ok(results.every(r=>r.status==='PASS'));
    assert.equal(results.at(-1).ruleId,'LIVE-BALANCE');
    assert.doesNotMatch(JSON.stringify(results),/fixture_|localhost/);
    url='http://localhost/bad/index.html'+query;
    const mismatch=await execute();
    assert.equal(mismatch.results.find(r=>r.ruleId==='LIVE-URL').status,'FAIL');
  }
  assert.equal(calls.filter(path=>path==='/cp/config/initialData').length,2);
  assert.equal(calls.filter(path=>path==='/cp/api/v1/auth/verify').length,2);
});

test('本地 CQ9 单一钱包只向已配置的查询回调发送玩家编号', async t => {
  const env = { GAME_TEST_PLAYER:'fixture_user',GAME_TEST_OPERATOR_TOKEN:'fixture_operator',GAME_TEST_CURRENCY:'BRL',
    GAME_TEST_LOCAL_CQ9_PAGE_ORIGIN:'http://127.0.0.1:18943',
    GAME_TEST_LOCAL_EXTERNAL_PORT:'19090',GAME_TEST_LOCAL_CQ9_BALANCE_URL:'http://localhost:8090/test/getBalance/1/0?failProb=0' };
  const previous = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  t.after(() => {
    for (const [k,v] of Object.entries(previous)) {
      if (v===undefined) delete process.env[k];
      else process.env[k]=v;
    }
  });
  const calls = [];
  const launch = 'https://cp1.pgf-nm2nd.com/cq9/23/index.html?gameid=23&api=http://localhost&token=fixture_token&country=BR&language=en';
  let entry = launch;
  let personalRtp = {user_id:'fixture_user',rtp:null};
  t.mock.method(globalThis,'fetch', async (raw,options) => {
    const url = new URL(raw);
    calls.push(url.pathname);
    if (url.pathname.startsWith('/test/')) {
      assert.equal(url.href,env.GAME_TEST_LOCAL_CQ9_BALANCE_URL);
      assert.deepEqual(JSON.parse(options.body),{UseID:'fixture_user'});
      return Response.json({data:{balance_amount:100000}});
    }
    if (url.pathname.startsWith('/api/web/')) assert.equal(url.port,'19090');
    const data = {
      '/api/web/user_session':{user_id:'fixture_user',player_id:1,token:'fixture_token',is_new:false},
      '/api/web/query_rtp':personalRtp,'/api/web/query_welfare_pool':{val:0},
      '/api/web/game_url':{url:entry},
      '/cq9/clientinfo/ws':{ws:'.'},'/cq9/clientinfo':{},'/cq9/clientinfo/toggle':{help:[]}
    }[url.pathname];
    return Response.json({status:0,data});
  });
  const execute = () => live({game:{vendor:'CQ9',id:'7300041',originId:'23'},environment:'local'}, {mapped:true}, ()=>{});
  const result = await execute();
  assert.equal(result.results.find(row=>row.ruleId==='LIVE-ORIGINAL').status,'UNTESTED');
  assert.ok(result.results.filter(row=>row.ruleId!=='LIVE-ORIGINAL').every(row=>row.status==='PASS'));
  assert.equal(calls.filter(p=>p==='/cq9/clientinfo/ws').length,2);
  assert.equal(calls.filter(p=>p.startsWith('/test/')).length,2);
  assert.ok(!calls.includes('/api/web/balance'));
  assert.match(result.results.find(row=>row.ruleId==='LIVE-QUERY_RTP').actual,/未单独设置/);
  for (personalRtp of [{user_id:'fixture_user'}, {user_id:'other',rtp:null}, {user_id:'other',rtp:'0'}, {rtp:''}]) {
    assert.equal((await execute()).results.find(row=>row.ruleId==='LIVE-QUERY_RTP').status,'BLOCKED');
  }
  personalRtp = {user_id:'fixture_user',rtp:''};
  assert.equal((await execute()).results.find(row=>row.ruleId==='LIVE-QUERY_RTP').status,'PASS');
  for (entry of [launch.replace('localhost','example.invalid'),launch.replace('/23/','/24/')]) {
    calls.length=0;
    assert.equal((await execute()).results.at(-1).status,'BLOCKED');
    assert.ok(!calls.includes('/cq9/clientinfo/ws'));
  }
  for (const url of ['http://localhost:8090/test/incrBalance/1/0', 'https://example.invalid/test/getBalance/1/0']) {
    process.env.GAME_TEST_LOCAL_CQ9_BALANCE_URL=url;
    calls.length=0;
    assert.equal((await execute()).results.at(-1).status,'BLOCKED');
    assert.deepEqual(calls,['/api/web/user_session']);
  }
});
