import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createWorkbench } from './server.mjs'

async function start(t, env = {}, exchange) {
  const dir = mkdtempSync(join(tmpdir(), 'ding-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const server = createWorkbench(env, dir, exchange)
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
