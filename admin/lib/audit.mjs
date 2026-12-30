import {ensure} from './runtime.mjs'
import {requiredChecks,stages} from '../../runner/catalog/checks.mjs'

// 外部样本不接受自由文本、原始回包或外部给出的 PASS。只按字段白名单生成报告。
const integer=n=>Number.isSafeInteger(n) && n>=0
const positive=n=>integer(n) && n>0
const ratio=n=>Number.isFinite(n) && n>=0
const checks={
  'LIVE-WALLET'({before,bet,award,tax,after,debits,settlements}) {
    ensure([before,award,tax,after,debits,settlements].every(integer) && positive(bet),'请核对钱包金额与扣派次数')
    return {ok:debits===1 && settlements===1 && BigInt(before)-BigInt(bet)+BigInt(award)-BigInt(tax)===BigInt(after),
      detail:'千分单位，期初 '+before+'，实扣 '+bet+'，派彩 '+award+'，税 '+tax+'，期末 '+after+'，扣款 '+debits+' 次，结算 '+settlements+' 次'}
  },
  'LIVE-LOG'({target,actual,logged,bound}) {
    ensure([target,actual,logged].every(ratio) && typeof bound==='boolean','请核对首次选奖倍率及绑定事实')
    return {ok:actual===logged && bound,detail:'目标倍率 '+target+'，实际倍率 '+actual+'，首次记录倍率 '+logged+'，绑定事实'+(bound?'一致':'不符')}
  },
  'LIVE-MQ'({bytes,gameResultBytes,allSiBytes,voteLogsBytes,consumed,restored}) {
    ensure(positive(bytes) && [gameResultBytes,allSiBytes,voteLogsBytes].every(integer) &&
      typeof consumed==='boolean' && typeof restored==='boolean','请核对 MQ 四项字节数与消费还原结果')
    return {ok:consumed && restored && bytes>=gameResultBytes+allSiBytes+voteLogsBytes,
      detail:'UTF-8 字节数，整条 '+bytes+'，gameResult '+gameResultBytes+'，allSi '+allSiBytes+'，voteLogs '+voteLogsBytes+
        '，真实消费'+(consumed?'已确认':'未确认')+'，还原'+(restored?'相符':'不符')}
  },
  'LIVE-COUNTRY'({countries,currencies,verified}) {
    ensure([countries,currencies].every(a=>Array.isArray(a) && a.length===3) && typeof verified==='boolean' &&
      countries.every(c=>typeof c==='string' && /^[A-Z]{2}\d{0,5}$/.test(c)) &&
      currencies.every(c=>typeof c==='string' && /^[A-Z]{3}$/.test(c)),'请核对三次国家、币种及商户配置验证结果')
    return {ok:verified && countries[0]!==countries[1] && countries[0]===countries[2] && currencies[0]===currencies[2],
      detail:countries.map((c,i)=>c+'/'+currencies[i]).join(' → ')+'，商户、档位和历史'+(verified?'相符':'未核实')}
  },
  'LIVE-POOL'({expected,scanned,errors,duplicates,hit}) {
    ensure(positive(expected) && [scanned,errors,duplicates].every(integer) && typeof hit==='boolean','请核对结果池扫描数量、异常、重复和实际命中')
    return {ok:expected===scanned && errors===0 && duplicates===0 && hit,
      detail:'应扫 '+expected+'，实扫 '+scanned+'，异常 '+errors+'，重复 '+duplicates+'，原 Handler 命中'+(hit?'已确认':'未确认')}
  }
}

export function importAudit(input,environment,ids) {
  if(input===undefined) return
  ensure(input?.environment===environment,'证据与本次测试环境不符')
  const {revision,observedAt,games=[]}=input
  ensure(typeof revision==='string' && /^r\d{1,15}$/.test(revision),'部署版本应为 SVN 修订号，例如 r1234')
  ensure(typeof observedAt==='string' && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:?\d\d)$/.test(observedAt) &&
    Date.parse(observedAt)<=Date.now(),'请核对部署证据的采集时间，须包含时区')
  ensure(Array.isArray(games),'证据的 games 应为数组')
  const samples={}
  for(const game of games) {
    const {gameId,checks:sample}=game||{}
    ensure(ids.includes(gameId) && !samples[gameId],'证据游戏不在本次范围内或重复')
    ensure(sample && typeof sample==='object' && !Array.isArray(sample),'请提供分款脱敏样本')
    samples[gameId]={}
    for(const [id,fields] of Object.entries(sample)) {
      ensure(Object.hasOwn(checks,id) && fields && typeof fields==='object','不支持该外部证据项')
      samples[gameId][id]=checks[id](fields)
    }
  }
  return {revision,observedAt:new Date(observedAt).toISOString(),samples}
}

export function auditRows(t,entry) {
  const {game,rules,probeIds}=entry
  const inputs=t.audit?.samples[game.id]
  const selected=new Set(probeIds??rules.flatMap(requiredChecks))
  return Object.entries(stages).filter(([id])=>selected.has(id)).map(([ruleId,title])=>{
    const sample=inputs?.[ruleId]
    const base={ruleId,title,group:'外部证据',expected:title,evidence:[]}
    if(!sample) return {...base,status:'UNTESTED',actual:'未核实，缺少该款对应的脱敏证据。'}
    if(t.audit.revision!==t.revision) return {...base,status:'BLOCKED',actual:'部署版本与分析源码不一致，未采信导入样本。'}
    return {...base,status:sample.ok?'PASS':'BLOCKED',actual:'导入样本 · '+sample.detail+(sample.ok?'':'，未核实，请复查原始证据'),
      evidence:[t.environment+' · '+t.revision+' · '+t.audit.observedAt+' · 外部脱敏样本']}
  })
}
