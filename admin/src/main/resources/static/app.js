'use strict';

const $ = selector => document.querySelector(selector);
const $$ = selector => Array.from(document.querySelectorAll(selector));
const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
const paths = {
  CQ9: 'M3 9 7 4h10l4 5-9 11zM3 9h18M9 9l3-5 3 5-3 11z',
  CP: 'M4 8l8-5 8 5v8l-8 5-8-5zM4 8l8 5 8-5M12 13v8M8 5.5l8 5',
  BG: 'M4 18 2 7l6 4 4-7 4 7 6-4-2 11zM5 21h14',
  home: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  records: 'M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5m4-1v5l3 2',
  inspection: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M2 12h5l3-5 4 10 3-5h5',
  games: 'M8 6h8c3 0 4 2 5 7l1 4a3 3 0 0 1-5 2l-3-3h-4l-3 3a3 3 0 0 1-5-2l1-4c1-5 2-7 5-7zM6 11h4m-2-2v4m7-1h.1m2-2h.1',
  tasks: 'M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zm-1 9h8m-8 4h5',
  bug: 'M8 6 6 3m10 3 2-3M5 10H2m20 0h-3M5 15H2m20 0h-3M7 19l-3 2m13-2 3 2M5 12c0-10 14-10 14 0v2a7 7 0 1 1-14 0zm0-1h14m-7 4v6',
  settings: 'm10 3-1 2-3 1-2 4 1 2-1 2 2 4 3 1 1 2h4l1-2 3-1 2-4-1-2 1-2-2-4-3-1-1-2zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  refresh: 'M20 10a8.2 8.2 0 0 0-14-4L3 9m0-5v5h5m-4 5a8.2 8.2 0 0 0 14 4l3-3m0 5v-5h-5',
  menu: 'M3 6h18M3 12h18M3 18h18',
  plus: 'M5 12h14M12 5v14', next: 'm9 6 6 6-6 6', back: 'm15 6-6 6 6 6',
  arrow: 'M4 12h16m-6-6 6 6-6 6', close: 'm6 6 12 12M6 18 18 6',
  search: 'M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0m12 5 6 6',
  pass: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 12l3 3 5-6',
  run: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M10 8l6 4-6 4z',
  stop: 'M5 5h14v14H5z', pause: 'M8 5v14m8-14v14',
  branch: 'M6 3v12m0 0a3 3 0 1 0 .1 0M18 9a3 3 0 1 0-.1 0M6 15c8 0 12-1 12-6',
  alert: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7v6m0 3h.01',
  box: 'm3 8 9-5 9 5-9 5zM3 8v9l9 5 9-5V8m-9 5v9',
  clock: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7v5l3 2',
  edit: 'm14 6 4 4m-15 11 5-1L21 7l-4-4L4 16z',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
};
function icon(key, size = 17) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
}
function btn(action, label, symbol, cls = '', value = '', disabled = false) {
  return `<button class="${cls}" data-action="${action}" data-value="${esc(value)}" ${disabled ? 'disabled' : ''}>${symbol ? icon(symbol) : ''}${esc(label)}</button>`;
}
function options(values, current) {
  return values.map(entry => {
    const [v, label] = Array.isArray(entry) ? entry : [entry,entry];
    return `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(label)}</option>`;
  }).join('');
}
function date(value, seconds = false) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.valueOf()) ? esc(value) : `${d.getMonth()+1} 月 ${d.getDate()} 日 ${d.toTimeString().slice(0,seconds?8:5)}`;
}
function empty(label, hint = '', symbol = 'box') {
  return `<div class="empty">${icon(symbol, 32)}<strong>${esc(label)}</strong>${esc(hint)}</div>`;
}
const statuses = {
  queued:['排队中','warn'], running:['执行中','info'], stopping:['中断中','warn'], paused:['已中断','warn'],
  finished:['已完成','good'], blocked:['受阻','warn'], failed:['执行失败','bad'],
  SAMPLED:['已采样','info'], PASS:['通过','good'], FAIL:['未通过','bad'], BLOCKED:['受阻','warn'], PARTIAL:['部分完成','warn'],
  UNTESTED:['未测','muted'], NA:['不适用','muted'],
};
function badge(label, tone = '') {
  return `<span class="badge ${tone}">${esc(label)}</span>`;
}
function status(code) {
  return badge(...(statuses[code] || [code || '待核实','muted']));
}
const vendors = ['CQ9','CP','BG'];
const verdicts = ['PASS','FAIL','BLOCKED','PARTIAL','UNTESTED'];
const active = task => ['running','stopping','queued'].includes(task.status);
const envLabel = env => env === 'local' ? '本地辅助' : '线上内测';
const eligible = bug => bug.confirmed && bug.scope === 'game' && (!bug.repairTaskId || bug.retryable);
const taskUrl = id => '/api/tasks/' + encodeURIComponent(id);
const reportUrl = id => '#/tasks/' + encodeURIComponent(id);
const marker = vendor => `<span class="maker ${esc(vendor)}">${esc(vendor)}</span>`;
function gameCover(g, full=false) {
  const src=full?g.cover:g.thumbnail||g.cover;
  return src ? `<img class="game-cover" src="${esc(src)}" alt="${esc(g.name)} 封面" loading="lazy" decoding="async">` : '';
}
document.addEventListener('error',event=>{
  if (event.target.matches?.('img.game-cover')) event.target.hidden=true;
  if (event.target.matches?.('.capture img,.preview img')) {
    event.target.replaceWith('截图无法读取');
  }
},true);
const uniq = values => [...new Set(values.filter(Boolean))];
const modal = $('#dialog');
let pendingLoad, data, detail, route = '', slug = '', tab = 'report', models = [];
let games, latest, toastTimer, offline = false;
const selected = new Set();
const filters = {search:'',source:'',verdict:'',feature:'',phase:'',env:'',type:'',vendor:'',issue:'',category:'',group:''};
const pageSize = 40;
let page = 1;
function toast(message, error = false) {
  clearTimeout(toastTimer);
  const target = modal.open ? $('#notice') : $('#toast');
  target.textContent = message;
  target.className = error ? 'error' : '';
  target.hidden = false;
  toastTimer = setTimeout(() => target.hidden = true, error ? 8500 : 3500);
}
async function api(url, body, signal) {
  const response = await fetch(url, body === undefined ? {cache:'no-store',signal} : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error || `请求失败（${response.status}）`);
  if (!result) throw new Error('未能读取服务器返回的数据');
  return result;
}
function setData(state) {
  if (state.games) games = new Map(state.games.map(g => [g.id,g]));
  data = state.games ? state : {...state,games:data.games,rules:data.rules};
  latest = {local:new Map(), innertest:new Map()};
  // 按创建时间倒序。局部复测发现新失败要展示，局部通过不能消除已有失败或替代整款报告。
  for (const task of data.tasks) {
    if (task.type !== 'test') continue;
    const results = latest[task.environment];
    for (const [id, result] of Object.entries(task.gameVerdicts || {})) {
      const newer = results.get(id);
      if (!newer || (newer.task.filter && newer.result!=='FAIL' && (!task.filter || result==='FAIL'))) {
        results.set(id,{result,task});
      }
    }
  }
}
function last(id, env = 'innertest') {
  return latest[env].get(id)?.result || 'UNTESTED';
}
function gameLabel(id) {
  const g = games.get(id);
  return g ? `${g.vendor} · ${id} ${g.name}` : id;
}
function gameGroup(task) {
  const ids = task.gameIds;
  if (!ids.length) return task.id;
  if (ids.length === 1) return gameLabel(ids[0]);
  return uniq(ids.map(id => games.get(id)?.vendor)).join(' / ') + ` · ${ids.length} 款游戏`;
}
function runningIds(t) {
  return t.runningGameIds || [];
}
function gameStatus(t,id) {
  if (t.reconciling?.includes(id) && active(t)) {
    if (t.status==='stopping' && runningIds(t).includes(id)) return status('stopping');
    return runningIds(t).includes(id)?badge('核账中','info'):badge('待核账','warn');
  }
  if (t.unresolvedGameIds?.includes(id)) return badge('需核对','warn');
  if (runningIds(t).includes(id)) return status(t.status==='stopping'?'stopping':'running');
  if (t.type!=='test') return status(t.status);
  if (t.gameVerdicts?.[id]) return status(t.gameVerdicts[id]);
  if (active(t)) return badge('待执行');
  return t.status==='paused'?badge('待继续','warn'):status('UNTESTED');
}
function gameActivity(tasks,overview=false) {
  const entries=tasks.flatMap(t=>uniq([...runningIds(t),...(t.unresolvedGameIds||[])]).map(id=>{
    const content=`${gameStatus(t,id)}<span>${esc(gameLabel(id))}</span>`;
    return overview?`<a href="${reportUrl(t.id)}">${content}<small>${envLabel(t.environment)}</small></a>`:`<div>${content}</div>`;
  }));
  return entries.length?`<div class="activity">${entries.join('')}</div>`:'';
}
function navigate(path) {
  if (location.hash === path) start();
  else location.hash = path;
}
function redraw(id, html) {
  const element = $('#' + id);
  if (!element || element.lastMarkup===html) return;
  element.innerHTML = html;
  element.lastMarkup = html;
}
function frame() {
  const s = data.source;
  const menu = [['home','测试总览','/'], ['games','游戏库','/games'], ['records','游戏记录','/records'], ['tasks','任务中心','/tasks'], ['bug','问题跟踪','/bug'], ['inspection','项目巡检','/inspection']];
  redraw('navigation',menu.map(([key,label,path]) => `<a class="${route===key && !(key==='games' && slug)?'current':''}" href="#${path}">${icon(key,19)}${label}</a>`).join('') +
    `<h3>按厂商查看</h3>` + vendors.map(v => `<a class="${slug===v && route==='games'?'current':''}" href="#/games/${v}"><span class="maker ${v}">${icon(v,16)}</span>${v}<small>${data.games.filter(g=>g.vendor===v).length}</small></a>`).join('') +
    `<a id="settingsLink" class="${route==='settings'?'current':''}" href="#/settings">${icon('settings',20)}测试设置</a>`);
  redraw('connection',`<div class="row">${icon('branch')}源码版本 <b>${esc(s.revision||'—')}</b></div>
    <div class="row ${offline||!s.ready?'degraded':''}" title="${esc(s.message)}"><i></i>${offline?'连接中断，正在重试':data.maintenance?.status==='draining'?'服务维护中，已暂停调度':s.updating?'源码更新中':s.ready?'源码就绪':'源码待检查'}</div>`);
}
function heading(title, actions = '') {
  $('#title').textContent = title;
  document.title = title + ' · 游戏自动测试';
  redraw('actions',actions);
}
const refreshButton = (cls = '') => btn('refresh',data.settings.updateSource?'更新源码':'刷新索引','refresh',cls,'',data.source.updating);
const envKey='game-auto-test.launchEnvironment';
let launchEnvironment=localStorage.getItem(envKey)==='local'?'local':'innertest';
function environmentSwitch(name,current) {
  return `<div class="env-switch" role="radiogroup" aria-label="测试环境">
    ${[['local','本地'],['innertest','线上内测']].map(([value,label])=>`<label>
      <input type="radio" name="${name}" value="${value}" ${current===value?'checked':''}>
      <span>${label}</span></label>`).join('')}
  </div>`;
}
const launchButton = () => environmentSwitch('launchEnvironment',launchEnvironment)+btn('new','新建测试','plus','primary');
function warning() {
  const messages = uniq([...(data.warnings||[]), !data.source.ready && data.source.message]);
  return messages.length ? `<details class="notice"><summary>${icon('alert')}${esc(messages[0])}${messages.length > 1 ? ' 等 ' + messages.length + ' 条提示' : ''}</summary>${messages.slice(1).map(m=>`<div>${esc(m)}</div>`).join('')}</details>` : '';
}
function metric(label, value, symbol, tone) {
  return `<div class="metric"><span class="tile ${tone}">${icon(symbol,22)}</span><div><span>${label}</span><b>${value}</b></div></div>`;
}
function home() {
  heading('测试总览',refreshButton()+launchButton());
  homeContent();
}
function homeContent() {
  const environment = envLabel(launchEnvironment);
  const running = data.tasks.filter(t=>active(t));
  const tests = running.filter(t=>t.type==='test');
  const started = new Set(tests.filter(t=>t.environment===launchEnvironment).flatMap(t=>runningIds(t)));
  const busy = tests.reduce((count,t)=>count+runningIds(t).length,0);
  const issues = data.tasks.flatMap(t=>t.bugs || []).filter(eligible);
  const cards = vendors.map(v => {
    const list = data.games.filter(g=>g.vendor===v);
    const count = codes => list.filter(g=>codes.includes(last(g.id,launchEnvironment))).length;
    const pass = count(['PASS']), failed = count(['FAIL']);
    const blocked = count(['BLOCKED','PARTIAL']) +
      list.filter(g=>started.has(g.id) && last(g.id,launchEnvironment)==='UNTESTED').length;
    const pending = list.length - pass - failed - blocked;
    return `<a class="panel vendor-card" href="#/games/${v}">
      <div class="row"><span class="emblem ${v}">${icon(v,24)}</span><strong>${v}</strong><span class="light">${list.length} 款游戏</span>${icon('arrow',19)}</div>
      <div class="track">${[pass,failed,blocked].map((n,i)=>`<i class="segment${i}" style="width:${n*100/(list.length||1)}%"></i>`).join('')}</div>
      <div class="counts">${['通过','未通过','未完成','未测'].map((key,i)=>`<span><i class="segment${i}"></i>${key} <b>${[pass,failed,blocked,pending][i]}</b></span>`).join('')}</div></a>`;
  }).join('');
  redraw('content',warning()+`<section class="panel metrics">
    ${metric('游戏总数',data.games.length,'games','info')}
    ${metric(environment+'通过',data.games.filter(g=>last(g.id,launchEnvironment)==='PASS').length,'pass','good')}
    ${metric('进行中任务',running.length,'run','purple')}
    ${metric('待提交修复',issues.length,'bug','warn')}</section>
    <section class="panel workload">
      <div class="bar"><strong>正在测试 ${busy} 款游戏</strong>
        <a class="link" href="#/settings">并发上限 ${data.settings.concurrency} 款 ${icon('next',15)}</a></div>
      ${gameActivity(tests,true)}
    </section>
    <div class="section"><h2>厂商${environment}进度</h2><span>按最近整款结果统计，保留之后局部复测发现的失败。首次在测计入未完成。</span></div>
    <section class="grid">${cards}</section>
    <section class="panel"><div class="bar"><h2>最近任务</h2><a class="link" href="#/tasks">全部任务 ${icon('next',15)}</a></div>
    ${taskTable(data.tasks.slice(0,7))}</section>`);
}

function filter(key,label,values) {
  return `<select aria-label="${label}" data-filter="${key}">${options([['',label],...values],filters[key])}</select>`;
}
function search(placeholder) {
  return `<label class="search">${icon('search')}<input type="search" aria-label="${placeholder}" placeholder="${placeholder}" data-filter="search" value="${esc(filters.search)}"></label>`;
}
function matches(...fields) {
  const text = filters.search.trim().toLowerCase();
  return !text || fields.some(value=>String(value??'').toLowerCase().includes(text));
}
function table(labels, rows) {
  return `<div class="scroll"><table><thead><tr>${labels.map(l=>`<th>${l}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
function paginate(list, fn) {
  const pages = Math.max(1,Math.ceil(list.length/pageSize));
  page = Math.min(page,pages);
  return fn(list.slice((page-1)*pageSize,page*pageSize)) + `<div class="foot">共 ${list.length} 条<div class="row">
    ${btn('prev','上一页','back','small','',page===1)} ${page} / ${pages} ${btn('next','下一页',null,'small','',page===pages)}</div></div>`;
}
function gameResult(id, env) {
  const entry = latest[env].get(id);
  return entry ? `<a title="查看报告" href="${reportUrl(entry.task.id)}">${status(entry.result)}</a>` : status('UNTESTED');
}
function matchesGame(g) {
  return (!slug || slug===g.vendor) && (!filters.source || filters.source===g.source) &&
    (!filters.feature || g.features.includes(filters.feature)) && matches(g.id,g.name,g.vendor,g.originId);
}
function gameList() {
  return data.games.filter(g=>(!filters.verdict || filters.verdict===last(g.id)) && matchesGame(g));
}
function library() {
  heading(slug ? slug+' 游戏库' : '全部游戏',launchButton());
  const list = data.games.filter(g=>!slug || slug===g.vendor);
  redraw('content',`<section class="panel"><div class="bar filters">
    ${search('游戏名、业务编号、原厂编号')}
    ${filter('source','全部结果来源',uniq(list.map(g=>g.source)))}
    ${filter('feature','全部玩法',uniq(list.flatMap(g=>g.features)))}
    ${filter('verdict','全部内测结果',verdicts.map(v=>[v,statuses[v][0]]))}
    </div><div class="bar selection" id="selection"></div><div id="list"></div></section>`);
  updateList();
}
function updateSelection(list) {
  const all = list.length>0 && list.every(g=>selected.has(g.id));
  redraw('selection',`<div class="row">${btn(all?'deselect':'select',all?'取消全选':'全选筛选结果',null,'link','',!list.length)}
    <span>已选 <b>${selected.size}</b> 款</span>${selected.size ? btn('clear','清空',null,'link') : ''}</div>
    ${btn('batch','测试所选','run','small primary','',!selected.size)}</div>`);
}
function syncGameSelection(list) {
  const boxes=$$('[data-select]');
  for (const box of boxes) box.checked=selected.has(box.dataset.select);
  if (boxes.length) $('#checkPage').checked=boxes.every(box=>box.checked);
  $('#list').lastMarkup=null;
  updateSelection(list);
}
function refreshGameResults(previous) {
  // 只有筛选成员变化时才重新分页，其他情况下保留封面、勾选和焦点。
  if (filters.verdict && data.games.some(g=>{
    const before=previous.innertest.get(g.id)?.result||'UNTESTED';
    return (before===filters.verdict)!==(last(g.id)===filters.verdict) && matchesGame(g);
  })) return updateList();
  for (const cell of $$('#list [data-result-env]')) {
    const {gameId,resultEnv}=cell.dataset;
    const before=previous[resultEnv].get(gameId);
    const after=latest[resultEnv].get(gameId);
    if (before?.task.id===after?.task.id && before?.result===after?.result) continue;
    cell.innerHTML=gameResult(gameId,resultEnv);
    $('#list').lastMarkup=null;
  }
}
function gameTable(list) {
  if (!list.length) return empty('没有匹配的游戏','可调整筛选条件或检查源码目录','games');
  return table([`<input type="checkbox" aria-label="全选本页" id="checkPage" ${list.every(g=>selected.has(g.id))?'checked':''}>`,
    '游戏名称 / 业务编号','厂商','原厂编号','结果来源','玩法特征','线上内测','本地辅助','操作'],
    list.map(g=>`<tr><td><input type="checkbox" aria-label="选择 ${esc(g.name)}" data-select="${esc(g.id)}" ${selected.has(g.id)?'checked':''}></td>
    <td><div class="row game-title" data-action="game" data-value="${esc(g.id)}">${gameCover(g)}
      <div>${btn('game',g.name,null,'name',g.id)}<small>${esc(g.id)}</small></div></div></td>
    <td>${marker(g.vendor)}</td><td>${esc(g.originId||'—')}</td><td>${esc(g.source||'待核实')}</td>
    <td><div class="wrap">${g.features.slice(0,2).map(v=>badge(v)).join('')||'—'}${g.features.length>2?btn('game','+'+(g.features.length-2),null,'link',g.id):''}</div></td>
    ${['innertest','local'].map(env=>`<td data-game-id="${esc(g.id)}" data-result-env="${env}">${gameResult(g.id,env)}</td>`).join('')}
    <td><div class="row">${btn('game','详情',null,'link',g.id)}${btn('one','测试',null,'link',g.id)}</div></td></tr>`));
}
function progress(t) {
  const pct = t.total ? Math.min(100,Math.round(100*t.done/t.total)) : 0;
  const ids=runningIds(t);
  return `<div class="progress"><div class="track"><i style="width:${pct}%"></i></div>${t.done} / ${t.total}</div>
    ${ids.length?`<small title="${esc(ids.map(gameLabel).join('、'))}">执行中 ${ids.length} 款</small>`:''}`;
}
function watchdog(t, compact=false) {
  const w=t.watchdog;
  const running=t.status==='running';
  const checked=w?.checkedAt;
  const labels={ok:['巡检正常','good'],warning:['进展异常','warn'],review:['需人工检查','bad'],recovering:[running?'恢复中':'曾尝试恢复','info'],blocked:['恢复受阻','bad']};
  const state=checked?labels[w.status]:null;
  const note=running?w?.summary:checked && w.summary?'末次巡检记录 · '+w.summary:'';
  if (compact) {
    if (!running && !state) return '';
    return `<small title="${esc(note)}">${running?'':'末次巡检 · '}${state?state[0]+' · '+date(checked):'下次巡检 '+date(w?.nextAt)}</small>`;
  }
  if (!running && !checked && !t.lastProgressAt && t.status!=='paused') return '';
  return `<div class="watchdog">
    <div class="row">${icon('clock',16)}<b>进度巡检</b>
      ${state?badge(...state):running?badge('待首次巡检'):''}
      <span>最近进展 ${date(t.lastProgressAt)}</span>${checked?`<span>${running?'上次巡检':'末次巡检'} ${date(checked)}</span>`:''}
      ${running?`<span>下次巡检 ${date(w?.nextAt)}</span>`:''}
      ${t.maintenance?'<span>维护后自动继续</span>':t.status==='paused'?'<span>已暂停，不会自动重启</span>':''}
    </div>${note?`<small>${esc(note)}</small>`:''}</div>`;
}
function taskControls(t, compact=false) {
  const id=t.id;
  if (t.maintenance) return btn('stop','保持暂停',compact?null:'pause',compact?'link':'',id);
  if (['running','queued'].includes(t.status)) return btn('stop','中断',compact?null:'pause',compact?'link danger':'danger',id);
  if (t.status==='paused') return btn('resume','继续',compact?null:'run',compact?'link':'primary',id);
  if (t.canReconcile && data.preparation.local.editable) {
    return btn('reconcile','原局核账并查历史',compact?null:'refresh',compact?'link':'primary',id);
  }
  if (!active(t) && t.type==='test' && !t.inFlight) return btn('retry','重新测试',compact?null:'refresh',compact?'link':'primary',id);
  return '';
}
function taskTable(tasks) {
  if (!tasks.length) return empty('暂无任务',route==='home'?'从新建测试开始，任务进度和结果会显示在这里。':'','tasks');
  return table(['任务范围','类型','环境','任务状态','进度','测试结果','创建时间','操作'],
    tasks.map(t=>`<tr><td><a class="name" href="${reportUrl(t.id)}">${esc(gameGroup(t))}</a><small>${esc(t.id)}</small></td>
      <td>${t.type==='test'?'自动测试':'问题修复'}</td><td>${envLabel(t.environment)}</td>
      <td>${status(t.status)}${watchdog(t,true)}</td><td>${progress(t)}</td>
      <td>${t.type==='test' && !active(t)?status(t.verdict):'—'}</td>
      <td class="light">${date(t.createdAt)}</td>
      <td><div class="row"><a class="link" href="${reportUrl(t.id)}">${t.type==='test'?'报告':'详情'}</a>${taskControls(t,true)}</div></td></tr>`));
}
function taskList() {
  heading('任务中心',launchButton());
  redraw('content',`<section class="panel"><div class="bar filters">${search('任务编号、游戏名或编号')}
    ${filter('type','全部任务',[['test','自动测试'],['repair','问题修复']])}
    ${filter('phase','全部状态',['queued','running','paused','stopping','blocked','failed','finished'].map(k=>[k,statuses[k][0]]))}
    ${filter('env','全部环境',[['innertest','线上内测'],['local','本地辅助']])}
    ${filter('vendor','全部厂商',vendors)}</div><div id="list"></div></section>`);
  updateList();
}
const inspectionStates = {
  idle:['未启动','muted'], running:['巡检中','info'], waiting:['等待下一轮','info'], stopping:['本轮结束后停止','warn'],
  stopped:['已停止','muted'], completed:['已完成','good'], interrupted:['已中断','warn'], failed:['执行失败','bad'],
};
const inspectionHealth = {
  ok:['有新进展','good'], warning:['继续排查','warn'], review:['需要核对','bad'],
  recovering:['正在恢复','info'], recovered:['已恢复','good'],
};
const inspectionPageSize=20;
let inspectionOffset, inspectionRequest;
function inspectionTiming(prefix,minutes,aligned) {
  return `<div class="inspection-timing">
    <label class="wrap">巡检间隔 <input id="${prefix}Minutes" type="number" min="1" max="1440" step="1" required value="${esc(minutes)}"> 分钟</label>
    <label class="wrap"><input id="${prefix}AlignToHour" type="checkbox" ${aligned?'checked':''}>按整点对齐</label>
    <small aria-live="polite"></small></div>`;
}
function inspectionPreview(group) {
  const input=group.querySelector('input[type=number]'), hint=group.querySelector('small');
  let text='请输入 1–1440 的整数分钟。';
  if (input.validity.valid) {
    const aligned=group.querySelector('input[type=checkbox]').checked;
    const step=input.valueAsNumber*60000, now=Date.now();
    const base=aligned?new Date(now).setMinutes(0,0,0):now;
    const first=base+Math.ceil((now-base)/step)*step;
    const limit=group.closest('dialog') && !$('#inspectionUnlimited').checked?$('#inspectionLimit').valueAsNumber:3;
    const times=[0,1,2].slice(0,limit).map(i=>{
      const d=new Date(first+i*step);
      return d.toDateString()===new Date(now).toDateString()?d.toTimeString().slice(0,5):date(d);
    });
    text=aligned?'从当前小时的整点起算。':'点击开始立即执行，从点击时间起算。';
    if (times.length) text+='现在开启，预计触发时间为 '+times.join(' → ')+'。';
  }
  if (hint.textContent!==text) hint.textContent=text;
}
function inspection() {
  if (!data.inspection) {
    heading('项目巡检');
    return redraw('content',empty('当前管理服务尚未加载项目巡检','请先安全重启管理服务，再刷新页面。','refresh'));
  }
  redraw('content',`<section class="panel" id="inspectionStatus" aria-live="polite"></section>
    <section class="panel"><div class="bar"><h2>巡检日志</h2><span class="light">按开始时间倒序</span></div>
      <div id="inspectionLogs">${empty('正在读取巡检日志…','','records')}</div></section>`);
  inspectionStatus();
  inspectionLogs(0);
}
function inspectionStatus() {
  const s=data.inspection;
  const busy=['running','waiting','stopping'].includes(s.status);
  const local=data.preparation.local.editable;
  const canEdit=local && !busy && s.alignToHour!==undefined;
  const [label,tone]=inspectionStates[s.status];
  const current=s.status==='waiting' && !s.count?'等待首次巡检':s.status==='running'?`第 ${s.count} 轮巡检中`:label;
  const next=s.nextAt?date(s.nextAt,true):'未安排';
  const progress=s.progress!==current?s.progress:'';
  const check=s.health;
  const control=busy?btn('stopInspection','停止巡检','stop','danger','',s.status==='stopping'):
    btn('newInspection','开始巡检','run','primary','',!canEdit);
  heading('项目巡检',local?control:badge('只读 · 仅管理机可操作'));
  redraw('inspectionStatus',`<div class="bar"><h2>巡检计划</h2>
    ${s.startedAt?`<span class="light">计划开启于 ${date(s.startedAt)}</span>`:''}</div>
    <div class="inside"><div class="info">
      <div><span>当前巡检状态</span>${badge(current,tone)}</div>
      <div><span>下次巡检时间</span><strong>${next}</strong>
        ${s.status==='running'?'<small>到点先检查本轮状态，不重复启动</small>':''}</div>
      ${info('已执行 / 目标',`${s.count} / ${s.limit??'不限'}`)}
      ${canEdit?'':info('巡检间隔',s.intervalMinutes+' 分钟')}
      ${canEdit || s.alignToHour===undefined?'':info('计时方式',s.alignToHour?'按整点对齐':'从点击时间起算')}
    </div>${progress?`<div class="prose">${s.status==='waiting'?'上轮结果 · ':''}${esc(progress)}</div>`:''}
    ${check?`<div class="watchdog"><div class="row"><strong>最近一次执行器检查</strong>
      ${badge(...inspectionHealth[check.status])}<span>${date(check.checkedAt,true)}</span></div>
      <small>${esc(check.summary)}</small></div>`:''}
    ${canEdit?inspectionTiming('plan',s.intervalMinutes,s.alignToHour):''}
    ${s.alignToHour===undefined?'<p class="muted">请先安全重启管理服务，启用新的巡检计时方式。</p>':''}
    <small>检查测试进度、漏测、自动修复、代码质量及管理页。关闭页面不影响巡检。</small></div>`);
  if (canEdit) inspectionPreview($('#inspectionStatus .inspection-timing'));
}
function inspectionDialog() {
  const minutes=$('#planMinutes');
  if (!minutes.reportValidity()) return;
  showDialog('开始项目巡检',`<div class="prose">每轮调用当前模型 ${esc(data.settings.model)}，按项目巡检规则检查、修复代码并隔离验证，必要时安全重启管理服务。</div>
    <div class="field">巡检次数
    <label class="wrap"><input id="inspectionUnlimited" type="checkbox" checked>不限次数</label>
    <input type="number" aria-label="巡检次数" id="inspectionLimit" min="1" step="1" required value="1" hidden>
    </div>${inspectionTiming('inspection',minutes.valueAsNumber,$('#planAlignToHour').checked)}
    <p class="muted">关闭页面不影响巡检。点击停止后，本轮会继续到结束。请勿同时启用同项目的 Codex 会话定时巡检。</p>`,
    btn('startInspection','开始巡检','run','primary'));
  inspectionPreview($('#dialog .inspection-timing'));
}
function inspectionEntry(entry,open) {
  const groups=[['发现问题',entry.findings],['修复内容',entry.fixes],['验证结果',entry.verification],
    ['待跟进',entry.pending],['实际修改文件',entry.files]];
  if (entry.checks?.length) groups.unshift(['执行器检查与恢复',entry.checks]);
  return `<details class="result" data-id="${esc(entry.id)}" ${open?'open':''}><summary>
    ${badge(...inspectionStates[entry.status])}<div>第 ${esc(entry.number)} 轮${entry.summary?' · '+esc(entry.summary):''}
    <small>${date(entry.startedAt)}${entry.finishedAt?' 至 '+date(entry.finishedAt):''}</small></div>
    </summary><div class="prose">${groups.map(([name,items])=>`<b>${name}</b>${evidence(items)||'暂无记录'}`).join('')}</div></details>`;
}
async function inspectionLogs(offset) {
  inspectionOffset=offset;
  inspectionRequest?.abort();
  const request=new AbortController();
  inspectionRequest=request;
  const list=$('#inspectionLogs');
  try {
    const {entries,total}=await api('/api/inspection/logs?offset='+offset,undefined,request.signal);
    if (request.signal.aborted || !list.isConnected) return;
    const open=new Set($$('#inspectionLogs details[open]').map(el=>el.dataset.id));
    const rows=entries.map(entry=>inspectionEntry(entry,open.has(entry.id))).join('');
    redraw('inspectionLogs',total?`<div class="inside">${rows}</div><div class="foot">共 ${esc(total)} 条<div class="row">
      ${btn('inspectionPage','上一页','back','small',Math.max(0,offset-inspectionPageSize),!offset)} 第 ${Math.floor(offset/inspectionPageSize)+1} 页
      ${btn('inspectionPage','下一页',null,'small',offset+entries.length,offset+entries.length>=total)}</div></div>`:
      empty('暂无巡检日志','开始巡检后，可在这里查看每轮发现的问题和修复结果。','records'));
  } catch(error) {
    if (request.signal.aborted || !list.isConnected) return;
    redraw('inspectionLogs',empty('读取巡检日志失败',error.message,'alert')+
      `<div class="foot">${btn('inspectionPage','重试','refresh','small',offset)}</div>`);
  }
}
function allBugs() {
  return data.tasks.flatMap(t=>t.bugs.map(b=>({b,t})));
}
function bugList() {
  heading('问题跟踪');
  redraw('content',`<section class="panel"><div class="bar filters">${search('问题、游戏名或编号')}
    ${filter('vendor','全部厂商',vendors)}${filter('issue','全部问题状态',uniq(allBugs().map(({b})=>b.status)))}
    ${filter('group','全部机制',uniq(allBugs().map(({b})=>b.group)))}
    ${filter('category','全部归因',uniq(allBugs().map(({b})=>b.category)))}
    ${filter('env','全部环境',[['innertest','线上内测'],['local','本地辅助']])}
    </div><div id="list"></div></section>`);
  updateList();
}
function scopeLabel(b) {
  return b.scope === 'common' ? '公共逻辑' : b.scope === 'game' ? '单款游戏' : '范围待核实';
}
function repairLink(b) {
  if (!b.repairTaskId) return '';
  const history=(b.repairHistory||[]).map((id,i)=>`<a class="link" href="${reportUrl(id)}">第 ${i+1} 次记录</a>`);
  return history.join(' ')+` <a class="link" href="${reportUrl(b.repairTaskId)}">修复记录 ${icon('next',14)}</a>`;
}
function bugTable(list) {
  if (!list.length) return empty('暂无匹配的问题','','bug');
  return table(['问题 / 游戏','环境','影响范围','状态','发现时间','操作'],list.map(({b,t})=>`<tr>
    <td><a class="name" href="${reportUrl(t.id)}/issues">${esc(b.title)}</a><small>${[gameLabel(b.gameId),b.group,b.category].filter(Boolean).map(esc).join(' · ')}</small></td>
    <td>${envLabel(t.environment)}</td><td>${esc(scopeLabel(b))}</td><td>${badge(b.status,eligible(b)?'warn':'')}</td>
    <td>${date(t.createdAt)}</td><td><div class="row"><a class="link" href="${reportUrl(t.id)}/issues">${eligible(b)?'确认修复':'查看问题'}</a>${repairLink(b)}</div></td></tr>`));
}
function updateList() {
  if (route==='games') {
    const list=gameList();
    updateSelection(list);
    redraw('list',paginate(list,gameTable));
  } else if (route==='tasks') {
    const list=data.tasks.filter(t=>(!filters.phase||t.status===filters.phase) && (!filters.type||t.type===filters.type)
      && (!filters.env||t.environment===filters.env) && (!filters.vendor||t.gameIds.some(id=>games.get(id)?.vendor===filters.vendor))
      && (!filters.search || matches(t.id,...t.gameIds.map(gameLabel))));
    redraw('list',paginate(list,taskTable));
  } else if (route==='bug') {
    const list=allBugs().filter(({t,b})=>(!filters.vendor||games.get(b.gameId)?.vendor===filters.vendor)
      && (!filters.issue||filters.issue===b.status) && (!filters.env||t.environment===filters.env)
      && (!filters.group||filters.group===b.group) && (!filters.category||filters.category===b.category)
      && matches(b.title,b.detail,b.group,b.category,b.ruleId,gameLabel(b.gameId),t.id));
    redraw('list',paginate(list,bugTable));
  }
}
const rewardGrades = {0:'未中奖',1:'小奖',2:'中奖',3:'大奖',4:'玛丽奖',11:'小奖2',22:'中奖2',33:'大奖2',
  44:'玛丽奖2',222:'中奖3',333:'大奖3',444:'玛丽奖3',9:'救助局',99:'放分局'};
const recordStatuses = {1:'游戏中',2:'结算中',3:'普通局','-3':'放分局'};
const recordKey = row => ({id:row.id,createTime:row.createTime});
let recordView;

function gameRecords() {
  heading('游戏记录查询',environmentSwitch('recordEnvironment',launchEnvironment));
  redraw('content',`<section class="panel">
    <form class="bar record-search" autocomplete="off">
      <div class="field">查询方式<div class="env-switch" role="radiogroup" aria-label="查询方式">
        <label><input type="radio" name="identity" value="playerId" checked><span>player_id</span></label>
        <label><input type="radio" name="identity" value="playerCode"><span>player_code</span></label>
      </div></div>
      <label class="field">玩家标识<input name="player" required inputmode="numeric" placeholder="请输入 player_id"></label>
      <label class="field">游戏 ID<input name="gameId" inputmode="numeric" placeholder="可选，留空查全部游戏"></label>
      <button type="submit" class="primary">${icon('search')}查询</button>
    </form></section>
    <section class="panel" id="recordList" aria-live="polite"></section>`);
  const form=$('.record-search');
  const {player,gameId,identity}=form.elements;
  function reset() {
    recordView=null;
    form.querySelector('button').disabled=false;
    $('#recordList').innerHTML=empty('输入玩家标识查询游戏记录','选择 player_id 或 player_code 其中一项','records');
  }
  reset();
  form.oninput=reset;
  for (const input of $$('[name="recordEnvironment"]')) input.onchange=reset;
  form.onchange=event=>{
    if (event.target.name!=='identity') return;
    player.value='';
    player.inputMode=identity.value==='playerId'?'numeric':'text';
    player.placeholder=identity.value==='playerId'?'请输入 player_id':'请输入 player_code';
    player.focus();
  };
  form.onsubmit=event=>{
    event.preventDefault();
    const environment=$('[name="recordEnvironment"]:checked').value;
    recordView={query:{environment,[identity.value]:player.value.trim(),gameId:gameId.value.trim()},cursors:[undefined]};
    recordPage(0);
  };
}

function recordSize(field,bytes,index) {
  if (!bytes) return '<span class="muted">0 KB</span>';
  const size=bytes<10.24?'&lt;0.01':(bytes/1024).toFixed(2);
  return `<button class="link" data-action="recordDetail" data-value="${index}" data-field="${field}"
    title="查看 ${field} 详情（${bytes} 字节）">${size} KB</button>`;
}
function recordTable(result,index,environment) {
  const {playerId,playerCode,currency,records,hasMore}=result;
  const header=`<div class="bar record-summary"><div class="wrap">${badge(envLabel(environment),'info')}
    <span>player_id <b>${esc(playerId)}</b></span><span>player_code <b>${esc(playerCode)}</b></span></div>
    <span>币种 ${esc(currency)} · 点击大小查看详情</span></div>`;
  if (!records.length) return header+empty('没有符合条件的游戏记录');
  const rows=records.map((r,i)=>{
    const game=games.get(r.gameId);
    const grade=rewardGrades[r.rewardGrade];
    return `<tr><td>${esc(r.startTime?.slice(0,10))}<small>${esc(r.startTime?.slice(11))}</small></td>
      <td><strong>${esc(r.gameId)}</strong> ${game?esc(game.name):''}<small>${esc(r.term)}</small></td>
      <td>${esc(r.betAmount??'—')}</td><td><b>${esc(r.awardAmount??'—')}</b></td>
      <td>${badge(grade?grade+' · '+r.rewardGrade:r.rewardGrade??'—',r.rewardGrade?'good':'')}</td>
      <td>${esc(r.taxAmount??'—')}</td><td>${esc(r.balance??'—')}</td>
      <td>${esc(recordStatuses[r.status]??r.status??'—')}</td>
      <td>${recordSize('ext',r.extBytes,i)}</td><td>${recordSize('vote_logs',r.voteLogsBytes,i)}</td></tr>`;
  });
  return header+table(['开始时间','游戏 ID / 期号','押注','中奖（税前）','奖励等级','税额','余额','状态','ext','vote_logs'],rows)+
    `<div class="foot">本页 ${records.length} 条<div class="row">
      ${btn('recordPage','上一页','back','small',index-1,!index)} 第 ${index+1} 页
      ${btn('recordPage','下一页',null,'small',index+1,!hasMore)}</div></div>`;
}
async function recordPage(index) {
  const view=recordView, list=$('#recordList'), submit=$('.record-search button');
  submit.disabled=true;
  list.innerHTML=empty('正在查询游戏记录…','','records');
  try {
    const result=await api('/api/game-records',{...view.query,before:view.cursors[index]});
    if (view!==recordView || !list.isConnected) return;
    if (view.result && !result.records.length) throw new Error('该页已无记录，请重新查询');
    view.result=result;
    view.index=index;
    if (result.hasMore) view.cursors[index+1]=recordKey(result.records.at(-1));
    list.innerHTML=recordTable(result,index,view.query.environment);
  } catch(error) {
    if (view!==recordView) return;
    if (view.result) {
      list.innerHTML=recordTable(view.result,view.index,view.query.environment);
      toast(error.message,true);
    } else list.innerHTML=empty('查询失败',error.message,'alert');
  } finally {
    if (view===recordView) submit.disabled=false;
  }
}
async function recordDetail(index,field) {
  const {query}=recordView;
  const row=recordView.result.records[index];
  modal.className='record-detail';
  modal.innerHTML=`<div class="bar"><h2 id="dialogTitle">${esc(field)} 详情</h2>${btn('close','关闭','close','small')}</div>
    <div class="body"><div class="info">${info('环境',envLabel(query.environment))}${info('游戏 ID',row.gameId)}${info('期号',row.term)}</div>
    <pre tabindex="0" role="status">正在读取…</pre></div><div id="notice" hidden></div>`;
  const content=modal.querySelector('pre');
  modal.showModal();
  modal.addEventListener('close',()=>content.remove(),{once:true});
  try {
    const result=await api('/api/game-records/detail',{...query,gameId:row.gameId,record:recordKey(row),field});
    if (content.isConnected) content.textContent=result.content||'暂无内容';
  } catch(error) {content.textContent=error.message;}
}

function info(label,value) {
  return `<div><span>${label}</span><strong>${esc(value||'—')}</strong></div>`;
}
function evidence(values) {
  return values.length?`<ul>${values.map(v=>`<li>${esc(v)}</li>`).join('')}</ul>`:'';
}
function showDialog(title, body, actions, side=false) {
  modal.className=side?'drawer':'';
  modal.innerHTML=`<div class="bar"><h2 id="dialogTitle">${esc(title)}</h2>
    <button data-action="close" class="icon-only" aria-label="关闭">${icon('close',20)}</button></div>
    <div class="body">${body}</div><div id="notice" hidden></div>
    <div class="bar end">${btn('close','取消')}${actions}</div>`;
  if (!modal.open) modal.showModal();
}
function gameDetail(id) {
  const g = games.get(id);
  const rules = data.rules.filter(r=>r.vendor===g.vendor && (!g.ruleIds || g.ruleIds.includes(r.id)));
  const history = data.tasks.filter(t=>t.gameIds.includes(id));
  showDialog(g.name,`<div class="game-profile">${gameCover(g,true)}<div class="info">${info('厂商',g.vendor)}${info('业务编号',g.id)}${info('原厂编号',g.originId)}${info('结果来源',g.source)}
    <div><span>线上内测</span>${gameResult(id,'innertest')}</div><div><span>本地辅助</span>${gameResult(id,'local')}</div></div></div>
    <h3>玩法特征</h3><div class="wrap">${g.features.map(v=>badge(v,'info')).join('')||'待核实'}</div>
    ${g.languages?.length?`<h3>源码登记语言</h3><div class="wrap">${g.languages.map(lang=>badge(lang)).join('')}</div>`:''}
    ${g.vendor==='CP'?`<h3>资源与协议</h3><div class="info">${info('资源编号',g.rid)}${info('共享业务编号',g.shareGameId)}${info('接口类型',g.apiType)}</div>`:''}
    <h3>源码依据</h3><details><summary>${esc(g.handler?.split('/').pop()||'查看代码位置')} · ${g.evidence.length} 处</summary>
      <div class="prose">${esc(g.handler)}${evidence(g.evidence)}</div></details>
    <h3>本款候选规则 · ${rules.length}</h3>${rules.map(r=>`<details><summary>${esc(r.id)}　${esc(r.title)} ${r.group?badge(r.group):''}</summary><div class="prose">${esc(r.text)}</div></details>`).join('')||'暂无匹配的规则'}
    <h3>近期任务</h3>${history.slice(0,8).map(t=>`<a class="history" href="${reportUrl(t.id)}">${date(t.createdAt)} · ${envLabel(t.environment)} · ${t.type==='test'?'测试':'修复'}${gameStatus(t,id)}${icon('next')}</a>`).join('')||'暂无任务'}`,
    btn('one','测试本款','run','primary',id),true);
}

let reportFilters, issueGrouping;
const markedBugs=new Set(), bugNotes=new Map();
const mediaRows=t=>t.results.filter(r=>r.ruleId.startsWith('PERF-')||r.screenshots?.length||r.metrics?.length);
function resultStatus(r) {
  return r.status==='PASS' && r.ruleId.startsWith('PERF-') && !r.metrics?.some(m=>m.limit!=null)
    ? 'SAMPLED' : r.status;
}
const gap=r=>r.status==='BLOCKED'||r.status==='UNTESTED';

function proof(t,r) {
  const metrics=r.metrics?.map(m=>`<div class="measure"><span>${esc(m.name)}</span>
    <strong>${esc(m.value)} ${esc(m.unit)}</strong>
    ${m.limit!=null?`<small>阈值 ${esc(m.limit)} ${esc(m.unit)}</small>`:''}</div>`).join('');
  const pictures=r.screenshots?.map(filename=>{
    const url=taskUrl(t.id)+'/screenshots/'+encodeURIComponent(r.gameId)+'/'+encodeURIComponent(filename);
    return `<button class="capture" data-action="preview" data-value="${esc(url)}" title="放大查看 ${esc(filename)}">
      <img loading="lazy" decoding="async" alt="${esc(filename)}">
      <span>${esc(filename)}</span></button>`;
  }).join('');
  return (metrics?`<div class="measures">${metrics}</div>`:'')+(pictures?`<div class="captures">${pictures}</div>`:'');
}
function preview(button) {
  modal.className='preview';
  modal.innerHTML=`<div class="bar"><h2 id="dialogTitle">${esc(button.querySelector('span').textContent)}</h2>
    <div class="row">${btn('zoom','原始尺寸',null,'small')}${btn('close','关闭','close','small')}</div></div>
    <div class="body"><img src="${esc(button.dataset.value)}" alt="实测截图"></div>`;
  modal.showModal();
}
function resultRow(t,r,expanded=false) {
  return `<details class="result" data-result="${esc(tab+'-'+r.gameId+'-'+r.ruleId+'-'+t.results.indexOf(r))}" ${expanded?'open':''}>
    <summary>${status(resultStatus(r))}
      <div>${esc(r.title)}<small>${esc(gameLabel(r.gameId))} · ${esc(r.ruleId)}${r.group?' · '+esc(r.group):''}</small></div>
      ${r.occurrences?badge('出现 '+r.occurrences+' 次','warn'):''}
      ${r.screenshots?.length?badge(r.screenshots.length+' 张截图','info'):''}</summary>
    <div class="prose"><b>预期</b>${esc(r.expected||'—')}<b>实测</b>${esc(r.actual||'—')}
      ${r.evidence.length?'<b>证据</b>'+evidence(r.evidence):''}</div>
    ${proof(t,r)}</details>`;
}
function reportFilter(key,label,choices) {
  return `<select aria-label="${label}" data-report="${key}">${options([['',label],...choices],reportFilters[key])}</select>`;
}
function report(t) {
  const media=tab==='media';
  const rows=media?mediaRows(t):t.results;
  if (!rows.length) {
    if (media) return empty('暂无截图或性能数据','未采集的画面和指标不能作为通过依据。','clock');
    return empty(active(t)?'等待测试结果':'暂无测试明细','可在运行日志查看执行情况','tasks');
  }
  const f=reportFilters;
  const subset=rows.filter(r=>(!f.game || r.gameId===f.game) && (!f.group || r.group===f.group)
    && (!f.kind || r.ruleId.startsWith(f.kind)));
  const matched=subset.filter(r=>!f.verdict || (f.verdict==='gaps'?gap(r):resultStatus(r)===f.verdict));
  const counts=[['','全部'],['gaps','漏测'],...['FAIL','BLOCKED','UNTESTED','PASS','SAMPLED','NA'].map(k=>[k,statuses[k][0]])]
    .map(([k,label])=>{
      const count=!k?subset.length:subset.filter(r=>k==='gaps'?gap(r):resultStatus(r)===k).length;
      return btn('outcome',label+' '+count,null,'small '+(k===(f.verdict||'')?'chosen':''),k);
    }).join('');
  const missing=t.gameIds.length-new Set(t.results.map(r=>r.gameId)).size;
  return `<div class="wrap report-filters">
    ${t.gameIds.length>1?reportFilter('game','全部游戏',t.gameIds.map(id=>[id,gameLabel(id)])):''}
    ${reportFilter('group','全部机制',uniq(t.results.map(r=>r.group)))}
    ${reportFilter('kind','全部检查来源',[['PAGE-','页面'],['PERF-','性能'],['REPLAY-','回放'],['LIVE-','实测接口']])}
    ${btn('clearReport','重置',null,'link')}</div>
    <div class="wrap totals">${counts}</div>
    ${f.verdict==='gaps'?'<p class="report-hint">漏测包含受阻和未测项。已判定失败的项目请切换到「未通过」。</p>':''}
    ${!media && missing>0?`<p class="report-hint">另有 ${missing} 款还没有测试明细，未计入上方条数。</p>`:''}
    ${matched.length?paginate(matched,list=>list.map(r=>resultRow(t,r,media)).join('')):empty('当前筛选下没有记录','','search')}`;
}
function issueItem(b) {
  return `<section class="issue">
    <div class="wrap"><label class="row"><input type="checkbox" data-issue="${esc(b.id)}" ${eligible(b)?'':'disabled'}>${esc(b.title)}</label>
      ${badge(scopeLabel(b))}${badge(b.status,'info')}${b.retryable?badge('可重新派修','warn'):''}${repairLink(b)}</div>
    <p class="muted">${[gameLabel(b.gameId),b.ruleId,b.group,b.category,b.confirmed?'已确认':'待核实',b.demo?'涉及 Demo':''].filter(Boolean).map(esc).join(' · ')}</p>
    <div class="prose">${esc(b.detail)}${b.evidence?.length?'<b>证据</b>'+evidence(b.evidence):''}</div>
    ${eligible(b)?`<input placeholder="本条修复备注（可选）" data-note="${esc(b.id)}" value="${esc(b.note)}">`:
      b.note ? `<p>备注　${esc(b.note)}</p>` : ''}</section>`;
}
function issues(t) {
  if (!t.bugs.length) return empty('暂无问题记录','','bug');
  const canSelect=t.bugs.filter(eligible).length;
  const groups=new Map();
  for (const b of t.bugs) {
    const name=b[issueGrouping] || '未分类';
    if (!groups.has(name)) groups.set(name,[]);
    groups.get(name).push(b);
  }
  const entries=Array.from(groups,([key,list])=>{
    const items=list.map(issueItem).join('');
    if (!issueGrouping) return items;
    const affected=new Set(list.map(b=>b.gameId)).size;
    return `<details class="issue-group" data-result="${esc(issueGrouping+'-'+key)}" open>
      <summary>${esc(key)} <span>${list.length} 条 · ${affected} 款 · 可修复 ${list.filter(eligible).length} 条</span></summary>
      ${items}</details>`;
  });
  return `<div class="bar"><div class="wrap"><select aria-label="问题分组" id="groupIssues">
    ${options([['title','按同名问题'],['group','按机制'],['category','按归因类别'],['','逐条查看']],issueGrouping)}</select>
    <label class="row"><input type="checkbox" id="allIssues" ${!canSelect?'disabled':''}>全选可修复项（${canSelect}）</label></div>
    <div class="row"><span id="selectedCount"></span>${btn('confirm','提交修复','edit','primary small',t.id,!canSelect)}</div></div>
    <p class="report-hint">分组仅用于查看，证据和修复选择逐条保留。仅可提交已确认的单款问题。</p>${entries.join('')}`;
}
function syncSelection() {
  if (!$('#allIssues')) return;
  const boxes=$$('[data-issue]:enabled');
  for (const box of boxes) box.checked=markedBugs.has(box.dataset.issue);
  const n=boxes.filter(b=>b.checked).length;
  $('#allIssues').checked=n>0 && n===boxes.length;
  $('#allIssues').indeterminate=n>0 && n<boxes.length;
  $('#selectedCount').textContent='已选 '+n+' 条';
}

function repairs(rows) {
  return rows.map(r=>`<section class="issue"><div class="row">${badge(r.status,'info')}<b>${esc(gameLabel(r.gameId))}</b>
    ${r.repairTaskId?esc(r.title)+' '+repairLink(r):esc(r.bugId)}</div>
    <p>${esc(r.note)}</p>${r.repairTaskId?'':`<div class="prose">${esc(r.detail)}${evidence(r.files)}</div>`}</section>`).join('') || empty('暂无修复记录','','edit');
}
function reportBody(t,repairRows) {
  if (tab==='issues') return issues(t);
  if (tab==='fix') return repairs(repairRows);
  if (tab==='logs') return t.logs.length ? `<div class="logs">${t.logs.slice().reverse().map(l=>
    `<div><time>${esc(l.time)}</time>${esc(l.message)}</div>`).join('')}</div>` : empty('暂无运行日志','','clock');
  return report(t);
}
let bodyKey='';
function showTask(t) {
  const repair=t.type==='repair';
  if (!$('#overview')) {
    heading(repair?'修复详情':'测试报告');
    redraw('content',`<a class="link trail" href="#/tasks">${icon('back')}任务中心</a>
      <section class="panel" id="overview"></section><section class="panel"><div class="tabs" id="tabs"></div><div id="reportBody"></div></section>`);
  }
  redraw('actions',taskControls(t));
  const expanded=$('#gameResults')?.open;
  redraw('overview',`<div class="bar"><div><h2>${esc(gameGroup(t))}</h2><small>${esc(t.id)} · ${date(t.createdAt)}</small></div>
    <div class="row">${status(t.status)}${!repair && !active(t)?status(t.verdict):''}</div></div>
    <div class="inside"><div class="info">${info('测试环境',envLabel(t.environment))}${info('源码版本',t.revision)}
    ${!repair?info('页面实测',t.pageTest?'开启':'关闭'):''}${info('模型',t.model+' · '+t.effort)}${info('自动修复',t.autoFix?'开启':'关闭')}<div><span>执行进度</span>${progress(t)}</div></div>
    ${!repair?`<p class="report-hint">部署版本　${t.deployment?esc(t.deployment.revision)+' · 外部证据采集于 '+date(t.deployment.observedAt)+
      (t.revision?(t.deployment.revision===t.revision?' · 与分析版本一致':' · 版本不一致，不能验收或派修'):''):'未核实，未提供部署证据'}${t.filter?'　·　局部复测':''}</p>`:''}
    ${watchdog(t)}
    ${[...new Map(t.results.filter(r=>r.ruleId==='LIVE-SESSION' && r.playerId).map(r=>[r.gameId,r])).values()].map(r=>`<div class="report-hint">${esc(gameLabel(r.gameId))}　玩家 ID <b>${esc(r.playerId)}</b>　${r.newPlayer?'新建':'复用'}</div>`).join('')}
    ${!repair && t.pageTest && t.playLimits?`<p class="report-hint">${esc(playSummary(t.playLimits))}</p>`:''}
    ${t.parentId?`<a class="link" href="${reportUrl(t.parentId)}">查看原任务 ${icon('next')}</a>`:''}
    ${gameActivity([t])}
    ${t.gameIds.length>1?`<details id="gameResults"><summary>分款进度与结果</summary>${t.gameIds.map(id=>`<div class="history">${esc(gameLabel(id))}${gameStatus(t,id)}</div>`).join('')}</details>`:''}
    ${t.summary?`<div class="prose">${esc(t.summary)}</div>`:''}
    ${t.environment==='local'?'<p class="notice">本地结果仅供排查，最终验收以线上内测为准。</p>':''}</div>`);
  if (expanded) $('#gameResults').open=true;
  const repairRows=repair?t.repairs:t.bugs.filter(b=>b.repairTaskId);
  const tabs = repair ? [['fix','修复记录',repairRows.length]] :
    [['report','测试明细',t.results.length],['media','截图与性能',mediaRows(t).length],['issues','问题确认',t.bugs.length],['fix','已派修问题',repairRows.length]];
  tabs.push(['logs','运行日志',t.logs.length]);
  if (!tabs.some(([key])=>key===tab)) tab=tabs[0][0];
  redraw('tabs',tabs.map(([key,label,n])=>btn('tab',label+' '+n,null,key===tab?'active':'',key)).join(''));
  if (document.activeElement.matches('[data-note]')) return;
  const body = reportBody(t,repairRows);
  if (body===bodyKey) return;
  const loaded=new Map($$('#reportBody .capture img').map(img=>[img.getAttribute('src'),img]));
  const opened=new Map($$('#reportBody [data-result]').map(d=>[d.dataset.result,d.open]));
  redraw('reportBody',body);
  bodyKey=body;
  for (const d of $$('#reportBody [data-result]')) {
    if (opened.has(d.dataset.result)) d.open=opened.get(d.dataset.result);
  }
  for (const img of $$('#reportBody .capture img')) {
    const url=img.parentElement.dataset.value;
    if (loaded.has(url)) {
      img.replaceWith(loaded.get(url));
      loaded.delete(url);
    } else img.src=url;
  }
  syncSelection();
  for (const input of $$('[data-note]')) {
    if (bugNotes.has(input.dataset.note)) input.value=bugNotes.get(input.dataset.note);
  }
}
function confirmRepair() {
  const checked = $$('[data-issue]:checked:enabled').map(input=>input.dataset.issue);
  if (!checked.length) return toast('请先勾选要修复的问题',true);
  const notes = new Map($$('[data-note]').map(input=>[input.dataset.note,input.value]));
  const list = detail.bugs.filter(b=>checked.includes(b.id));
  showDialog('确认提交修复',`<p class="notice">将修复平台单款代码，并核对同款 Demo 的相同缺陷。公共逻辑不自动修改。</p>
    ${list.map(b=>`<label class="field">${esc(gameLabel(b.gameId))} · ${esc(b.title)}
      <input data-repair="${esc(b.id)}" value="${esc(notes.get(b.id))}" placeholder="本条修复备注"></label>`).join('')}
    <label class="field">统一备注<textarea id="batchNote" rows="3" placeholder="补充复现条件、修复要求等（可选）"></textarea></label>`,
    btn('repair','确认修复 '+list.length+' 项',null,'primary',detail.id));
}
function localTestingStatus(p) {
  return `商户${p.operator?'已配置':'未配置'} · 币种 ${p.currencyCode||'随商户'}${p.automatic?' · 启动时自动准备':''}`;
}
function environmentHint(env) {
  return env==='local'?`本地 CQ9 · ${localTestingStatus(data.preparation.local)}。本地结果仅供排查。`:'连接 innertest，作为最终验收环境。仅限获授权的专用测试账号。';
}
function concurrencyHint(limit,env) {
  const summary=`并发上限 ${limit} 款，每款使用独立会话。`;
  if (env!=='innertest') return summary;
  const p=data.preparation;
  return summary+(p.operator && p.player && p.currency
    ? `${p.playerCount} 个独立账号可用，最多同时实测 ${Math.min(limit,p.playerCount)} 款。`
    : '商户、玩家或币种未配齐，实测受阻，其他检查仍可执行。');
}
function environmentField(env) {
  return `<div class="field env-field"><div class="row"><b>测试环境</b>${environmentSwitch('environment',env)}</div>
    <small id="environmentHint" aria-live="polite">${esc(environmentHint(env))}</small>
    <small id="environmentCapacity">${esc(concurrencyHint(data.settings.concurrency,env))}</small></div>`;
}
function startLabel(env,retry) {
  return (retry?'开始重测':'开始测试')+' · '+(env==='local'?'本地':'线上内测');
}
function spendUnits(value) {
  if (value==null) return '';
  const digits=String(value).padStart(4,'0');
  return (digits.slice(0,-3)+'.'+digits.slice(-3)).replace(/\.?0+$/,'');
}
function playSummary(limits) {
  return limits.automatic?'按每款玩法自动安排局数和花费，历史详情不设条数上限':
    `单款上限　${limits.maxRounds} 局 · 总花费 ${spendUnits(limits.maxSpend)} 单位 · 历史详情 ${limits.maxHistory} 条`;
}
function playFields(enabled,limits={}) {
  return `<label class="toggle"><input id="pageTest" type="checkbox" ${enabled?'checked':''}><div><b>后台页面实测</b>
      <small>仅用于已授权的测试。开启后会实际下注，检查自然免费、购买、加押及历史详情，并采集截图。</small></div></label>
    <fieldset id="playLimits" ${enabled?'':'disabled'}><legend>单款实测安排</legend>
      <small>默认按每款游戏的规则逐项实测，自动安排局数和花费，检查全部可查历史。专用测试玩家余额不足时，通过可用测试钱包补差，账变未核清即停止。</small>
      <label class="toggle"><input id="manualLimits" type="checkbox"><b>手动设置单款上限</b></label>
      <div id="manualFields" hidden>
        <div class="limits">
          <label>付费局数<input id="maxRounds" type="number" value="${esc(limits.maxRounds)}" min="1" required></label>
          <label>总花费（单位）<input id="maxSpend" inputmode="decimal" value="${esc(spendUnits(limits.maxSpend))}" pattern="[0-9]+([.][0-9]{1,3})?" required></label>
          <label>历史详情条数<input id="maxHistory" type="number" value="${esc(limits.maxHistory)}" min="1" required></label>
        </div>
        <small>总花费含购买和加押，最多三位小数。达到上限后保留未覆盖项，补差不会提高上限。</small>
      </div>
    </fieldset>
    <p class="muted">同时采集性能和内存。仅在结算已核对后继续操作。</p>`;
}
function playOptions() {
  const pageTest=$('#pageTest').checked;
  if (!pageTest) return {pageTest};
  if (!$('#manualLimits').checked) return {pageTest,playLimits:{automatic:true}};
  if ($$('#manualFields input').some(input=>!input.reportValidity())) return;
  const [whole,fraction='']=$('#maxSpend').value.split('.');
  return {pageTest,playLimits:{maxRounds:$('#maxRounds').valueAsNumber,maxSpend:Number(whole+fraction.padEnd(3,'0')),
    maxHistory:$('#maxHistory').valueAsNumber}};
}
function auditField() {
  return `<label class="field">导入脱敏证据（可选 JSON）<input type="file" id="audit" accept=".json,application/json">
    <small>仅导入对应环境的部署版本和分款样本，格式见 README。请勿上传账号、票据、原始日志或回包。</small></label>`;
}
async function auditInput() {
  const file=$('#audit').files[0];
  if (!file) return;
  if (file.size>=256*1024) throw new Error('证据文件过大，请分批导入');
  try { return JSON.parse((await file.text()).replace(/^\uFEFF/,'')); }
  catch { throw new Error('请检查证据文件的 JSON 格式'); }
}
async function retryDialog(id) {
  const t=detail?.id===id?detail:await api(taskUrl(id));
  showDialog('重新测试',`<p>创建新批次，保留原任务记录与报告。勾选页面实测会重新进入游戏，可能再次下注。</p>
    ${environmentField(t.environment)}
    <label class="field">测试范围<select id="scope">${options([['all','全部检查项'],['failed','仅失败项'],['gaps','补测未覆盖项']],'all')}</select></label>
    <label class="field">限定单个检查项<select id="retryRule"></select></label>
    <div class="choices">${t.gameIds.map(gid=>`<label><input type="checkbox" data-retry="${esc(gid)}" checked>${esc(gameLabel(gid))}</label>`).join('')}</div>
    ${playFields(t.pageTest,t.playLimits)}
    ${auditField()}
    <p class="muted">复测按提交时的设置决定是否自动修复，当前${data.settings.autoFix?'开启':'关闭'}。仅补服务端内存不会登录或下注。</p>`,
    btn('retryNow',startLabel(t.environment,true),'refresh','primary',id));
  function choicesForScope() {
    const scope=$('#scope').value;
    const checks=new Map();
    for (const r of t.results) {
      if (scope==='gaps' && !gap(r) || scope==='failed' && r.status!=='FAIL') continue;
      checks.set(r.ruleId,r.ruleId+' · '+r.title);
    }
    $('#retryRule').innerHTML=options([['','范围内全部'],...checks],'');
  }
  $('#scope').onchange=choicesForScope;
  choicesForScope();
}
function modelOptions(id) {
  return options(uniq([id,...models.map(m=>m.id)]),id);
}
function effortOptions(id,effort) {
  return options(uniq([effort,...(models.find(m=>m.id===id)?.efforts||[])]),effort);
}
function modelFields(s) {
  return `${models.length?'':'<p class="muted" data-model-hint role="status">正在后台获取模型列表，可先使用已保存的配置。</p>'}
    <div class="two"><label class="field">Codex CLI 模型<select id="model">
    ${modelOptions(s.model)}</select></label>
    <label class="field">推理强度<select id="effort">${effortOptions(s.model,s.effort)}</select></label></div>`;
}
function automatic(s) {
  return `<label class="toggle"><input type="checkbox" id="autoFix" ${s.autoFix?'checked':''}><div><b>自动修复</b>
    <small>测试可以并发。自动与手动修复统一排队，逐款写入。文件已变化时停止修复，不覆盖现有修改。只修已确认的单款问题，CP Demo 须在报告中勾选。</small></div></label>`;
}
let modelRequest;
async function readModels(root) {
  if (models.length) return;
  const model=root.querySelector('#model');
  const effort=root.querySelector('#effort');
  const hint=root.querySelector('[data-model-hint]');
  const current=()=>model.isConnected && (root!==modal || modal.open);
  try {
    modelRequest??=api('/api/models').finally(()=>{modelRequest=null;});
    const result=await modelRequest;
    if (!current()) return;
    models=result.models;
    model.innerHTML=modelOptions(model.value);
    effort.innerHTML=effortOptions(model.value,effort.value);
    hint.remove();
  } catch (error) {
    if (!current()) return;
    hint.className='notice';
    hint.textContent='无法获取模型列表，仅显示已保存配置。'+error.message;
  }
}
function launcher(ids) {
  const s=data.settings;
  const list=data.games.filter(g=>route!=='games'||!slug||g.vendor===slug);
  const fixed=ids.length>0;
  if (!list.length) return toast('当前没有可测试的游戏',true);
  showDialog('新建测试',`${environmentField(launchEnvironment)}
    <div class="bar"><b>选择游戏</b><span id="chosen"></span></div>
    ${fixed?'':`<div class="row"><label class="search">${icon('search')}<input type="search" placeholder="厂商、编号或游戏名" id="pickSearch"></label>
      ${btn('pickAll','全选当前',null,'link')}</div>`}
    <div class="choices">${list.filter(g=>!fixed||ids.includes(g.id)).map(g=>`<label>
      <input type="checkbox" data-pick="${esc(g.id)}" ${fixed?'checked':''}>${gameCover(g)}${marker(g.vendor)} ${esc(g.id)}　${esc(g.name)}</label>`).join('')}</div>
    ${modelFields(s)}
    ${playFields(true)}
    ${auditField()}
    ${automatic(s)}
    <p class="muted">${s.updateSource?'测试前会尝试更新源码。':'本次使用已有源码。'}本地通过不计入线上验收。</p>`,
    btn('start',startLabel(launchEnvironment,false),'run','primary'));
  pickCount();
  readModels(modal);
}
function pickCount() {
  const n=$$('[data-pick]:checked').length;
  $('#chosen').textContent='已选 '+n+' 款';
  $('#dialog [data-action="start"]').disabled=!n;
}
function folderRow(dir) {
  return `<div class="row folder"><select aria-label="厂商">${options(vendors,dir.vendor)}</select>
    <input aria-label="额外目录" value="${esc(dir.path)}" placeholder="目录完整路径">${btn('remove','移除',null,'link danger')}</div>`;
}
function localTesting(p) {
  return `<div class="bar"><h2>本地 CQ9 实测配置</h2>${p.editable?btn('saveLocalTesting','保存本地配置','pass','small'):badge('只读')}</div>
    <div class="inside">
      <div id="localTestingStatus" class="report-hint" role="status">${esc(localTestingStatus(p))}</div>
      ${p.editable?`<div class="two">
        <label class="field">更换商户（可选）<input id="localOperator" type="password" autocomplete="new-password" placeholder="留空沿用当前商户"></label>
        <label class="field">指定币种（可选）<input id="localCurrency" value="${esc(p.currencyCode)}" pattern="[A-Za-z]{3}" autocomplete="off" placeholder="留空随商户，或填写三位币种代码"></label>
      </div>
      <p class="muted">日常测试直接新建即可。默认按商户识别币种。更换商户时，请确认钱包类型与本地配置匹配。</p>`
      :'<p class="muted">请在管理服务运行机上通过 127.0.0.1 打开本页修改配置。</p>'}
      <p class="muted">保存后用于新建的本地 CQ9 测试和复测，不影响正在运行的任务或线上内测。配置仅保存在内存中，安全重启会保留，退出进程再启动会恢复启动配置。</p>
    </div>`;
}
function refreshLocalTesting() {
  const p=data.preparation.local;
  $('#localTestingStatus').textContent=localTestingStatus(p);
  const currency=$('#localCurrency');
  if (currency && currency.value===currency.defaultValue && currency!==document.activeElement) {
    currency.value=currency.defaultValue=p.currencyCode;
  }
}
async function saveLocalTesting() {
  const currency=$('#localCurrency');
  if (!currency.reportValidity()) return;
  const operator=$('#localOperator');
  const code=currency.value;
  const request=api('/api/local-testing',{currency:code.toUpperCase(),operator:operator.value.trim()});
  operator.value='';
  const saved=await request;
  data.preparation.local=saved;
  if (!currency.isConnected) return;
  if (currency.value===code) currency.value=currency.defaultValue=saved.currencyCode;
  refreshLocalTesting();
  toast('本地 CQ9 实测配置已保存，新任务立即生效');
  return load(false);
}
function preparation() {
  const p=data.preparation;
  if (!p) return '';
  const fields=[['envFile','env-innertest.md'],['operator','GAME_TEST_OPERATOR_TOKEN'],['player','GAME_TEST_PLAYER'],['currency','GAME_TEST_CURRENCY']];
  const complete=fields.every(([key])=>p[key]);
  return `<section class="panel">
    <div class="bar"><h2>内测实测准备</h2>${badge(complete?'已配置':'待配置',complete?'good':'warn')}</div>
    <div class="inside">
      <div class="preparation">${fields.map(([key,name])=>`<div><code>${name}</code>${badge(p[key]?'已配置':'未配置',p[key]?'good':'warn')}</div>`).join('')}</div>
      <p class="muted">运行机已配置 <b>${p.playerCount} 个不同的测试账号</b>。首个账号使用 <code>GAME_TEST_PLAYER</code>，其余依次使用 <code>GAME_TEST_PLAYER_2</code> 至 <code>GAME_TEST_PLAYER_10</code>，重复账号只计一次。</p>
      <p class="muted">请在运行机准备内测文件，并在服务进程环境中配置专用测试账号和凭据。此处仅显示配置状态与数量，请勿在报告或备注中填写账号、令牌。</p>
    </div></section>`;
}
function thresholdEditor({source,limits}) {
  const labels={
    workerRssMiB:'执行器 RSS', workerHeapMiB:'执行器 JS 堆', browserHeapMiB:'浏览器 JS 堆',
    serviceHeapMiB:'服务端堆内存', serviceRssMiB:'服务端 RSS', javaHeapMiB:'Java 核心批末堆',
    stepP95Ms:'步骤耗时 P95', generationP95Ms:'生成耗时 P95', evaluationP95Ms:'复算耗时 P95'
  };
  return `<div class="bar"><h2>全局性能阈值</h2>${btn('savePerformance','保存性能阈值','pass','small')}</div>
    <div class="inside">
      <p class="report-hint">所有机器配置共用，单独保存后用于新任务。上限可填正数，留空时只采样，不判断是否达标。</p>
      <div class="thresholds">${Object.entries(labels).map(([key,label])=>`<label>
        ${label}（${key.endsWith('Ms')?'ms':'MiB'}）
        <input type="number" step="any" data-limit="${key}" value="${esc(limits[key])}" placeholder="不设上限"></label>`).join('')}</div>
      <label class="field">阈值来源<input id="thresholdSource" maxlength="100" placeholder="可选，最多 100 字" value="${esc(source)}"></label>
    </div>`;
}
async function savePerformance() {
  const inputs=$$('[data-limit]');
  if (inputs.some(input=>!input.reportValidity())) return;
  const limits=Object.fromEntries(inputs.filter(input=>input.value!=='').map(input=>[input.dataset.limit,input.valueAsNumber]));
  const saved=await api('/api/performance',{source:$('#thresholdSource').value.trim(),limits});
  data.performance=saved;
  redraw('performancePanel',thresholdEditor(saved));
  toast('已保存全局性能阈值');
}
function maintenancePanel() {
  const m=data.maintenance;
  if (!m || !data.preparation.local.editable) return;
  const note=m.status==='draining'?'正在等当前操作安全结束。可在任务中心选择“保持暂停”。':
    m.status==='ready'?`服务已重启，本次恢复排队 ${m.resumed.length} 个批次。`:
    m.status==='failed'?'新版加载失败，原服务仍在运行。请检查管理服务日志。':
    '后台代码更新后使用。只改管理页面时，刷新网页即可。';
  redraw('maintenancePanel',`<div class="bar"><h2>本机管理服务</h2>
    ${btn('restart','安全重启','refresh','small','',m.status==='draining')}</div>
    <div class="inside"><small>${esc(note)}</small></div>`);
}
function settings(s) {
  const panel=$('#performancePanel');
  $('#content').lastMarkup=null;
  heading('测试设置',btn('save','保存设置','pass','primary'));
  redraw('content',`<div class="settings">
    <section class="panel"><div class="bar"><h2>运行配置</h2></div><div class="inside">
      <label class="field">机器配置<select id="profile">${options([['windows','Windows'],['macos','macOS']],s.profile)}</select>
        <small>切换会载入对应配置，当前未保存的修改会丢失。</small></label>
      ${modelFields(s)}
      <label class="field">游戏测试并发上限
        <select id="concurrency">${options(Array.from({length:10},(_,i)=>[i+1,`${i+1} 款`]),s.concurrency)}</select>
        <small id="concurrencyHint" aria-live="polite">${esc(concurrencyHint(s.concurrency))}</small>
        <small>默认 3 款。保存后从下一次调度起生效，已在执行的游戏会继续运行。</small>
      </label>
      <label class="field">任务进度巡检间隔（分钟）
        <input id="watchdogMinutes" type="number" min="1" max="1440" step="1" required value="${esc(s.watchdogMinutes)}">
        <small>默认 30 分钟。巡检发现连续两小时无进展且无活动时提示人工检查。不会仅因运行时间长而强停。</small>
        <small>仅在确认安全时启动新会话恢复执行。手动暂停的任务不会自动重启，结果不明的账务操作和修复写入不会重放。</small>
      </label>
      ${automatic(s)}
      <label class="toggle"><input id="updateSource" type="checkbox" ${s.updateSource?'checked':''}><div><b>测试前更新源码</b>
        <small>自动更新分析目录，任务记录实际使用的源码版本。</small></div></label></div></section>
    <section class="panel" id="localTestingPanel">${localTesting(data.preparation.local)}</section>
    ${data.maintenance && data.preparation.local.editable?'<section class="panel" id="maintenancePanel"></section>':''}
    ${preparation()}
    <section class="panel" id="performancePanel"></section>
    <section class="panel"><div class="bar"><h2>项目目录</h2>${refreshButton('small')}</div>
    <div class="inside"><label class="field">源码分析目录 · game-project<input id="sourceRoot" value="${esc(s.sourceRoot)}"></label>
    <label class="field">平台修复目录 · pggame-bf20260724<input id="projectRoot" value="${esc(s.projectRoot)}"></label>
    ${vendors.map(v=>`<label class="field">${v} Demo 目录<input data-demo="${v}" value="${esc(s.demos[v])}"></label>`).join('')}
    </div></section>
    <section class="panel"><div class="bar"><h2>其他厂商目录</h2>${btn('add','添加目录','plus','small')}</div>
    <div class="inside"><div id="folders">${s.extraDirs.map(folderRow).join('')}</div>
    <p class="muted">移除目录只删除配置，不删除游戏文件。</p></div></section>
    <div class="row end">${btn('save','保存设置','pass','primary')}</div></div>`);
  if (panel) $('#performancePanel').replaceWith(panel);
  else redraw('performancePanel',thresholdEditor(data.performance));
  maintenancePanel();
  readModels($('#content'));
}
function choices() {
  return {model:$('#model').value,effort:$('#effort').value,autoFix:$('#autoFix').checked};
}
function readSettings() {
  return {...choices(),profile:$('#profile').value,concurrency:Number($('#concurrency').value),updateSource:$('#updateSource').checked,
    watchdogMinutes:$('#watchdogMinutes').valueAsNumber,
    projectRoot:$('#projectRoot').value.trim(),sourceRoot:$('#sourceRoot').value.trim(),
    demos:Object.fromEntries($$('[data-demo]').map(input=>[input.dataset.demo,input.value.trim()])),
    extraDirs:$$('.folder').map(row=>({vendor:row.querySelector('select').value,path:row.querySelector('input').value.trim()}))};
}

async function submitted(task) {
  modal.close();
  navigate(reportUrl(task.id));
}
async function act(button) {
  const {action, value:id}=button.dataset;
  switch(action) {
    case 'menu': return document.body.classList.toggle('menu');
    case 'close': return modal.close();
    case 'reload': return start();
    case 'game': return gameDetail(id);
    case 'recordPage': return recordPage(Number(id));
    case 'recordDetail': return recordDetail(Number(id),button.dataset.field);
    case 'newInspection': return inspectionDialog();
    case 'inspectionPage': return inspectionLogs(Number(id));
    case 'startInspection': case 'stopInspection': {
      const start=action==='startInspection';
      const body={};
      if (start) {
        const limit=$('#inspectionLimit'), minutes=$('#inspectionMinutes');
        if ((!limit.hidden && !limit.reportValidity()) || !minutes.reportValidity()) return;
        body.limit=limit.hidden?null:limit.valueAsNumber;
        body.intervalMinutes=minutes.valueAsNumber;
        body.alignToHour=$('#inspectionAlignToHour').checked;
      }
      data.inspection=await api('/api/inspection/'+(start?'start':'stop'),body);
      if (start) modal.close();
      if (route==='inspection') {
        inspectionStatus();
        inspectionLogs(start?0:inspectionOffset);
      }
      return load(false);
    }
    case 'prev': case 'next':
      page+=action==='prev'?-1:1;
      if (detail) {
        showTask(detail);
        $('#tabs').scrollIntoView();
        return;
      }
      updateList();
      window.scrollTo(0,0);
      return;
    case 'select': case 'deselect': case 'clear': {
      const list=gameList();
      if (action==='clear') selected.clear();
      else list.forEach(g=>action==='select'?selected.add(g.id):selected.delete(g.id));
      return syncGameSelection(list);
    }
    case 'new': return launcher([]);
    case 'one': return launcher([id]);
    case 'batch': return launcher([...selected]);
    case 'pickAll': {
      const visible=$$('.choices label:not([hidden]) [data-pick]');
      const all=visible.every(input=>input.checked);
      visible.forEach(input=>input.checked=!all);
      return pickCount();
    }
    case 'start': {
      const play=playOptions();
      if (!play) return;
      return submitted(await api('/api/tasks',{...choices(),gameIds:$$('[data-pick]:checked').map(i=>i.dataset.pick),
        environment:$('#dialog [name="environment"]:checked').value,audit:await auditInput(),...play}));
    }
    case 'stop': case 'resume': case 'reconcile': return submitted(await api(taskUrl(id)+'/'+action,{}));
    case 'retry': return retryDialog(id);
    case 'retryNow': {
      const gameIds = $$('[data-retry]:checked').map(i=>i.dataset.retry);
      if (!gameIds.length) return toast('请选择要重测的游戏',true);
      const play=playOptions();
      if (!play) return;
      return submitted(await api(taskUrl(id)+'/retry',{scope:$('#scope').value,gameIds,
        ruleIds:$('#retryRule').value?[$('#retryRule').value]:undefined,
        environment:$('#dialog [name="environment"]:checked').value,audit:await auditInput(),...play}));
    }
    case 'tab': tab=id; page=1; return showTask(detail);
    case 'outcome': reportFilters.verdict=id; page=1; return showTask(detail);
    case 'clearReport': reportFilters={}; page=1; return showTask(detail);
    case 'preview': return preview(button);
    case 'zoom':
      button.textContent=$('#dialog').classList.toggle('original')?'适应窗口':'原始尺寸';
      return;
    case 'confirm': return confirmRepair();
    case 'repair': {
      const notes=Object.fromEntries($$('[data-repair]').map(i=>[i.dataset.repair,i.value.trim()]));
      return submitted(await api(taskUrl(id)+'/repair',{bugIds:Object.keys(notes),note:$('#batchNote').value.trim(),notes}));
    }
    case 'add': return $('#folders').insertAdjacentHTML('beforeend',folderRow({vendor:vendors[0],path:''}));
    case 'remove': return button.closest('.folder').remove();
    case 'restart': return showDialog('安全重启本机管理服务',
      '<p>暂缓分配新任务，等当前局和修复写入结束，再加载新版本。维护暂停的批次会自动继续，手动暂停的任务不会恢复。</p>',
      btn('restartNow','安全重启','refresh','primary'));
    case 'restartNow': {
      data.maintenance=await api('/api/maintenance/restart',{});
      modal.close();
      if (route==='settings') maintenancePanel();
      toast('已请求安全重启，管理页将自动重连');
      return load(false);
    }
    case 'refresh': {
      const result=await api('/api/refresh',{});
      toast(result.message);
      if (button.isConnected) return load(false);
      return;
    }
    case 'savePerformance': return savePerformance();
    case 'saveLocalTesting': return saveLocalTesting();
    case 'save': {
      const profile=$('#profile');
      if (profile.disabled || !$('#watchdogMinutes').reportValidity()) return;
      const s=await api('/api/settings',readSettings());
      if (data.settings.profile===s.profile) data.settings=s;
      toast('已保存设置');
      if (!profile.isConnected || profile.value!==s.profile) return;
      settings(s);
      return load(false);
    }
  }
}
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-action]');
  if (!button) {
    if (event.target.closest('a')) {
      document.body.classList.remove('menu');
      modal.close();
    }
    return;
  }
  if (button.disabled) return;
  button.disabled=true;
  try { await act(button); }
  catch(error) { toast(error.message,true); }
  finally { button.disabled=button.dataset.action==='refresh' && data.source.updating; }
});
document.addEventListener('input',event=>{
  const input=event.target;
  const timing=input.id==='inspectionLimit' || input.id==='inspectionUnlimited'?$('#dialog .inspection-timing'):input.closest('.inspection-timing');
  if (timing) inspectionPreview(timing);
  if (input.matches('[data-note]')) bugNotes.set(input.dataset.note,input.value);
  if (input.dataset.filter) {
    filters[input.dataset.filter]=input.value;
    page=1;
    updateList();
  } else if (input.id==='pickSearch') {
    for (const el of $$('[data-pick]')) {
      el.parentElement.hidden=!el.parentElement.textContent.toLowerCase().includes(input.value.trim().toLowerCase());
    }
  }
});
document.addEventListener('change',async event=>{
  const input=event.target;
  if (input.matches('[data-pick]')) pickCount();
  if (input.id==='pageTest') $('#playLimits').disabled=!input.checked;
  if (input.id==='manualLimits') $('#manualFields').hidden=!input.checked;
  if (input.id==='inspectionUnlimited') $('#inspectionLimit').hidden=input.checked;
  if (input.id==='concurrency') $('#concurrencyHint').textContent=concurrencyHint(Number(input.value));
  if (input.name==='environment') {
    const retry=$('#dialog [data-action="retryNow"]');
    $('#environmentHint').textContent=environmentHint(input.value);
    $('#environmentCapacity').textContent=concurrencyHint(data.settings.concurrency,input.value);
    const submit=retry || $('#dialog [data-action="start"]');
    submit.innerHTML=icon(retry?'refresh':'run')+startLabel(input.value,!!retry);
    if (retry) return;
  }
  if (input.name==='launchEnvironment' || input.name==='environment') {
    launchEnvironment=input.value;
    for (const control of $$('[name="launchEnvironment"]')) control.checked=control.value===launchEnvironment;
    localStorage.setItem(envKey,launchEnvironment);
    if (route==='home') homeContent();
  }
  if (input.id==='model') {
    const m=models.find(item=>item.id===input.value);
    $('#effort').innerHTML=options(m?.efforts||[data.settings.effort],$('#effort').value);
  }
  if (input.id==='checkPage'||input.matches('[data-select]')) {
    const targets=input.id==='checkPage'?$$('[data-select]'):[input];
    for (const target of targets) {
      if (input.checked) selected.add(target.dataset.select);
      else selected.delete(target.dataset.select);
    }
    syncGameSelection(gameList());
  }
  if (input.dataset.report) {
    reportFilters[input.dataset.report]=input.value;
    page=1;
    showTask(detail);
  }
  if (input.id==='groupIssues') {
    issueGrouping=input.value;
    showTask(detail);
  }
  if (input.id==='allIssues' || input.matches('[data-issue]')) {
    const targets=input.id==='allIssues'?$$('[data-issue]:enabled'):[input];
    for (const box of targets) {
      if (input.checked) markedBugs.add(box.dataset.issue);
      else markedBugs.delete(box.dataset.issue);
    }
    syncSelection();
  }
  if (input.id==='profile') {
    input.disabled=true;
    try {
      const s=await api('/api/settings?profile='+encodeURIComponent(input.value));
      if (input.isConnected) settings(s);
    } catch(error) {
      if (!input.isConnected) return;
      input.value=data.settings.profile;
      toast(error.message,true);
    } finally { input.disabled=false; }
  }
});
function showPage() {
  if (route==='home') home();
  else if (route==='games') library();
  else if (route==='records') gameRecords();
  else if (route==='inspection') inspection();
  else if (route==='bug') bugList();
  else if (route==='settings') settings(data.settings);
  else taskList();
}
async function load(initial) {
  pendingLoad?.abort();
  const request=new AbortController();
  pendingLoad=request;
  const {signal}=request;
  try {
    const query=data?'?'+new URLSearchParams({version:data.version,catalogVersion:data.catalogVersion}):'';
    const state=await api('/api/state'+query,undefined,signal);
    if (signal.aborted) return;
    if (state.unchanged && !initial) {
      if (offline) {
        offline=false;
        frame();
      }
      return;
    }
    const needTask=route==='tasks' && slug && (!detail || state.tasks.find(t=>t.id===slug)?.updatedAt!==detail.updatedAt);
    const task=needTask?await api(taskUrl(slug),undefined,signal):null;
    if (signal.aborted) return;
    const previous=latest;
    const previousInspection=data?.inspection?.version;
    if (!state.unchanged) setData(state);
    offline=false;
    frame();
    if (task) {
      detail=task;
      showTask(task);
    } else if (detail) {
      if (state.games) showTask(detail);
    } else if (initial || route==='home') showPage();
    else if (route==='games') {
      if (state.games) library();
      else refreshGameResults(previous);
    } else if (route==='inspection') {
      if (!data.inspection || previousInspection===undefined) return inspection();
      inspectionStatus();
      if (previousInspection!==data.inspection.version) inspectionLogs(inspectionOffset);
    } else if (route==='settings') {
      refreshLocalTesting();
      maintenancePanel();
      const refresh=$('[data-action="refresh"]');
      refresh.disabled=data.source.updating;
      refresh.innerHTML=icon('refresh')+(data.settings.updateSource?'更新源码':'刷新索引');
    } else updateList();
  } catch(error) {
    if (signal.aborted) return;
    offline=true;
    if (data) frame();
    if (initial) redraw('content',empty('加载失败',error.message,'alert')+btn('reload','重试','refresh'));
  } finally {
    if (pendingLoad===request) pendingLoad=null;
  }
}
function start() {
  modal.close();
  document.body.classList.remove('menu');
  const parts=location.hash.slice(2).split('/');
  route=['games','records','tasks','bug','settings','inspection'].includes(parts[0])?parts[0]:'home';
  recordView=null;
  slug=decodeURIComponent(parts[1]||'');
  tab=parts[2]||'report';
  bodyKey='';
  page=1;
  issueGrouping='title';
  reportFilters={};
  markedBugs.clear();
  bugNotes.clear();
  for (const key in filters) filters[key]='';
  selected.clear();
  detail=null;
  window.scrollTo(0,0);
  const initial=!data || route==='settings' || (route==='tasks' && !!slug);
  if (initial) {
    redraw('content','<p class="empty" role="status">正在读取数据…</p>');
    redraw('actions','');
  } else {
    $('#content').lastMarkup=null;
    frame();
    showPage();
  }
  return load(initial);
}
async function poll() {
  if (route==='inspection' && !document.hidden) {
    const timing=$(modal.open?'#dialog .inspection-timing':'#inspectionStatus .inspection-timing');
    if (timing) inspectionPreview(timing);
  }
  const watching=data?.maintenance?.status==='draining' ||
    (route==='inspection' && ['running','stopping','waiting'].includes(data.inspection?.status));
  if (!pendingLoad && (!document.hidden || watching) && data && !modal.open && !$('#content [data-action="reload"]')) await load(false);
  setTimeout(poll,watching || (detail && active(detail)) ? 2200 : 5500);
}
$('#menu').innerHTML=icon('menu',22);
window.addEventListener('hashchange',start);
start().then(()=>setTimeout(poll,3000));
