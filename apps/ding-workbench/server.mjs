import {createDesk} from './workflow.mjs'
import {policies,batches,reviewApproval} from './policy.mjs'
import {meeting,briefing,report} from './secretary.mjs'
import {inspect,extract,readPhoto} from './review.mjs'
import { syncTodo } from './todo.mjs'
import { createServer } from 'node:http'
import { randomUUID, randomBytes, createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const hash = value => createHash('sha256').update(value).digest('hex')
const pages = new Map([
  ['/desk', ['desk.html','text/html']],
  ['/desk.js', ['desk.js','text/javascript']],
  ['/desk.css', ['desk.css','text/css']],
  ['/fde', ['fde.html','text/html']],
  ['/fde.css', ['fde.css','text/css']],
  ['/fde.js', ['fde.js','text/javascript']],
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

async function bodyOf(req,limit) {
  if (req.headers['x-workbench'] !== '1' || !/^application\/json(;|$)/i.test(req.headers['content-type'] || ''))
    throw new RequestError(403, '请求验证失败')
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new RequestError(413, '提交内容过长')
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

export function createWorkbench(env, directory, exchange = exchangeCode, transport = fetch, table) {
  const required = ['DING_APP_KEY','DING_APP_SECRET','DING_CORP_ID','DING_USER_ID']
  const real = required.some(key => key in env)
  if (real && !required.every(key => env[key]?.trim())) throw new Error('钉钉配置不完整，拒绝启动')
  if (table && !real) throw Error("表格只允许本人登录使用")
  let locked=false
  const todoEnabled = Boolean(real && env.DING_TASK_URL)
  if (todoEnabled && new URL(env.DING_TASK_URL).protocol !== 'https:') throw Error('待办链接必须使用 HTTPS')
  const pilotCheckId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(env.DING_PILOT_CHECK_ID)
    ? env.DING_PILOT_CHECK_ID : undefined
  const pilotOnly=todoEnabled && (Boolean(env.DING_PILOT_CHECK_ID) || env.DING_TODO_MODE!=='personal')
  const sessions = new Map()
  const syncing = new Set()
  const busy = new Set()
  function view(task) {
    const {requestId, ...fields} = task
    if (task.sync === 'pending' && !syncing.has(task.id)) fields.sync = 'unknown'
    return {sync:'off', ...fields}
  }
  mkdirSync(directory, {recursive:true, mode:0o700})

  const desk=createDesk({directory,ai:Boolean(env.FDE_QWEN_KEY),
    review:(item,result)=>item.kind==='approval'
      ? reviewApproval(env,item,result)
      : inspect(env,item,result)})
  const server=createServer(async (req, res) => {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Content-Type-Options','nosniff')
    function send(data, status = 200) {
      res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(data))
    }
    let holdsLock=false, modelOwner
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
      const body = get ? null : await bodyOf(req,path==="/api/desk"?1000000:65536)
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
      let deskSession=existing
      if (!real) {
        let id = existing
        if (!session || session.expires<=Date.now()) {
          id = randomBytes(32).toString('hex')
          for (const [sid, item] of sessions) if (item.expires <= Date.now()) sessions.delete(sid)
          sessions.set(id,{expires:Date.now()+ttl*1000})
          setSession(id)
        }
        deskSession=id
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
          pilotOnly,table:Boolean(name && table),ai:Boolean(env.FDE_QWEN_KEY && name), todoEnabled, mode:real?'ding':'demo', user:name?{name}:null,
          corpId:env.DING_CORP_ID||'', clientId:env.DING_APP_KEY||'',
          pilotCheckId:todoEnabled && name && session?.unionId?.trim() ? pilotCheckId : undefined
        })
      if (!name) return send({error:'请从钉钉打开工作台'},401)
      if (path==='/api/desk') {
        if (body?.action==='policies') return send({policies,batches})
        const assistant=['extract','report','photo'].includes(body?.action)
        let state
        try {
          state=await desk.request(owner,deskSession,assistant?null:body)
        } catch (err) {
          if ([400,403,409,503].includes(err.status)) throw new RequestError(err.status,err.message)
          throw err
        }
        if (assistant) {
          const photo=body.action==='photo'
          if (state.role!==(photo?'employee':'manager')) return send({error:'当前角色无权操作'},403)
          if (busy.has(owner)) return send({error:'正在处理上一条指令'},409)
          modelOwner=owner
          busy.add(owner)
          if (photo) {
            const b=body.jpeg
            if(typeof b!=='string'||!b.startsWith('/9j/')||/[^A-Za-z0-9+/=]/.test(b)||Buffer.from(b,'base64').subarray(-2).toString('hex')!=='ffd9')
              return send({error:'请使用有效的 JPEG 图片'},400)
            if(env.FDE_QWEN_KEY) try{return send(await readPhoto(env.FDE_QWEN_KEY,b))}catch{}
            return send({error:'图片识别不可用，请手动输入或导入文本'},503)
          }
          if (body.action==='extract') return send(await meeting(env,state.people,field(body.text,5000)))
          if (!['day','week'].includes(body.period)) return send({error:'请选择日报或周报'},400)
          return send(await report(env,state.items,body.period))
        }
        if (state.role==='manager') state.briefing=briefing(state.items)
        return send(state)
      }
      const sheet = table && req.headers['x-fde']==='1' && path!=='/api/extract'
      if (sheet) {
        if (locked) return send({error:'正在同步表格，请稍后刷新'},409)
        holdsLock=locked=true
      }
      if (!get && busy.has(owner)) return send({error:'正在处理，请稍后刷新'},409)
      if (!get && (path==='/api/approvals' || path==='/api/extract' || path.endsWith('/submit'))) {
        modelOwner=owner
        busy.add(owner)
      }
      const file = join(directory, hash(owner)+'.json')
      let tasks = []
      try {
        tasks = sheet ? await table.load() : JSON.parse(readFileSync(file,'utf8'))
      } catch (err) {
        if (sheet || err.code !== 'ENOENT') throw err
      }
      if (table) tasks=tasks.filter(t=>Boolean(t.kind)===Boolean(sheet))
      if (get && path === '/api/tasks') return send({tasks:tasks.map(view)})
      if (get) return send({error:'未找到'},404)
      if (path === '/api/extract') return send({draft:await extract(env,field(body.text,5000))})
      const approval = path === '/api/approvals'
      let task
      let sync = false
      let create = false
      if (approval || path === '/api/tasks') {
        const title = field(body.title, 200)
        const description = body.description?.trim?.() ? field(body.description, 5000) : ''
        const kind = approval ? 'approval' : body.kind === 'task' ? 'task' : undefined
        if (table && Boolean(kind)!==Boolean(sheet)) throw new RequestError(400,'请使用对应的工作台入口')
        const details = kind === 'task' ? {
          owner:field(body.owner,100), criteria:field(body.criteria,3000), due:field(body.due,10)
        } : {}
        if (details.due && (!/^\d{4}-\d{2}-\d{2}$/.test(details.due) ||
          !Number.isFinite(Date.parse(details.due)) || new Date(details.due).toISOString().slice(0,10)!==details.due))
          throw new RequestError(400,'请确认截止日期')
        const result = approval ? field(body.result,10000) : ''
        const requestId = body.requestId
        if (todoEnabled || requestId !== undefined) {
          if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId))
            throw new RequestError(400,'创建请求缺少有效标识')
          const prior = tasks.find(t => t.requestId === requestId)
          if (prior) {
            if (prior.title !== title || prior.description !== description || prior.kind !== kind ||
                (approval && prior.history[0].note !== result) || Object.keys(details).some(k=>prior[k]!==details[k]))
              throw new RequestError(409,'该请求已用于另一项任务')
            return send({task:view(prior)})
          }
        }
        if (pilotCheckId && requestId===pilotCheckId &&
            (kind || title!=='【AI 工作台内测】验证待办创建与验收' ||
             description!=='仅本人测试，验收后自动关闭钉钉待办。'))
          throw new RequestError(400,'内测待办内容与授权不符')
        if (sheet && table.full) throw new RequestError(409,'试点表已满，已有记录仍可处理，请先归档')
        const allowed = !pilotOnly || (!kind && pilotCheckId && requestId===pilotCheckId)
        sync = create = Boolean(todoEnabled && !approval && allowed)
        task = {id:randomUUID(),requestId,sync:'off',title,description,status:'open',result:'',createdAt:new Date().toISOString()}
        if (kind) {
          Object.assign(task,details,{kind,history:[]})
          if (approval) await submit(result)
          else record('确认下达', task.criteria)
        }
        tasks.unshift(task)
      } else {
        const match = /^\/api\/tasks\/([a-f0-9-]+)\/(submit|accept|sync|reject|progress)$/.exec(path)
        task = match && tasks.find(item => item.id === match[1])
        if (!task) return send({error:'找不到任务'},404)
        if (syncing.has(task.id)) return send({error:'待办同步中，请稍后刷新'},409)
        if (match[2] === 'sync') {
          if (pilotOnly && (task.kind || !pilotCheckId || task.requestId!==pilotCheckId) && task.sync==='failed')
            return send({error:'单人试点仅允许核对已有待办'},409)
          if (!todoEnabled || !['failed','unknown'].includes(view(task).sync))
            return send({error:'当前任务无法重新同步'},409)
          sync = true
          create = task.sync === 'failed' && task.status !== 'accepted'
          if (task.sync === 'failed' && task.status === 'accepted') return send({task:view(task)})
        } else if (task.kind) {
          const action=match[2]
          const working=['open','returned'].includes(task.status)
          if (working && action==='progress') record('反馈进度', field(body.note,2000))
          else if (working && action==='submit') await submit(field(body.result,10000))
          else if (task.status==='submitted' && action==='reject') {
            record('退回整改',field(body.note,2000))
            task.status='returned'
          } else if (task.status==='submitted' && action==='accept') {
            record('人工通过', task.kind==='approval'?'审批通过':'验收通过')
            task.status='accepted'
            sync=todoEnabled && !['off','failed'].includes(view(task).sync)
          } else return send({error:'当前阶段不允许此操作'},409)
        } else {
          if (!(match[2] in transitions)) return send({error:'不支持此操作'},409)
          const [from, to] = transitions[match[2]]
          if (task.status !== from) return send({error:'任务状态已变更，请刷新'},409)
          if (to === 'submitted') task.result = field(body.result, 10000)
          task.status = to
          sync = todoEnabled && to === 'accepted' && !['off','failed'].includes(view(task).sync)
        }
      }
      function record(action,note,review) {
        task.history.push({at:new Date().toISOString(),action,note,review})
      }
      async function submit(result) {
        const review=await inspect(env,task,result)
        // A native Todo callback may have updated the store during model inference.
        if (!sheet) {
          try { tasks=JSON.parse(readFileSync(file,'utf8')) }
          catch (err) { if (err.code!=='ENOENT') throw err }
        }
        const latest=tasks.find(t=>t.id===task.id)
        if (latest && (latest.status!==task.status || latest.history?.length!==task.history.length))
          throw new RequestError(409,'预审期间任务有变动，请刷新')
        task=latest || task
        Object.assign(task,{status:'submitted',result,review})
        record('提交预审',result,review)
      }
      function save() {
        writeFileSync(file+'.tmp', JSON.stringify(tasks), {mode:0o600})
        renameSync(file+'.tmp', file)
      }
      if (sync) task.sync = 'pending'
      if (sheet) await table.save(task)
      else save()
      if (sync) {
        syncing.add(task.id)
        try {
          const state = await syncTodo(task, env, session.unionId, transport, create, path.endsWith('/accept'))
          // Other tasks may have changed while DingTalk processed this one.
          if (!sheet) {
            tasks = JSON.parse(readFileSync(file,'utf8'))
            task = tasks.find(t => t.id === task.id)
          }
          task.sync = state
          if (sheet) await table.save(task)
          else save()
        } finally {
          syncing.delete(task.id)
        }
      }
      return send({task:view(task)})
    } catch (err) {
      if (err instanceof RequestError) return send({error:err.message},err.status)
      if (err instanceof SyntaxError) return send({error:'数据格式错误'},400)
      return send({error:'服务异常，请稍后重试'},500)
    } finally {
      if (modelOwner) busy.delete(modelOwner)
      if (holdsLock) locked=false
    }
  })
  const timer=setInterval(()=>desk.tick().catch(()=>console.error('工作台提醒检查失败，请核对数据目录')),60000)
  timer.unref()
  server.once('close',()=>clearInterval(timer))
  return server
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 8790)
  const directory = process.env.DING_DATA_DIR || join(homedir(),'.local','share','ding-workbench')
  createWorkbench(process.env,directory).listen(port,'127.0.0.1', () => console.log('http://127.0.0.1:'+port))
}
