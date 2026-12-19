import test from 'node:test'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withPage } from './session.mjs'

function fixture(t) {
  const profile = mkdtempSync(join(tmpdir(), 'page-'))
  t.after(() => rmSync(profile, { recursive: true }))
  writeFileSync(join(profile, 'DevToolsActivePort'), '9111\n/devtools/browser/test')
  const options = { profile, origin:'https://test.example', pathname:'/detail', plan:'123', account:'42' }
  const url = options.origin + '/detail?aavid=42&adId=123'
  const tabs = [url, url, url+'4', url.replace('test.', 'evil.')]
  const calls = []
  const browser = { URL, location:{href:url}, document:{body:{}}, stalled:false }
  t.mock.method(globalThis, 'fetch', async () => Response.json(tabs.map((url,i) => ({ type:'page', url, id:String(i).repeat(32) }))))
  const original = globalThis.WebSocket
  t.after(() => { globalThis.WebSocket = original })
  globalThis.WebSocket = class {
    constructor() { queueMicrotask(() => this.onopen()) }
    send(data) {
      const { id, method, params } = JSON.parse(data)
      calls.push({ method, params })
      if (method==='Runtime.evaluate' && browser.stalled) return
      let evaluated
      if (method==='Runtime.evaluate') {
        try {
          const value = runInNewContext(params.expression,browser)
          evaluated = {result:params.returnByValue ? {value} : {objectId:'row'}}
        } catch { evaluated = {exceptionDetails:{}} }
      }
      const result = {
        'Target.createTarget': { targetId:'own' },
        'Target.attachToTarget': { sessionId:'attached' },
        'Page.navigate': { frameId:'frame' },
        'Runtime.evaluate': evaluated,
        'Accessibility.getPartialAXTree': { nodes:[{nodeId:1}] },
        'Target.closeTarget': { success:true }
      }[method] || {}
      queueMicrotask(() => this.onmessage({data:JSON.stringify({id,result})}))
    }
    close() {}
  }
  return {options,calls,url,tabs,browser}
}

test('isolates the fresh tab, rejects competing clients, unlocks after failure', async t => {
  const {options,calls,url} = fixture(t)
  await assert.rejects(withPage(options, async page => {
    assert.equal(page.sourceCount, 2)
    await assert.rejects(withPage(options, assert.fail), /busy/)
    assert.equal(await page.run(()=>true), true)
    assert.deepEqual(await page.ax(()=>document.body), [{nodeId:1}])
    throw Error('operator stop')
  }), /operator stop/)
  assert.equal(calls.find(c=>c.method==='Page.navigate').params.url,url)
  assert.deepEqual(calls.at(-1),{method:'Target.closeTarget',params:{targetId:'own'}})
  await withPage(options, async () => {})
})

test('rejects partial IDs, foreign origins and conflicting source URLs before opening a tab', async t => {
  const {options,calls,url,tabs} = fixture(t)
  tabs.splice(0,2)
  await assert.rejects(withPage(options, assert.fail))
  tabs.push(url,url+'&account=456')
  await assert.rejects(withPage(options, assert.fail))
  assert.equal(calls.length,0)
})

test('guards against post-navigation changes in the same evaluation as the operation', async t => {
  const {options,browser,url,calls} = fixture(t)
  await withPage(options, async page => {
    assert.equal(await page.run((a,b)=>a+b, 1, 3),4)
    for (const next of [url+'&adId=123',url.replace('42','43'),url.replace('detail','other'),url.replace('test.', 'bad.')]) {
      browser.location.href=next
      await assert.rejects(page.run(()=>document.clicked=true))
      assert.equal(browser.document.clicked,undefined)
      await assert.rejects(page.ax(()=>document.body))
      await assert.rejects(page.screenshot({x:0,y:0,width:50,height:50}))
    }
  })
  assert.equal(calls.some(c=>c.method==='Page.captureScreenshot'),false)
})

test('times out on missing reply and closes only the owned tab', async t => {
  const {options,browser,calls} = fixture(t)
  browser.stalled=true
  await assert.rejects(withPage({...options,timeoutMs:20},assert.fail),/Runtime.evaluate failed/)
  assert.equal(calls.at(-1).method,'Target.closeTarget')
})

test('only an exact managed target may be attached, never navigated or closed',async t=>{
  const {options,calls}=fixture(t)
  await withPage({...options,managedTarget:'1'.repeat(32)},p=>assert.ok(p.managed))
  await assert.rejects(withPage({...options,managedTarget:'2'.repeat(32)},assert.fail),/target/)
  assert.deepEqual(calls.filter(c=>c.method.startsWith('Target.')||c.method==='Page.navigate').map(c=>c.method),['Target.attachToTarget'])
})
