import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { observe } from './observe.mjs'

const dates=['2026-12-13','2026-12-19']
const scope={account:'111',plan:'222',product:'333',dates}
function fixture(count=0) {
  const row=Array(32).fill('')
  row[1]='一键修复_001.mp4\n素材ID: 9999999999999999'
  row[2]='编辑\n删除'
  row[4]='审核不通过\n审核建议'+'\n一键修复'.repeat(count)
  row[5]='ID:333'
  const rect={x:8,y:15,width:100,height:32}
  const cells=row.map(innerText=>({
    innerText,getBoundingClientRect:()=>rect,contains:()=>true,
    querySelectorAll:()=>innerText.split('\n').map(label=>({
      innerText:label,children:[],closest:()=>null,getClientRects:()=>[rect]
    }))
  }))
  const doc={
    body:{innerText:'ID：111 ID：222 共 1 个视频'},
    querySelectorAll:s=>s.startsWith('[role=dialog]')?[]:s.startsWith('.account')?[{innerText:'ID：111'}]:
      s.startsWith('.oc-')?[{innerText:'ID：222'}]:s==='tr'?[{innerText:row.join('\n'),cells}]:dates.map(value=>({value})),
    querySelector:()=>({innerText:'1'}),elementFromPoint:()=>cells[4]
  }
  const ids=row.map((_,i)=>String(i))
  const nodes=[{role:{value:'row'},childIds:ids},...row.map((value,i)=>({
    nodeId:ids[i],role:{value:'cell'},name:{value}
  }))]
  const clips=[]
  const page={
    run:(fn,...args)=>vm.runInNewContext('('+fn+')(...args)',{
      document:doc,args,innerWidth:1000,innerHeight:700,scrollX:0,scrollY:0,
      getComputedStyle:()=>({visibility:'visible',opacity:'1'})
    }),
    ax:async()=>nodes,
    screenshot:async clip=>{clips.push(clip);return Buffer.from('snapshot')}
  }
  return {state:{page:1,total:1,rows:[row],dates},page,clips,cells,nodes}
}
test('ignores filenames, counts exact controls once and verifies AX row',async()=>{
  const {state,page,clips}=fixture()
  const {summary}=await observe(page,scope,state)
  assert.equal(summary.controls['一键修复'],0)
  assert.equal(summary.controls['审核建议'],1)
  assert.equal(summary.axCells,32)
  assert.equal(clips.length,0)
  assert.ok(!JSON.stringify(summary).includes('99999'))
})
test('duplicate controls are ambiguous, single-cell evidence only',async()=>{
  const {state,page,clips}=fixture(2)
  const {summary}=await observe(page,scope,state)
  assert.equal(summary.ambiguous,1)
  assert.equal(summary.controls['一键修复'],0)
  assert.equal(clips.length,1)
  assert.equal(clips[0].width,100)
})
test('rejects DOM or AX identity drift without a screenshot',async()=>{
  const {state,page,clips,cells,nodes}=fixture()
  nodes[2].name.value='素材ID: 8888888888888888'
  await assert.rejects(observe(page,scope,state))
  cells[1].innerText='素材ID: 7777777777777777'
  await assert.rejects(observe(page,scope,state))
  assert.equal(clips.length,0)
})
test('missing AX requests review and only a bounded image',async()=>{
  const {state,page,clips}=fixture()
  page.ax=async()=>[]
  assert.equal((await observe(page,scope,state)).summary.review,true)
  assert.equal(clips.length,1)
})
