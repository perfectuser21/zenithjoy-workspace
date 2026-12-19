import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collect } from './index.mjs'

const input = '{"account":"1122334455","plan":"3344556677","product":"1234567"}'
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'observer-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {
    dir, withPage:async(opts,work)=>work({sourceCount:2}),
    capture:async(page,scope,onPage)=>{ await onPage({page:1,rows:[['sensitive']]}); return [['sensitive']] },
    observe:async()=>({summary:{rows:1,page:1,axCells:32},image:Buffer.from('screen')})
  }
}
function receipt(dir) {
  const file = join(dir,readdirSync(dir)[0],'receipt.json')
  assert.equal(statSync(file).mode&0o777,0o600)
  const text = readFileSync(file,'utf8')
  assert.doesNotMatch(text,/sensitive|1122334455/)
  return JSON.parse(text)
}
test('isolates evidence from raw records',async t=>{
  const deps=fixture(t)
  assert.deepEqual(await collect(input,deps),[['sensitive']])
  assert.equal(receipt(deps.dir).total,1)
})
test('failure writes only redacted stage and does not release partial rows',async t=>{
  const deps=fixture(t)
  deps.observe=async()=>{throw Error('sensitive')}
  await assert.rejects(collect(input,deps),/observe/)
  assert.equal(receipt(deps.dir).stage,'observe')
})
test('empty inventory cannot overwrite the last known snapshot',async t=>{
  const deps=fixture(t)
  deps.capture=async()=>[]
  await assert.rejects(collect(input,deps),/validate/)
  assert.equal(receipt(deps.dir).ok,false)
})
test('rejects an existing shared evidence directory before opening the browser',async t=>{
  const deps=fixture(t)
  chmodSync(deps.dir,0o755)
  await assert.rejects(collect(input,deps),/private/)
  assert.deepEqual(readdirSync(deps.dir),[])
})
