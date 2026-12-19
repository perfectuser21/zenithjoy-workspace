import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as wait } from 'node:timers/promises'

// This function also runs inside the page in the same evaluation as the action.
function matches(href, { origin, pathname, plan, account }) {
  const url = new URL(href)
  const one = (key, value) => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key) === value
  return !url.username && !url.password && url.origin === origin && url.pathname === pathname &&
    one('adId', plan) && one('aavid', account)
}

async function connect(profile, scope, timeout) {
  let port, path, tabs
  try {
    ;[port, path] = readFileSync(join(profile,'DevToolsActivePort'),'utf8').trim().split(/\r?\n/)
    if (!/^\d{1,5}$/.test(port) || !/^\/devtools\/browser\/[\w-]+$/.test(path)) throw Error()
    const response = await fetch('http://127.0.0.1:'+port+'/json/list', {
      signal: AbortSignal.timeout(timeout), redirect:'error'
    })
    tabs = (await response.json()).filter(t => t.type === 'page' && matches(t.url,scope))
  } catch { throw Error('browser unavailable') }
  if (!tabs.length || new Set(tabs.map(t=>t.url)).size !== 1) throw Error('missing or ambiguous plan tab')
  const ws = new WebSocket('ws://127.0.0.1:'+port+path)
  const pending = new Map()
  let seq = 0
  const disconnect = () => {
    for (const cb of pending.values()) cb(null)
    ws.close()
  }
  ws.onmessage = e => {
    try {
      const msg = JSON.parse(e.data)
      pending.get(msg.id)?.(msg)
    } catch { disconnect() }
  }
  await new Promise((resolve,reject)=>{
    const timer = setTimeout(fail,timeout)
    function fail() {
      clearTimeout(timer)
      disconnect()
      reject(Error('browser connection failed'))
    }
    ws.onerror = fail
    ws.onopen = () => {
      clearTimeout(timer)
      ws.onerror = disconnect
      ws.onclose = () => { for (const cb of pending.values()) cb(null) }
      resolve()
    }
  })
  function send(method, params={}, sessionId) {
    return new Promise((resolve,reject) => {
      const id = ++seq
      const timer = setTimeout(()=>done(null), timeout)
      function done(msg) {
        clearTimeout(timer)
        pending.delete(id)
        if (!msg?.result) reject(Error(method+' failed'))
        else resolve(msg.result)
      }
      pending.set(id,done)
      try { ws.send(JSON.stringify({id,method,params,sessionId})) }
      catch { done(null) }
    })
  }
  return {send,disconnect,tabs}
}

async function visit({send,tabs}, scope, timeout, callback) {
  const managed = scope.managedTarget !== undefined
  if (managed && (!/^[A-F0-9]{32}$/.test(scope.managedTarget) ||
      tabs.filter(t=>t.id===scope.managedTarget).length!==1)) throw Error('missing managed target')
  const {targetId} = managed ? {targetId:scope.managedTarget} : await send('Target.createTarget',{url:'about:blank',background:true})
  if (!targetId) throw Error('missing target')
  try {
    const {sessionId} = await send('Target.attachToTarget',{targetId,flatten:true})
    if (!sessionId) throw Error('missing session')
    const call = (method,params)=>send(method,params,sessionId)
    const nav = managed ? {} : await call('Page.navigate',{url:tabs[0].url})
    if (nav.errorText || nav.isDownload) throw Error('plan navigation failed')
    const check = '(' + matches.toString() + ')(location.href,' + JSON.stringify(scope) + ')'
    const until = Date.now()+timeout
    while (true) {
      const r = await call('Runtime.evaluate',{expression:check,returnByValue:true})
      if (r.result?.value===true) break
      if (Date.now()>=until) throw Error('plan not ready')
      await wait(200)
    }
    async function evaluate(fn,args,returnByValue) {
      const expression = '(()=>{if (!'+check+') throw Error(); return ('+fn.toString()+')(...'+JSON.stringify(args)+')})()'
      const r = await call('Runtime.evaluate',{expression,returnByValue,awaitPromise:true})
      if (r.exceptionDetails || !r.result) throw Error('page changed or evaluation failed')
      return r.result
    }
    const page = {
      managed,sourceCount:tabs.length,
      async run(fn,...args) { return (await evaluate(fn,args,true)).value },
      async ax(fn,...args) {
        const {objectId} = await evaluate(fn,args,false)
        if (!objectId) throw Error('missing AX target')
        try {
          const {nodes} = await call('Accessibility.getPartialAXTree',{objectId,fetchRelatives:true})
          if (!Array.isArray(nodes)) throw Error('invalid AX tree')
          return nodes
        } finally { await call('Runtime.releaseObject',{objectId}) }
      },
      async screenshot(clip) {
        if (![clip?.x,clip?.y,clip?.width,clip?.height].every(Number.isFinite) ||
            clip.x<0 || clip.y<0 || clip.width<=0 || clip.height<=0) throw Error('invalid clip')
        await page.run(()=>true)
        const {data} = await call('Page.captureScreenshot',{format:'png',clip:{...clip,scale:1}})
        await page.run(()=>true)
        return Buffer.from(data,'base64')
      }
    }
    return await callback(page)
  } finally {
    if (!managed) await send('Target.closeTarget',{targetId})
  }
}

export async function withPage({profile,origin,pathname,plan,account,managedTarget,timeoutMs=45000},callback) {
  const scope={origin,pathname,plan,account,managedTarget}
  if (typeof origin!=='string' || !origin.startsWith('https://') || !pathname ||
      !plan || !account) throw Error('invalid scope')
  // The OS releases the SQLite file lock when its owner exits, even on SIGKILL.
  const lock = new DatabaseSync(join(profile,'.web-observer.sqlite'))
  try {
    try { lock.exec('BEGIN EXCLUSIVE') } catch { throw Error('profile busy') }
    const session = await connect(profile,scope,timeoutMs)
    try { return await visit(session,scope,timeoutMs,callback) }
    finally { session.disconnect() }
  } finally { lock.close() }
}
