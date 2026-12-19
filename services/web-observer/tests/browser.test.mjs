import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright'

const cli=fileURLToPath(new URL('../index.mjs',import.meta.url))
const scope={account:'1000000000000001',plan:'2000000000000002',product:'3000000000000003'}
const header='|视频|操作|素材类型|审核状态|商品信息|标签|创建时间|整体展示次数|整体点击次数|整体点击率|整体转化率|整体消耗(元)|整体成交订单数|整体成交金额(元)|整体支付ROI|整体成交订单成本(元)|用户实际支付金额(元)|整体千次展现费用(元)|整体点击单价(元)|智能优惠券金额(元)|电商平台补贴金额(元)|综合成本(元)|1小时净成交综合营销ROI|1小时净成交单均综合成本(元)|预估达人佣金(元)|1小时净成交ROI|1小时净成交金额(元)|1小时净成交订单数|1小时净成交单均成本(元)|1小时净成交金额结算率|1小时内退款率'
const url='https://qianchuan.jinritemai.com/uni-prom/detail?aavid='+scope.account+'&adId='+scope.plan

// Drive the real CLI in a separate process. No credentials or outbound requests.
async function browser(t){
  const cwd=mkdtempSync(join(tmpdir(),'observer-browser-'))
  const context=await chromium.launchPersistentContext(join(cwd,'browser'),{
    executablePath:process.env.OBSERVER_CHROME||undefined,args:['--remote-debugging-port=0'],
    serviceWorkers:'block',viewport:{width:1440,height:900}
  })
  t.after(async()=>{await context.close();rmSync(cwd,{recursive:true,force:true})})
  const requests=[]
  await context.route('**/*',route=>{
    const r=route.request()
    requests.push([r.method(),r.url()])
    if(r.url()!==url)return route.abort()
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><body></body>'})
  })
  const page=context.pages()[0]
  await page.goto(url)
  const session=await context.newCDPSession(page)
  const {targetInfo}=await session.send('Target.getTargetInfo')
  await page.evaluate(({scope,header})=>{
    const day=n=>new Date(Date.now()+28800000+n*86400000).toISOString().slice(0,10)
    document.body.innerHTML=`<div class="account-info-box"><div class="shop-name">ID：${scope.account}</div></div>
      <div class="oc-promotion-key-info-bar-text-con">ID：${scope.plan}</div>
      投放状态：投放中 <button>添加视频</button><button>确认投放</button> 共 101 个视频
      <input placeholder="日期" value="${day(-6)}"><input placeholder="日期" value="${day(0)}">
      <ul class="ovui-page-turner"><li>1</li><li>2</li></ul>
      <table style="white-space:nowrap"><thead><tr>${header.split('|').map(s=>'<th>'+s+'</th>').join('')}</tr></thead><tbody></tbody></table>`
    window.log=[]
    window.draw=n=>{
      document.querySelectorAll('li').forEach(el=>el.className=Number(el.innerText)===n?'ovui-page-turner__item--active':'')
      document.querySelector('tbody').innerHTML=Array.from({length:n===1?100:1},(_,i)=>{
        const id=4000000000000000+(n-1)*100+i
        const cells=Array(32).fill('-')
        cells[1]='一键修复.mp4<br>素材ID: '+id
        cells[2]='<button>删除</button><button>编辑</button><button>编辑</button>'
        cells[4]='审核通过'
        cells[5]='ID:'+scope.product
        return '<tr>'+cells.map(s=>'<td>'+s+'</td>').join('')+'</tr>'
      }).join('')
    }
    window.draw(1)
    document.addEventListener('click',e=>{
      window.log.push(e.target.innerText)
      if(e.target.tagName!=='LI')return
      const n=Number(e.target.innerText)
      const update=()=>{
        window.draw(n)
        if(window.drift)document.querySelector('.shop-name').innerText='ID：9999999999999999'
      }
      if(window.hold)window.release=update
      else setTimeout(update,100)
    })
  },{scope,header})
  function run(){
    const child=spawn(process.execPath,[cli],{cwd,stdio:'pipe'})
    let out='',err=''
    child.stdout.on('data',s=>out+=s)
    child.stderr.on('data',s=>err+=s)
    t.after(()=>{if(child.exitCode===null)child.kill()})
    child.stdin.end(JSON.stringify({...scope,managedTarget:targetInfo.targetId}))
    return new Promise((resolve,reject)=>{
      child.on('error',reject)
      child.on('close',code=>resolve({code,out,err}))
    })
  }
  const evidence=()=>readdirSync(join(cwd,'web-evidence')).map(name=>{
    const dir=join(cwd,'web-evidence',name)
    const receipt=JSON.parse(readFileSync(join(dir,'receipt.json')))
    assert.doesNotMatch(JSON.stringify(receipt),/1000000000000001|一键修复\.mp4/)
    const png=readdirSync(dir).filter(f=>f.endsWith('.png')).map(f=>readFileSync(join(dir,f)))
    return {receipt,png}
  })
  return {page,run,evidence,requests}
}

test('CLI owns the profile exclusively, checks each page and never clicks an ad control', {timeout:20000},async t=>{
  const {page,run,evidence,requests}=await browser(t)
  await page.evaluate(()=>window.hold=true)
  const first=run()
  await page.waitForFunction(()=>window.log.length>0)
  const competing=await run()
  assert.equal(competing.code,1)
  assert.equal(competing.out,'')
  assert.match(competing.err,/failed at session/)
  await page.evaluate(()=>{window.hold=false;window.release()})
  const result=await first
  assert.equal(result.code,0,result.err)
  assert.equal(JSON.parse(result.out).length,101)
  assert.equal(new Set(JSON.parse(result.out).map(row=>row[1])).size,101)
  assert.deepEqual(await page.evaluate(()=>window.log),['2','1','2','1'])
  const {receipt,png}=evidence().find(x=>x.receipt.ok)
  assert.deepEqual(receipt.pages.map(p=>[p.rows,p.axCells,p.controls['一键修复'],p.review]),[[100,32,0,true],[1,32,0,true]])
  assert.equal(png.length,1)
  const width=png[0].readUInt32BE(16)
  const height=png[0].readUInt32BE(20)
  assert.ok(width>0 && width<=480 && height>0 && height<=240)
  assert.equal(receipt.pages.filter(p=>p.image).length,1)
  assert.deepEqual(requests,[['GET',url]])
})

test('identity drift after a click stops before the next click and publishes nothing', {timeout:12000},async t=>{
  const {page,run,evidence}=await browser(t)
  await page.evaluate(()=>window.drift=true)
  const result=await run()
  assert.equal(result.code,1)
  assert.equal(result.out,'')
  assert.deepEqual(await page.evaluate(()=>window.log),['2'])
  assert.equal(evidence()[0].receipt.reason,'scope_changed')
  assert.deepEqual(evidence()[0].png,[])
})

test('a pending confirmation blocks all clicks, including the first navigation', {timeout:12000},async t=>{
  const {page,run,evidence,requests}=await browser(t)
  await page.evaluate(()=>document.body.insertAdjacentHTML('afterbegin','<div role="dialog"><button>确定</button></div>'))
  const result=await run()
  assert.equal(result.code,1)
  assert.equal(result.out,'')
  assert.deepEqual(await page.evaluate(()=>window.log),[])
  assert.equal(evidence()[0].receipt.reason,'dialog_open')
  assert.deepEqual(evidence()[0].png,[])
  assert.deepEqual(requests,[['GET',url]])
})
