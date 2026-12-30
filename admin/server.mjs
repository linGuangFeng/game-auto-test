import {Worker} from 'node:worker_threads'

// 启动入口保持 PID、环境和日志不变。只在本机请求维护时换用新服务线程。
let next, closing=false
let current=start(false)

function start(standby) {
  const service=new Worker(new URL('./service.mjs',import.meta.url),{workerData:standby})
  service.on('message',message=>{
    if(closing) return
    if(message==='prepare') next=start(true)
    else if(message==='ready') current.postMessage('handoff')
    else if(message.plan) {
      current=next
      next=null
      current.postMessage(message)
    }
  })
  service.on('error',error=>console.error('管理服务错误',error.message))
  service.on('exit',code=>{
    if(service===next) {
      next=null
      if(!closing) current.postMessage('failed')
    } else if(service===current) {
      next?.terminate()
      process.exitCode=code
    }
  })
  return service
}

function shutdown() {
  closing=true
  next?.terminate()
  current.postMessage('shutdown')
}
process.once('SIGTERM',shutdown)
process.once('SIGINT',shutdown)
