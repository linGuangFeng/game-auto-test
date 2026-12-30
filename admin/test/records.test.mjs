import test from 'node:test'
import assert from 'node:assert/strict'
import {formatRecord,recordQuery} from '../lib/records.mjs'

const local={environment:'local',playerId:'9007199254740993'}
const inner={environment:'innertest',playerCode:' 000abc '}
const record={id:'9007199254740995',createTime:'2026-12-30T13:30:28.123456'}

test('列表与详情都限定环境，player_id 和 player_code 必须二选一',()=>{
  for(const detail of [false,true]) {
    const base={environment:'local',field:'ext',record}
    for(const input of [{},{playerId:' ',playerCode:''},{playerId:'1',playerCode:'abc'}]) {
      assert.throws(()=>recordQuery({...base,...input},detail),/二选一/)
    }
    assert.throws(()=>recordQuery({...local,environment:'prod'},detail),/本地或线上内测/)
    assert.throws(()=>recordQuery({...local,playerId:'9223372036854775808'},detail),/player_id/)
    assert.throws(()=>recordQuery({...inner,gameId:'1.2'},detail),/游戏 ID/)
  }
})

test('单玩家可跨游戏翻页，保留长 ID、编号前导零和分表定位时间',()=>{
  assert.deepEqual(recordQuery({...local,gameId:''}),{playerId:local.playerId})
  assert.deepEqual(recordQuery({...inner,before:record,gameId:'7300042'}),
    {playerCode:'000abc',before:record,gameId:'7300042'})
  assert.throws(()=>recordQuery({...local,before:{id:'1'}}),/记录时间/)
})

test('详情只能按指定记录读取 ext 或 vote_logs',()=>{
  for(const field of ['ext','vote_logs']) {
    assert.deepEqual(recordQuery({...inner,field,record,gameId:'123'},true),
      {playerCode:'000abc',field,record,gameId:'123'})
  }
  assert.throws(()=>recordQuery({...local,field:'balance',record},true),/ext 或 vote_logs/)
  assert.throws(()=>recordQuery({...inner,field:'ext'},true),/记录时间/)
  assert.throws(()=>recordQuery({...local,field:'ext',record:{...record,id:'0'}},true),/记录 ID/)
})

test('还原 voteLogs 换行和附加余额，保留 JSON 数字精度和纯文本',()=>{
  const text='第一行\n第二行 <详情>'
  const value='{"voteLogs":"第一行\\n第二行 <详情>","otherBalance":{"startRealBalance":9007199254740993}}'
  const formatted=formatRecord(value,'vote_logs')
  assert.ok(formatted.startsWith(text+'\n\n'))
  assert.ok(formatted.includes('    "startRealBalance": 9007199254740993'))
  assert.equal(formatRecord(text,'vote_logs'),text)
  assert.equal(formatRecord(JSON.stringify({voteLogs:'[1,2]'}),'vote_logs'),'[\n  1,\n  2\n]')
  assert.equal(formatRecord('[{"sid":9007199254740993,"win":0.100}]','ext'),
    '[\n  {\n    "sid": 9007199254740993,\n    "win": 0.100\n  }\n]')
  assert.equal(formatRecord('{原始内容','ext'),'{原始内容')
  assert.equal(formatRecord(null,'ext'),'')
})
