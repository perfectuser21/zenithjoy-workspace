import test from 'node:test'
import assert from 'node:assert/strict'
import {createWorkbench} from './server.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
test('员工提交、退回、整改、人工验收与审批分开',async t=>{
  const dir=mkdtempSync(tmpdir()+'/fde-')
  const server=createWorkbench({},dir)
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>{server.close();rmSync(dir,{recursive:true})})
  let cookie=''
  async function call(path,data,status=200){
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{method:data?'POST':'GET',headers:{cookie,'content-type':'application/json','x-workbench':'1'},body:JSON.stringify(data)})
    cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie
    assert.equal(r.status,status,path)
    return r.json()
  }
  const {draft}=await call('extract',{text:'明天由小李完成盘点，提交门店、批号与库存。'})
  assert.ok(draft.title)
  const {task}=await call('tasks',{...draft,kind:'task'})
  const p='tasks/'+task.id+'/'
  await call(p+'accept',{},409)
  await call(p+'progress',{note:'盘点中'})
  const first=await call(p+'submit',{result:'门店 A'})
  assert.ok(first.task.review.missing.length)
  await call(p+'reject',{note:'补充批号'})
  const second=await call(p+'submit',{result:'门店 A 批号 X 库存 50'})
  assert.equal(second.task.history.filter(e=>e.review).length,2)
  assert.equal((await call(p+'accept',{})).task.status,'accepted')
  const a=await call('approvals',{title:'加班',result:'申请加班 3 小时'})
  assert.ok(a.task.review.basis.length)
  assert.equal((await call('tasks/'+a.task.id+'/accept',{})).task.status,'accepted')
  cookie=''
  assert.equal((await call('tasks')).tasks.length,0)
})

test('表格仅提供给已授权本人，不能用于匿名预览',async t=>{
  const dir=mkdtempSync(tmpdir()+'/fde-')
  t.after(()=>rmSync(dir,{recursive:true}))
  const table={load:async()=>[],save:async()=>{}}
  assert.throws(()=>createWorkbench({},dir,undefined,undefined,table),/本人/)
  const env={DING_APP_KEY:'key',DING_APP_SECRET:'secret',DING_USER_ID:'me',DING_CORP_ID:'org'}
  const rows=new Map()
  table.load=async()=>structuredClone([...rows.values()])
  table.save=async row=>rows.set(row.id,structuredClone(row))
  const server=createWorkbench(env,dir,async()=>({corpId:'org',userId:'me'}),undefined,table)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>server.close())
  const base='http://127.0.0.1:'+server.address().port+'/api/'
  const headers={'x-workbench':'1','content-type':'application/json','x-fde':'1'}
  const post=(path,data)=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(data)})
  assert.equal((await post('approvals',{})).status,401)
  headers.cookie=(await post('login',{code:'test'})).headers.get('set-cookie').split(';')[0]
  const r=await post('approvals',{title:'加班',result:'盘点'})
  assert.equal(r.status,200)
  assert.equal(rows.size,1)
  const {tasks}=await (await fetch(base+'tasks',{headers})).json()
  assert.equal(tasks[0].status,'submitted')
  assert.equal((await post('tasks/'+tasks[0].id+'/accept',{})).status,200)
  assert.equal(rows.get(tasks[0].id).status,'accepted')
})

test('有业务编号的表格行缺少有效快照时停止处理',async ()=>{
  const {decodeRecord}=await import('./table.mjs')
  const keys={'业务编号':'id','操作记录':'raw'}
  assert.deepEqual(decodeRecord(keys,{cells:{}}),[])
  for (const raw of ['', '修改后无法解析', 'FDE1:{}']) {
    assert.throws(()=>decodeRecord(keys,{cells:{id:'123',raw}}))
  }
})
