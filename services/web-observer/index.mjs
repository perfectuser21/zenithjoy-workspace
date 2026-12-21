import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withPage } from './session.mjs'
import { capture } from './capture.mjs'
import { observe } from './observe.mjs'

const day = offset => new Date(Date.now()+28800000+86400000*offset).toISOString().slice(0,10)

export async function collect(input, deps={dir:'web-evidence',withPage,capture,observe}) {
  mkdirSync(deps.dir,{recursive:true,mode:0o700})
  const dir = lstatSync(deps.dir)
  if (!dir.isDirectory() || dir.uid!==process.getuid() || (dir.mode&0o077)) throw Error("private evidence directory required")
  const run = mkdtempSync(join(deps.dir,Date.now()+'-'))
  const receipt = {timestamp:new Date().toISOString(),stage:'scope',pages:[],sourceCount:0,total:0,ok:false}
  try {
    const {account,plan,product,focusId,managedTarget} = JSON.parse(input)
    const scope={account,plan,product,focusId}
    if (![account,plan,product,...(focusId===undefined?[]:[focusId])].every(x=>typeof x==='string' && /^\d+$/.test(x))) throw Error()
    receipt.scopeHash=createHash('sha256').update(JSON.stringify(scope)).digest('hex')
    scope.dates=[day(-6),day(0)]
    receipt.dates=scope.dates
    receipt.stage='session'
    const rows=await deps.withPage({
      profile:'browser',origin:'https://qianchuan.jinritemai.com',
      pathname:'/uni-prom/detail',account,plan,managedTarget,timeoutMs:45000
    },async page=>{
      receipt.sourceCount=page.sourceCount
      receipt.managed=!!page.managed
      receipt.stage='capture'
      return deps.capture(page,scope,async state=>{
        receipt.stage='observe'
        const {summary,image}=await deps.observe(page,scope,state,!receipt.pages.some(p=>p.image))
        if (image) {
          const file='page-'+(receipt.pages.length+1)+'.png'
          writeFileSync(join(run,file),image,{flag:'wx',mode:0o600})
          summary.image=file
        }
        receipt.pages.push(summary)
        receipt.stage='capture'
      })
    })
    receipt.stage='validate'
    if (!rows.length || day(0)!==scope.dates[1] ||
        rows.length!==receipt.pages.reduce((n,p)=>n+p.rows,0)) throw Error()
    receipt.total=rows.length
    receipt.ok=true
    receipt.stage='complete'
    return rows
  } catch (error) {
    if (['scope_changed','dialog_open','ambiguous','timeout'].includes(error?.code)) receipt.reason=error.code
    throw Error('observer failed at '+receipt.stage)
  } finally {
    const tmp=join(run,'receipt.tmp')
    writeFileSync(tmp,JSON.stringify(receipt),{mode:0o600,flag:'wx'})
    renameSync(tmp,join(run,'receipt.json'))
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await collect(readFileSync(0,'utf8')))) }
  catch (e) {
    console.error(/^observer failed at [a-z]+$/.test(e.message)?e.message:'observer failed')
    process.exitCode=1
  }
}
