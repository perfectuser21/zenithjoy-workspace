import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

const execute=promisify(execFile)
const labels={open:'执行中',returned:'退回整改',submitted:'待人工复核',accepted:'已通过'}

// Only for the single-owner pilot. Never use a shared CLI identity across tenants.
export function pilotTable({binary,base,table,corp,user,name}) {
  const ids=['--base-id',base,'--table-id',table]
  async function run(...args) {
    const {stdout}=await execute(binary,[...args,'--format','json'],{
      env:{HOME:process.env.HOME,PATH:process.env.PATH,DWS_DISABLE_KEYCHAIN:'1'},
      timeout:18000,maxBuffer:4*1024*1024
    })
    const response=JSON.parse(stdout)
    if (response.success===false || response.ok===false) throw Error('表格操作失败')
    return response
  }
  async function verify(){
    const account=await run('auth','status')
    if (!account.token_valid || account.user_id!==user || account.corp_id!==corp) throw Error('测试账号不匹配')
    const [scope,acl]=await Promise.all(['get-setting','list'].map(op=>run('drive','permission',op,'--node',base)))
    if (scope.shareScope?.visibility!=='PRIVATE' || acl.totalCount!==1 || acl.hasMore ||
        acl.permissions[0]?.role!=='OWNER' || acl.permissions[0].name!==name ||
        acl.permissions[0].id!==user || acl.permissions[0].corpId!==corp) throw Error('非单人表格')
  }
  let full=false
  async function load(){
    await verify()
    const [fields,rows]=await Promise.all([
      run('aitable','field','list',...ids),run('aitable','record','list',...ids,'--limit','100')])
    full=rows.data.records.length>=100
    const keys=Object.fromEntries(fields.data.fields.map(f=>[f.fieldName,f.fieldId]))
    if (!keys['操作记录'] || !keys['业务编号']) throw Error('字段缺失')
    return rows.data.records.flatMap(row=>decodeRecord(keys,row)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))
  }
  async function save(item){
    await verify()
    const {recordId,...task}=item
    const serialized='FDE1:'+JSON.stringify(task)
    if (serialized.length>48000) throw Error('单行试点记录过长')
    const cells={'业务编号':task.id,'类型':task.kind==='task'?'任务':'审批','事项':task.title,
      '负责人':task.owner||name,'截止日':task.due||'','状态':labels[task.status],
      '验收依据':task.criteria||'演示制度 OT-01 v1','最新反馈':task.history.at(-1).note,
      '交付内容':task.result,'预审意见':task.review?[...task.review.missing,task.review.advice].join(' / '):'',
      '待办编号':task.sync==='off'?'':(task.todoId||'sourceId='+task.id),'操作记录':serialized}
    const dir=mkdtempSync(join(tmpdir(),'pilot-table-'))
    try {
      const file=join(dir,'rows.json')
      writeFileSync(file,JSON.stringify([{recordId,cells}]),{mode:0o600})
      const r=await run('aitable','record',recordId?'update':'create',...ids,'--records-file',file,
        ...recordId?[]:['--client-token',task.id],'--yes')
      if (!recordId) item.recordId=r.data.createdRecordIds[0]
      if (!item.recordId || !r.success || (recordId && !r.data.recordIds?.includes(recordId))) throw Error('未确认写入')
    } finally { rmSync(dir,{recursive:true}) }
  }
  return {load,save,get full(){return full}}
}

export function decodeRecord(keys,{recordId,cells}){
  const raw=cells[keys['操作记录']]
  const id=cells[keys['业务编号']]
  if (!raw && !id) return []
  if (!id || !raw?.startsWith('FDE1:')) throw Error('请核对表格中的操作记录')
  const item=JSON.parse(raw.slice(5))
  if (item.id!==id || !Object.hasOwn(labels,item.status) ||
      !['task','approval'].includes(item.kind) || !Array.isArray(item.history) ||
      typeof item.createdAt!=='string') throw Error('记录不一致')
  return [{...item,recordId}]
}
