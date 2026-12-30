// 同一款的同一种网络错误按资源指纹归并。仅凭标题、文件名或请求总数不能归并。
function resourceKey(row) {
  if(row.ruleId!=='PAGE-RESOURCE' || row.status!=='FAIL') return
  const errors=row.evidence.filter(s=>s.includes(' · ') && !/^(?:local|innertest) · /.test(s))
  if(!errors.length || !errors.every(s=>/ #[a-f0-9]{12}$/.test(s))) return
  const keys=errors.map(s=>s.slice(s.indexOf(' · ')+3))
  return JSON.stringify([row.gameId,...new Set(keys.sort())])
}

export function mergeResources(rows) {
  const seen=new Map(), result=[]
  for(const row of rows) {
    const key=resourceKey(row)
    if(!key) { result.push(row);continue }
    const old=seen.get(key)
    if(!old) {
      const copy={...row}
      seen.set(key,copy)
      result.push(copy)
      continue
    }
    old.occurrences=(old.occurrences||1)+(row.occurrences||1)
    for(const field of ['evidence','screenshots']) old[field]=[...new Set([...(old[field]||[]),...(row[field]||[])])]
    old.actual=[...new Set([old.actual,row.actual])].join('\n')
  }
  return result
}

// 已有规则问题明确引用了这条资源失败时，给它补上原始网络证据，避免再派一个探针问题。
// 多个异常、同名不同路径、无明确引用和已有派单的记录均保留。
export function distinctIssues(bugs) {
  const result=bugs.filter(b=>b.ruleId!=='PAGE-RESOURCE')
  const seen=new Map()
  for(const b of bugs) {
    if(b.ruleId!=='PAGE-RESOURCE') continue
    const key=resourceKey({...b,status:'FAIL'})
    if(!key || b.repairTaskId) { result.push(b);continue }
    const errors=JSON.parse(key).slice(1)
    const match=errors.length===1 && errors[0].match(/(HTTP \d{3}) ([\w.-]+) #[a-f0-9]{12}$/)
    const owner=match && result.filter(other=>{
      if(other.gameId!==b.gameId || other.ruleId==='PAGE-RESOURCE' ||
          !other.evidence.some(s=>/^PAGE-RESOURCE(?:#\d+)? · FAIL · /.test(s))) return false
      const text=other.title+' '+other.detail
      return text.includes(match[1]) && text.includes(match[2])
    })
    if(!seen.has(key) && owner?.length===1 && !bugs.some(other=>other!==b && other.gameId===b.gameId &&
        other.ruleId==='PAGE-RESOURCE' && other.evidence.some(s=>s.includes(match[2])) &&
        resourceKey({...other,status:'FAIL'})!==key)) {
      seen.set(key,result.indexOf(owner[0]))
    }
    if(!seen.has(key)) {
      seen.set(key,result.length)
      result.push(b)
    } else {
      const i=seen.get(key)
      result[i]={...result[i],evidence:[...new Set([...result[i].evidence,...b.evidence])]}
    }
  }
  return result
}
