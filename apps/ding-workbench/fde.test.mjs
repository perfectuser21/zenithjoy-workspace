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
