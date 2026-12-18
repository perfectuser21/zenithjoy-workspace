import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {createWorkbench} from './server.mjs'

async function client(t,env={}) {
  const dir=mkdtempSync(tmpdir()+'/desk-e2e-')
  const server=createWorkbench(env,dir)
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{ server.close();rmSync(dir,{recursive:true,force:true}) })
  let cookie=''
  return async function api(data,status=200,path='/api/desk') {
    const r=await fetch('http://127.0.0.1:'+server.address().port+path,{
      method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,
      headers:{cookie,'x-workbench':'1','content-type':'application/json'}
    })
    cookie=r.headers.get('set-cookie')?.split(';')[0] || cookie
    const out=await r.text()
    assert.equal(r.status,status,out.slice(0,150))
    return r.headers.get('content-type').includes('json')?JSON.parse(out):out
  }
}

test('主管提取多条指令，员工交付，退回重提，最终验收与报告',async t=>{
  const api=await client(t)
  const initial=await api()
  assert.equal(initial.role,'manager')
  assert.ok(initial.briefing && initial.items.length)
  const {drafts}=await api({action:'extract',text:'林悦明天盘点，提交门店、批号、库存。\n陈晨后天复查，提交报告。'})
  assert.deepEqual(drafts.map(d=>d.owner),['林悦','陈晨'])
  assert.equal((await api()).items.length,initial.items.length)
  const title='验收回归 '+randomUUID().slice(0,6)
  const create={action:'create',title,owner:'林悦',criteria:'门店、批号、库存',due:'2030-01-20',requestId:randomUUID()}
  let state=await api(create)
  const task=s=>s.items.find(i=>i.title===title)
  assert.ok(task(state))
  const act=(action,more={})=>api({action,id:task(state).id,version:task(state).version,...more})
  state=await act('remind',{note:'请及时核对批号'})
  state=await api({action:'switch',user:'林悦'})
  assert.ok(state.items.every(i=>i.owner==='林悦'))
  assert.ok(state.notices.some(n=>n.itemId===task(state).id))
  await api({action:'report',period:'week'},403)
  await api({action:'extract',text:'布置任务'},403)
  state=await act('progress',{progress:55,blocker:'等待库房回复',note:'核对库存'})
  state=await act('submit',{result:'东城店库存 120'})
  assert.ok(task(state).review.missing.length)
  state=await api({action:'switch',user:'徐总'})
  state=await act('reject',{note:'补批号'})
  state=await api({action:'switch',user:'林悦'})
  state=await act('submit',{result:'门店东城店，批号 TEST-081，库存 120'})
  state=await api({action:'switch',user:'徐总'})
  state=await act('accept',{note:'已核实'})
  assert.equal(task(await api()).status,'accepted')
  assert.ok((await api({action:'report',period:'day'})).report)
  assert.ok((await api({action:'policies'})).batches.some(b=>b.batch==='TEST-081'))
  assert.equal((await api(null,200,'/api/tasks')).tasks.length,0)
})

test('真实入口无本人登录不可读取演示或调用模型',async t=>{
  const api=await client(t,{DING_APP_KEY:'test',DING_APP_SECRET:'test',DING_CORP_ID:'org',DING_USER_ID:'owner'})
  await api(null,401)
  await api({action:'report',period:'day'},401)
})

test('图片转录仅员工能发起，拒绝非法文件，未配置模型时不伪造结果',async t=>{
  const api=await client(t)
  const photo=x=>({action:'photo',jpeg:x})
  await api(photo('bad'),403)
  await api({action:'switch',user:'林悦'})
  await api(photo('bad'),400)
  await api(photo('/9j/2Q=='),503)
})
