import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {collect} from './index.mjs'
import {capture} from './capture.mjs'
import {observe} from './observe.mjs'
import {header} from './tests/header.mjs'

const scope={account:'1000000000000001',plan:'2000000000000002',product:'3000000000000003'}
const id='4000000000000004'

// Substitute only the browser transport. Execute the same serialized functions as CDP.
function fixture(t,{buttons=0,wrongPlan=false,wrongAX=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'observer-offline-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const clicks=[],axTargets=[],clips=[]
  const box={x:0,y:0,width:80,height:20}
  const element=innerText=>({
    innerText,offsetWidth:80,offsetHeight:20,children:[],
    closest:()=>null,contains:()=>false,click:()=>clicks.push(innerText),
    getClientRects:()=>[box],getBoundingClientRect:()=>box
  })
  const tableRow=values=>({
    ...element(values.join('\n')),
    cells:values.map(value=>({
      ...element(value),contains:node=>node===hit,
      querySelectorAll:()=>value.split('\n').map(element)
    }))
  })
  const values=Array(32).fill('-')
  values[1]='一键修复_000.mp4\n素材ID: '+id
  values[2]='编辑\n删除'
  values[4]='审核不通过\n审核建议'+'\n一键修复'.repeat(buttons)
  values[5]='ID:'+scope.product
  const hit=element('一键修复')
  const row=tableRow(values)
  const nodes={
    '.account-info-box .shop-name':[element('ID:'+scope.account)],
    '.oc-promotion-key-info-bar-text-con':[element('ID:'+(wrongPlan?scope.product:scope.plan))],
    '*':[element('素材'),element('确认投放'),element('删除')],
    'input[placeholder*=日期]':[-6,0].map(offset=>({
      ...element(''),value:new Date(Date.now()+28800000+86400000*offset).toISOString().slice(0,10)
    })),
    tr:[tableRow(header.split('|')),row]
  }
  const document={
    body:{innerText:'保障历史 投放状态：投放中 添加视频 共 1 个视频 ID:'+scope.plan},
    querySelectorAll:s=>nodes[s]||[],querySelector:s=>nodes[s]?.[0],elementFromPoint:()=>hit
  }
  const run=(fn,...args)=>runInNewContext('('+fn+')(...args)',{
    args,document,innerWidth:800,innerHeight:600,scrollX:0,scrollY:0,
    getComputedStyle:()=>({visibility:'visible',opacity:'1'})
  })
  const page={run,sourceCount:1,ax(fn,key){
    axTargets.push(key)
    const target=run(fn,key)
    assert.equal(target,row)
    const cells=target.cells.map(({innerText},i)=>({
      nodeId:String(i),role:{value:'cell'},
      name:{value:wrongAX&&i===1?'素材ID: 5000000000000005':innerText}
    }))
    return [{role:{value:'row'},childIds:cells.map(c=>c.nodeId)},...cells]
  },screenshot(clip){clips.push(clip);return Buffer.from('local crop')}}
  return {clicks,axTargets,clips,values,
    execute:()=>collect(JSON.stringify(scope),{dir,withPage:(_,work)=>work(page),capture,observe}),
    receipt:()=>JSON.parse(readFileSync(join(dir,readdirSync(dir)[0],'receipt.json')))
  }
}

for(const buttons of [0,1,2]){
  test('collect distinguishes filename from '+buttons+' matching review controls',async t=>{
    const f=fixture(t,{buttons})
    const rows=await f.execute()
    assert.deepEqual([...rows[0]],f.values)
    assert.deepEqual(f.clicks,['素材'])
    assert.deepEqual(f.axTargets,[id])
    const receipt=f.receipt()
    assert.ok(receipt.ok)
    assert.equal(receipt.total,1)
    const [summary]=receipt.pages
    assert.equal(summary.axCells,32)
    assert.equal(summary.controls['一键修复'],buttons===1?1:0)
    assert.equal(summary.controls['删除'],1)
    assert.equal(summary.review,buttons===2)
    assert.equal(f.clips.length,buttons===2?1:0)
    assert.ok(!JSON.stringify(receipt).includes(id))
  })
}
test('collect refuses wrong plan even with matching ID in body before any click',async t=>{
  const f=fixture(t,{wrongPlan:true})
  await assert.rejects(f.execute(),/failed at capture/)
  assert.equal(f.receipt().reason,'scope_changed')
  assert.deepEqual(f.clicks,[])
  assert.deepEqual(f.axTargets,[])
})
test('collect rejects conflicting AX material identity before publishing or saving a crop',async t=>{
  const f=fixture(t,{buttons:2,wrongAX:true})
  await assert.rejects(f.execute(),/failed at observe/)
  assert.deepEqual(f.clicks,['素材'])
  assert.deepEqual(f.axTargets,[id])
  assert.deepEqual(f.clips,[])
  assert.equal(f.receipt().ok,false)
  assert.deepEqual(f.receipt().pages,[])
})
