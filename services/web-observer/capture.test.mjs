import vm from 'node:vm'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {capture} from './capture.mjs'

const scope = {account:'1111111111111111', plan:'2222222222222222', product:'3333333333333333', dates:['2026-12-13','2026-12-19']}
function row(i) {
  const cells = Array(32).fill('')
  cells[1] = '片段.mp4\n素材ID: '+ String(1000000000000000+i)
  cells[4] = '审核通过'
  cells[5] = 'ID:'+scope.product
  return cells
}
function fixture(rows) {
  let index = 1
  const calls = []
  return {calls, async run(fn, s, action, arg) {
    assert.deepEqual(s, scope)
    calls.push(action)
    if (action === 'jump') index = arg
    if (action === 'read') return {total:rows.length,page:index,dates:s.dates,rows:rows.slice((index-1)*100,index*100)}
    if (action === 'size' || action === 'calendar') return 'ready'
    return true
  }}
}
test('captures all pages, awaiting verification before advancing', async () => {
  const rows = Array.from({length:101}, (_,i)=>row(i))
  const tab = fixture(rows)
  const pages = []
  const result = await capture(tab,scope,async s=>{
    await Promise.resolve()
    assert.equal(tab.calls.includes('jump'),s.page===2)
    pages.push(s.page)
  })
  assert.deepEqual(pages,[1,2])
  assert.deepEqual(result,rows)
})
test('bad identity, duplicate, malformed or wrong product never reach consumer', async () => {
  const foreign = row(2)
  foreign[5] += '1'
  for (const rows of [[row(1),row(1)], [foreign], [row(1).slice(0,31)]]) {
    await assert.rejects(capture(fixture(rows),scope,()=>assert.fail()), /素材/)
  }
})
test('consumer veto stops pagination',async()=>{
  const tab = fixture(Array.from({length:101},(_,i)=>row(i)))
  await assert.rejects(capture(tab,scope,()=>{throw Error('AX')}),/AX/)
  assert.ok(!tab.calls.includes('jump'))
})
test('ambiguous navigation aborts without another action', async () => {
  let count = 0
  const page = {run:async (fn,...args)=>{
    count++
    const tab = () => ({innerText:'素材',offsetWidth:80,offsetHeight:25,contains:()=>false,
      closest:()=>null, click:()=>assert.fail('must not click')})
    const document = {
      body:{innerText:'投放状态：投放中 保障历史 ID：'+scope.account+' ID：'+scope.plan},
      querySelectorAll:s=>s==='*' ? [tab(),tab()] :
        s.startsWith('.account') ? [{...tab(),innerText:'ID：'+scope.account}] :
        s.startsWith('.oc-') ? [{...tab(),innerText:document.body.innerText.split(' ').at(-1)}] : []
    }
    const evaluate = () => vm.runInNewContext('('+fn+')(...args)',{document,args,getComputedStyle:()=>({visibility:'visible'})})
    const value = evaluate()
    document.body.innerText+='1'
    assert.equal(evaluate(),'scope_changed')
    return value
  }}
  await assert.rejects(capture(page,scope,()=>assert.fail()), /不唯一/)
  assert.equal(count,1)
})

test('managed tab refreshes through pagination and returns to page one',async()=>{
  const rows=Array.from({length:106},(_,i)=>row(i))
  const tab={...fixture(rows),managed:true}
  assert.deepEqual(await capture(tab,scope,async()=>{}),rows)
  assert.deepEqual(tab.calls,['read','jump','read','jump','read','jump','read','jump','read'])
  const wrong={...fixture([row(1)]),managed:true}
  await assert.rejects(capture(wrong,scope,assert.fail),/专用页/)
  assert.deepEqual(wrong.calls,['read'])
})

test('managed empty error page only accepts a confirmed refresh, never an empty list',async()=>{
  const tab={managed:true,run:async(fn,s,action)=>{
    if(action==='read')return false
    assert.equal(action,'retry')
    return 'ambiguous'
  }}
  await assert.rejects(capture(tab,scope,assert.fail),/不唯一/)
})
test('impossible calendar dates fail before contacting the page',async()=>{
  await assert.rejects(capture({run:assert.fail},{...scope,dates:['2026-02-30','2026-03-01']},assert.fail),/无效/)
})

test('a product or material ID elsewhere cannot replace the account field',async()=>{
  const page={run:async(fn,...args)=>{
    const document={body:{innerText:'投放状态：投放中 保障历史 ID：'+scope.account+' ID：'+scope.plan},
      querySelectorAll:s=>s==='*'?[{innerText:'素材',offsetWidth:1,offsetHeight:1,closest:()=>null,click:assert.fail}]:[]}
    const result=vm.runInNewContext('('+fn+')(...args)',{document,args,getComputedStyle:()=>({visibility:'visible'})})
    assert.equal(result,false)
    throw Error('blocked')
  }}
  await assert.rejects(capture(page,scope,assert.fail),/blocked/)
})
test('rejects a changed managed page even when its first row and count match',async()=>{
  const rows=Array.from({length:106},(_,i)=>row(i))
  const tab=fixture(rows)
  tab.managed=true
  await assert.rejects(capture(tab,scope,s=>{if(s.page===2)rows[8]=row(900)}),/变化/)
})
