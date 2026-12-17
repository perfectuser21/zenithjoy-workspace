import { syncTodo } from './todo.mjs'
import { createServer } from 'node:http'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const hash = value => createHash('sha256').update(value).digest('hex')
const pages = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']]
])
const transitions = {submit: ['open', 'submitted'], accept: ['submitted', 'accepted']}

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function field(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new RequestError(400, '请检查输入内容和长度')
  return value.trim()
}

async function bodyOf(req) {
  if (req.headers['x-workbench'] !== '1' || !/^application\/json(;|$)/i.test(req.headers['content-type'] || ''))
    throw new RequestError(403, '请求验证失败')
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 65536) throw new RequestError(413, '提交内容过长')
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString())
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError(400, '请求格式错误')
  return body
}

async function dingPost(url, data) {
  const response = await fetch(url, {
    method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify(data),
    signal: AbortSignal.timeout(8000), redirect:'error'
  })
  if (!response.ok) throw new RequestError(502, '钉钉认证服务异常')
  return response.json()
}

async function exchangeCode(code, env) {
  const token = await dingPost('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
    appKey: env.DING_APP_KEY, appSecret: env.DING_APP_SECRET
  })
  if (!token.accessToken) throw new RequestError(502, '请检查钉钉应用配置')
  // An internal app access token scopes the code exchange to its own organization.
  const user = await dingPost('https://oapi.dingtalk.com/topapi/v2/user/getuserinfo?access_token=' +
    encodeURIComponent(token.accessToken), {code})
  if (user.errcode !== 0 || !user.result?.userid) throw new RequestError(401, '钉钉登录失败，请重新打开应用')
  return {unionId:user.result.unionid, userId:user.result.userid, name:user.result.name, corpId:user.result.corp_id ?? env.DING_CORP_ID}
}

export function createWorkbench(env, directory, exchange = exchangeCode, transport = fetch) {
  const required = ['DING_APP_KEY','DING_APP_SECRET','DING_CORP_ID','DING_USER_ID']
  const real = required.some(key => key in env)
  if (real && !required.every(key => env[key]?.trim())) throw new Error('钉钉配置不完整，拒绝启动')
  const todoEnabled = Boolean(real && env.DING_TASK_URL)
  if (todoEnabled && new URL(env.DING_TASK_URL).protocol !== 'https:') throw Error('待办链接必须使用 HTTPS')
  const pilotCheckId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(env.DING_PILOT_CHECK_ID)
    ? env.DING_PILOT_CHECK_ID : undefined
  const sessions = new Map()
  const syncing = new Set()
  function view(task) {
    const {requestId, ...fields} = task
    if (task.sync === 'pending' && !syncing.has(task.id)) fields.sync = 'unknown'
    return {sync:'off', ...fields}
  }
  mkdirSync(directory, {recursive:true, mode:0o700})

  return createServer(async (req, res) => {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    function send(data, status = 200) {
      res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(data))
    }
    try {
      const path = req.url.split('?')[0]
      const get = req.method === 'GET'
      if (get && pages.has(path)) {
        const [file, type] = pages.get(path)
        const content = readFileSync(new URL(file, import.meta.url))
        res.writeHead(200, {'Content-Type':type+'; charset=utf-8'})
        return res.end(content)
      }
      if (!path.startsWith('/api/') || (!get && req.method !== 'POST')) return send({error:'未找到'},404)
      const body = get ? null : await bodyOf(req)
      const key = real ? 'ding_session' : 'demo_session'
      const existing = req.headers.cookie?.split(/;\s*/).find(item => item.startsWith(key+'='))?.slice(key.length+1)
      const ttl = real ? 8*3600 : 7*86400
      function setSession(id) {
        const secure = real || req.headers['x-forwarded-proto'] === 'https'
        res.setHeader('Set-Cookie', key+'='+id+'; HttpOnly; SameSite=Lax; Path=/; Max-Age='+ttl+(secure?'; Secure':''))
      }
      const session = sessions.get(existing)
      let name = session?.expires > Date.now() ? session.name : null
      let owner = 'ding:'+JSON.stringify([env.DING_CORP_ID, env.DING_USER_ID])
      if (!real) {
        let id = existing
        if (!/^[a-f0-9]{64}$/.test(id || '')) {
          id = randomBytes(32).toString('hex')
          setSession(id)
        }
        owner = 'demo:'+id
        name = '体验用户'
      }
      if (!get && path === '/api/login' && real) {
        const identity = await exchange(field(body.code, 2048), env)
        if (identity.corpId !== env.DING_CORP_ID || identity.userId !== env.DING_USER_ID)
          throw new RequestError(403, '当前账号不在测试范围内')
        const id = randomBytes(32).toString('hex')
        name = identity.name || '本人'
        for (const [sid, item] of sessions) if (item.expires <= Date.now()) sessions.delete(sid)
        sessions.delete(existing)
        sessions.set(id,{name, unionId:identity.unionId, expires:Date.now()+ttl*1000})
        setSession(id)
        return send({user:{name}})
      }
      if (get && path === '/api/session')
        return send({
          todoEnabled, mode:real?'ding':'demo', user:name?{name}:null,
          corpId:env.DING_CORP_ID||'', clientId:env.DING_APP_KEY||'',
          pilotCheckId:todoEnabled && name && session?.unionId?.trim() ? pilotCheckId : undefined
        })
      if (!name) return send({error:'请从钉钉打开工作台'},401)
      // One loopback process. Keep the read, transition and atomic replace synchronous.
      const file = join(directory, hash(owner)+'.json')
      let tasks = []
      try {
        tasks = JSON.parse(readFileSync(file,'utf8'))
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
      if (get && path === '/api/tasks') return send({tasks:tasks.map(view)})
      if (get) return send({error:'未找到'},404)
      let task
      let sync = false
      let create = false
      if (path === '/api/tasks') {
        const title = field(body.title, 200)
        const description = body.description?.trim?.() ? field(body.description, 5000) : ''
        const requestId = body.requestId
        if (todoEnabled || requestId !== undefined) {
          if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId))
            throw new RequestError(400,'创建请求缺少有效标识')
          const prior = tasks.find(t => t.requestId === requestId)
          if (prior) {
            if (prior.title !== title || prior.description !== description)
              throw new RequestError(409,'该请求已用于另一项任务')
            return send({task:view(prior)})
          }
        }
        sync = create = todoEnabled
        task = {id:randomUUID(),requestId,sync:'off',title,description,status:'open',result:'',createdAt:new Date().toISOString()}
        tasks.unshift(task)
      } else {
        const match = /^\/api\/tasks\/([a-f0-9-]+)\/(submit|accept|sync)$/.exec(path)
        task = match && tasks.find(item => item.id === match[1])
        if (!task) return send({error:'找不到任务'},404)
        if (syncing.has(task.id)) return send({error:'待办同步中，请稍后刷新'},409)
        if (match[2] === 'sync') {
          if (!todoEnabled || !['failed','unknown'].includes(view(task).sync))
            return send({error:'当前任务无法重新同步'},409)
          sync = true
          create = task.sync === 'failed' && task.status !== 'accepted'
          if (task.sync === 'failed' && task.status === 'accepted') return send({task:view(task)})
        } else {
          const [from, to] = transitions[match[2]]
          if (task.status !== from) return send({error:'任务状态已变更，请刷新'},409)
          if (to === 'submitted') task.result = field(body.result, 10000)
          task.status = to
          sync = todoEnabled && to === 'accepted' && !['off','failed'].includes(view(task).sync)
        }
      }
      function save() {
        writeFileSync(file+'.tmp', JSON.stringify(tasks), {mode:0o600})
        renameSync(file+'.tmp', file)
      }
      if (sync) task.sync = 'pending'
      save()
      if (sync) {
        syncing.add(task.id)
        try {
          const state = await syncTodo(task, env, session.unionId, transport, create)
          // Other tasks may have changed while DingTalk processed this one.
          tasks = JSON.parse(readFileSync(file,'utf8'))
          task = tasks.find(t => t.id === task.id)
          task.sync = state
          save()
        } finally {
          syncing.delete(task.id)
        }
      }
      return send({task:view(task)})
    } catch (err) {
      if (err instanceof RequestError) return send({error:err.message},err.status)
      if (err instanceof SyntaxError) return send({error:'数据格式错误'},400)
      return send({error:'服务异常，请稍后重试'},500)
    }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 8790)
  const directory = process.env.DING_DATA_DIR || join(homedir(),'.local','share','ding-workbench')
  createWorkbench(process.env,directory).listen(port,'127.0.0.1', () => console.log('http://127.0.0.1:'+port))
}
