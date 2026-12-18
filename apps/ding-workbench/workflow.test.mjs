import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {createDesk} from './workflow.mjs'

function fixture(t,review=async (_,result)=>({engine:'测试',basis:['批号'],missing:result.includes('批号')?[]:['批号'],advice:'人工确认'})){
  const directory=mkdtempSync(join(tmpdir(),'desk-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  let time=Date.parse('2026-12-17T13:00:00Z')
  const restart=()=>createDesk({directory,review,ai:true,now:()=>time})
  const desk=restart()
  const call=(body=null,user='boss',org='org')=>desk.request(org,user,body)
  const create={action:'create',requestId:randomUUID(),title:'季度盘点',owner:'林悦',due:'2026-12-20',criteria:'提交批号'}
  return {call,desk,restart,create,advance:n=>{time+=n*3600000}}
}
const as=user=>({action:'switch',user})
const get=(state,id)=>state.items.find(i=>i.id===id)
const mutate=(item,action,extra={})=>({id:item.id,version:item.version,action,...extra})

test('同一组织多会话共用任务，岗位隔离，催办、缺项整改与人工验收可追溯',async t=>{
  const {call,create,restart}=fixture(t)
  const initial=await call()
  assert.equal((await call({action:'seed'})).items.length,initial.items.length)
  const task=(await call(create)).items[0]
  assert.equal(task.dept,'东城店')
  assert.equal((await call(null,'boss','other')).items.some(x=>x.id===task.id),false)
  const other=await call(as('陈晨'),'other')
  assert.ok(!get(other,task.id))
  assert.ok(other.items.every(x=>x.owner==='陈晨'))
  assert.ok(other.notices.every(x=>x.to==='陈晨'))
  await assert.rejects(call(mutate(task,'submit',{result:'冒领'}),'other'),{status:403})
  const reminded=get(await call(mutate(task,'remind',{note:'请加快'})),task.id)
  const worker=await call(as('林悦'),'worker')
  const notice=worker.notices.find(x=>x.text.includes('请加快'))
  assert.ok(notice && !notice.read)
  assert.equal((await call({action:'read',noticeId:notice.id},'worker')).notices.find(n=>n.id===notice.id).read,true)
  await assert.rejects(call({action:'read',noticeId:notice.id},'other'),{status:403})
  const act=async(...args)=>get(await call(mutate(...args),'worker'),task.id)
  const progress=await act(reminded,'progress',{note:'等库管核对',blocker:'账实不符',progress:60})
  const first=await act(progress,'submit',{result:'库存 12'})
  assert.equal(first.status,'submitted')
  assert.deepEqual(first.review.missing,['批号'])
  await assert.rejects(act(first,'accept'),{status:403})
  await assert.rejects(call(mutate(first,'reject',{note:''})),{status:400})
  const returned=get(await call(mutate(first,'reject',{note:'请补批号'})),task.id)
  const second=await act(returned,'submit',{result:'库存 12 批号 TEST'})
  assert.deepEqual(second.review.missing,[])
  await assert.rejects(call(mutate(first,'accept')),{status:409})
  await call(mutate(second,'accept'))
  const saved=get(await restart().request('org','new',null),task.id)
  assert.equal(saved.status,'accepted')
  assert.equal(saved.history.filter(h=>h.review).length,2)
  await assert.rejects(act(saved,'submit',{result:'重开'}),{status:409})
})

test('双击审批只调用一次模型，重启不重复建单，伪造角色无效',async t=>{
  let count=0
  const {call,restart}=fixture(t,async item=>{
    count++
    assert.equal(item.approvalType,'loss')
    return {engine:'测试',basis:['模拟批次'],missing:[],advice:'交主管'}
  })
  const input={action:'apply',title:'批次复核',approvalType:'loss',result:'TEST-081',requestId:randomUUID()}
  await assert.rejects(call(input),{status:403})
  await call(as('林悦'))
  await assert.rejects(call({...input,action:'create',role:'manager'}),{status:403})
  const [a,b]=await Promise.all([call(input),call(input)])
  assert.equal(a.items[0].id,b.items[0].id)
  const next=restart()
  await next.request('org','worker',as('林悦'))
  assert.equal((await next.request('org','worker',input)).items[0].id,a.items[0].id)
  assert.equal(count,1)
  await assert.rejects(call({...input,result:'修改'}),{status:409})
})

test('跨上海零点自动提醒，48 小时无反馈、今日到期、逾期与重启去重',async t=>{
  const {call,create,advance,desk,restart}=fixture(t)
  const {id}=(await call(create)).items[0]
  const messages=async d=>(await d.request('org','boss',null)).notices.filter(n=>n.itemId===id)
  advance(48)
  await desk.tick()
  assert.match((await messages(desk))[0].text,/未反馈/)
  advance(3)
  await desk.tick()
  assert.match((await messages(desk))[0].text,/今日到期/)
  advance(24)
  await desk.tick()
  assert.match((await messages(desk))[0].text,/逾期/)
  const next=restart()
  await next.tick()
  assert.equal((await messages(next)).length,3)
})

test('100% 进度不可结案，预审失败保留原单，重复提交只产生一条成功事件',async t=>{
  let calls=0
  const {call,create}=fixture(t,async ()=>{
    if (++calls===1) throw Object.assign(new Error('模型超时'),{status:503})
    return {basis:['核验批号'],missing:[],advice:'请人工复核',engine:'测试'}
  })
  const task=(await call(create)).items[0]
  await call(as('林悦'),'worker')
  const completed=get(await call(mutate(task,'progress',{progress:100,note:'已清点'}),'worker'),task.id)
  assert.equal(completed.status,'open')
  await assert.rejects(call(mutate(completed,'accept')),{status:409})
  const submit=mutate(completed,'submit',{result:'批号 TEST-2'})
  await assert.rejects(call(submit,'worker'),{status:503})
  assert.deepEqual(get(await call(),task.id),completed)
  const results=await Promise.allSettled([call(submit,'worker'),call(submit,'worker')])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(results.find(r=>r.status==='rejected').reason.status,409)
  assert.equal(calls,2)
  const saved=get(await call(),task.id)
  assert.equal(saved.status,'submitted')
  assert.equal(saved.history.filter(h=>h.review).length,1)
})
