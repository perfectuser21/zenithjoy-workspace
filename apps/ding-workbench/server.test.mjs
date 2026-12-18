import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createWorkbench } from './server.mjs'

async function start(t, env = {}, exchange, transport) {
  const dir = mkdtempSync(join(tmpdir(), 'ding-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const server = createWorkbench(env, dir, exchange, transport)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return async function request(path, cookie = '', data, status = 200, marker = '1') {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      headers: {cookie, 'content-type': 'application/json', 'x-workbench': marker},
      method: data ? 'POST' : 'GET', body: JSON.stringify(data)
    })
    assert.equal(response.status, status, path)
    const value = await response.json()
    if (status >= 400) assert.ok(value.error)
    return { ...value, cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
}

test('demo isolates task owners, validates transitions and persists results', async t => {
  const request = await start(t)
  const {cookie, mode} = await request('session')
  assert.equal(mode, 'demo')
  const other = (await request('session')).cookie
  await request('tasks', cookie, {title:'abc'}, 403, '')
  await request('tasks', cookie, {title:' '}, 400)
  await request('tasks', cookie, {title:'abc'})
  const {tasks: [task]} = await request('tasks', cookie)
  assert.equal(task.status, 'open')
  assert.equal(task.sync, "off")
  assert.deepEqual((await request('tasks', other)).tasks, [])
  const path = 'tasks/' + task.id
  await request(path+'/accept', cookie, {}, 409)
  await request(path+'/submit', other, {result:'a'}, 404)
  await request(path+'/submit', cookie, {result:'ok'})
  await request(path+'/accept', cookie, {})
  await request(path+'/submit', cookie, {result:'oops'}, 409)
  const {tasks: [accepted]} = await request('tasks', cookie)
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.result, 'ok')
})

test('DingTalk requires a complete config and the designated account', async t => {
  assert.throws(() => createWorkbench({DING_APP_KEY:'x'}))
  const env = {DING_APP_KEY:'a',DING_APP_SECRET:'b',DING_CORP_ID:'corp',DING_USER_ID:'owner'}
  const request = await start(t, env, async code => ({userId:code, name:'测试',corpId:'corp'}))
  assert.equal((await request('session')).user, null)
  await request('tasks', '', undefined, 401)
  await request('login', '', {code:'other'}, 403)
  const {cookie} = await request('login', '', {code:'owner'})
  assert.equal((await request('session', cookie)).user.name, '测试')
})

const pilot = {DING_TODO_MODE:'personal', DING_APP_KEY:'a', DING_APP_SECRET:'b', DING_USER_ID:'me', DING_CORP_ID:'co', DING_TASK_URL:'https://pilot.example/'}
const identity = async () => ({userId:'me',corpId:'co',unionId:'trusted'})
const item = {title:'跟进',requestId:'70cff668-98dd-4ec4-a1e7-04a3aefa5c11',unionId:'forged'}

test('native task is created once for the logged-in user and completed only after acceptance', async t => {
  const writes = []
  let remote
  const request = await start(t, pilot, identity, async (url, opts) => {
    if (url.endsWith('/accessToken')) return Response.json({accessToken:'test'})
    assert.equal(opts.headers['x-acs-dingtalk-access-token'],'test')
    const {pathname,search} = new URL(url)
    const root = '/v1.0/todo/users/trusted/tasks'
    if (opts.method === 'GET') {
      assert.equal(pathname,root+'/sources/'+remote.sourceId)
      return Response.json(remote)
    }
    writes.push(opts.method)
    assert.equal(search,'?operatorId=trusted')
    const body = JSON.parse(opts.body)
    if (opts.method === 'POST') {
      assert.equal(pathname,root)
      remote = {...body,id:'remote',done:false}
    } else {
      assert.equal(pathname,root+'/remote')
      assert.deepEqual(body,{done:true})
      remote.done = true
    }
    return Response.json(remote)
  })
  const {cookie} = await request('login','',{code:'ok'})
  assert.equal((await request('session',cookie)).todoEnabled,true)
  const {task} = await request('tasks',cookie,item)
  assert.equal(task.sync,'synced')
  assert.equal(remote.creatorId,'trusted')
  assert.deepEqual(remote.executorIds,['trusted'])
  assert.equal(remote.detailUrl.pcUrl,pilot.DING_TASK_URL+'?task='+task.id)
  assert.equal(remote.sourceId,task.id)
  assert.deepEqual((await request('tasks',cookie,item)).task,task)
  await request('tasks',cookie,{...item,title:'changed'},409)
  const path = 'tasks/'+task.id
  await request(path+'/submit',cookie,{result:'ok'})
  assert.deepEqual(writes,['POST'])
  assert.equal((await request(path+'/accept',cookie,{})).task.sync,'done')
  assert.deepEqual(writes,['POST','PUT'])
})

test('lost response never repeats a create on manual reconciliation', async t => {
  let writes = 0
  const request = await start(t,pilot,identity,async (url,opts) => {
    if (url.endsWith('/accessToken')) return Response.json({accessToken:'test'})
    if (opts.method === 'POST') writes++
    throw Error('timeout')
  })
  const {cookie} = await request('login','',{code:'ok'})
  const {task} = await request('tasks',cookie,item)
  assert.equal(task.sync,'unknown')
  await request('tasks/'+task.id+'/sync',cookie,{})
  assert.equal(writes,1)
})

test('simultaneous retries never send duplicate native tasks or overwrite later local changes', async t => {
  let begin, proceed
  const started = new Promise(resolve => { begin = resolve })
  const resume = new Promise(resolve => { proceed = resolve })
  const native = new Map()
  let writes = 0
  const request = await start(t,{...pilot,DING_AGENT_ID:'123'},identity,async (url,opts) => {
    if (url.endsWith('/accessToken')) return Response.json({accessToken:'test'})
    if (opts.method === 'GET') return Response.json(native.get(url.split('/').pop()))
    const body = JSON.parse(opts.body)
    writes++
    native.set(body.sourceId,{...body,id:String(writes),done:false})
    if (writes === 1) {
      begin()
      await resume
    }
    return Response.json(native.get(body.sourceId))
  })
  const {cookie} = await request('login','',{code:'ok'})
  const creating = request('tasks',cookie,item)
  await started
  const duplicate = await request('tasks',cookie,item)
  assert.equal(duplicate.task.sync,'pending')
  await request('tasks/'+duplicate.task.id+'/sync',cookie,{},409)
  const second = await request('tasks',cookie,{...item,requestId:randomUUID()})
  assert.equal(second.task.sync,'synced')
  proceed()
  const first = await creating
  assert.equal(first.task.id,duplicate.task.id)
  const deep = new URL(native.get(first.task.id).detailUrl.appUrl)
  assert.equal(deep.searchParams.get('app_id'),'0_123')
  assert.equal(deep.searchParams.get('redirect_url'),pilot.DING_TASK_URL+'?task='+first.task.id)
  assert.equal(writes,2)
  assert.deepEqual((await request('tasks',cookie)).tasks,[second.task,first.task])
})

test('pilot check ID is restricted to a signed-in native todo user with unionId', async t => {
  const id = randomUUID()
  const enabled = {...pilot,DING_PILOT_CHECK_ID:id}
  const demo = await start(t,{DING_PILOT_CHECK_ID:id})
  assert.equal('pilotCheckId' in await demo('session'),false)
  for (const [env, unionId, expected] of [
    [enabled,'trusted',id],
    [enabled,undefined,undefined],
    [enabled,' ',undefined],
    [pilot,'trusted',undefined],
    [{...enabled,DING_TASK_URL:''},'trusted',undefined],
    [{...enabled,DING_PILOT_CHECK_ID:'invalid'},'trusted',undefined]
  ]) {
    const request = await start(t,env,async () => ({...await identity(),unionId}))
    assert.equal('pilotCheckId' in await request('session'),false)
    const {cookie} = await request('login','',{code:'ok'})
    assert.equal((await request('session',cookie)).pilotCheckId,expected)
  }
})

test('预览服务不采用未经签发的会话标识',async t=>{
  const request=await start(t)
  const forged='demo_session='+'1'.repeat(64)
  const {cookie}=await request('session',forged)
  assert.ok(cookie && cookie!==forged)
})

test('单次内测下普通任务与表格任务只能在工作台保存',async t=>{
  let attempts=0
  const request=await start(t,{...pilot,DING_PILOT_CHECK_ID:randomUUID()},identity,async()=>{attempts++;throw Error()})
  const {cookie}=await request('login','',{code:'ok'})
  const {task}=await request('tasks',cookie,item)
  const extra=await request('tasks',cookie,{...item,kind:'task',owner:'负责人',due:'2026-12-31',criteria:'验收',requestId:randomUUID()})
  assert.equal(task.sync,'off')
  assert.equal(extra.task.sync,'off')
  assert.equal(attempts,0)
})

test('普通模式需显式开启派单，内测标识拒绝替换待办内容',async t=>{
  let calls=0
  const transport=async()=>{calls++; throw Error()}
  const id=randomUUID()
  for(const config of [{...pilot,DING_TODO_MODE:undefined},{...pilot,DING_PILOT_CHECK_ID:id}]){
    const request=await start(t,config,identity,transport)
    const {cookie}=await request('login','',{code:'ok'})
    assert.equal((await request('tasks',cookie,item)).task.sync,'off')
    if(config.DING_PILOT_CHECK_ID) await request('tasks',cookie,{...item,requestId:id},400)
  }
  assert.equal(calls,0)
})

test('核对已验收待办仅回读，不重发完成请求',async t=>{
  let remote,puts=0
  const request=await start(t,pilot,identity,async (url,opts)=>{
    if(url.endsWith('/accessToken')) return Response.json({accessToken:'test'})
    if(opts.method==='POST') remote={...JSON.parse(opts.body),id:'remote',done:false}
    if(opts.method==='PUT'){puts++;throw Error('模拟超时')}
    return Response.json(remote)
  })
  const {cookie}=await request('login','',{code:'ok'})
  const {task}=await request('tasks',cookie,item)
  const path='tasks/'+task.id
  await request(path+'/submit',cookie,{result:'ok'})
  assert.equal((await request(path+'/accept',cookie,{})).task.sync,'unknown')
  assert.equal((await request(path+'/sync',cookie,{})).task.sync,'unknown')
  assert.equal(puts,1)
  remote.done=true
  assert.equal((await request(path+'/sync',cookie,{})).task.sync,'done')
  assert.equal(puts,1)
})
