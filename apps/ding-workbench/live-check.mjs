// Run explicitly with a test credential. No DingTalk credentials or customer records are read.
import {createWorkbench} from './server.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
const {FDE_QWEN_KEY}=process.env
if (!FDE_QWEN_KEY) throw Error('需要配置测试模型 FDE_QWEN_KEY')
const dir=mkdtempSync(tmpdir()+'/fde-check-')
const server=createWorkbench({FDE_QWEN_KEY},dir)
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
let cookie=''
async function post(path,data) {
  const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
    method:'POST',headers:{cookie,'x-workbench':'1','content-type':'application/json'},body:JSON.stringify(data)})
  cookie=res.headers.get('set-cookie')?.split(';')[0]||cookie
  assert.equal(res.status,200)
  const {task,draft}=await res.json()
  console.log(JSON.stringify({path,status:task?.status,input:data,output:draft||task.review}))
  if (draft || task.review) assert.match((draft||task.review).engine,/qwen-flash/)
  return draft||task
}
try {
  const draft=await post('extract',{text:'明天由小李完成盘点，提交门店、批号和库存数量。'})
  assert.match(draft.owner,/小李/)
  const task=await post('tasks',{...draft,kind:'task',requestId:randomUUID()})
  const path='tasks/'+task.id+'/'
  await post(path+'progress',{note:'已到店'})
  const first=await post(path+'submit',{result:'门店,库存数量\n示例店,120'})
  assert.match(first.review.missing.join(),/批/)
  await post(path+'reject',{note:'补批号'})
  const second=await post(path+'submit',{result:'门店,批号,库存数量\n示例店,TEST001,120'})
  assert.equal(second.review.missing.length,0)
  assert.equal((await post(path+'accept',{})).status,'accepted')
  const a=await post('approvals',{title:'加班申请',result:'12月18日 18:00 至 21:00，因盘点需要加班3小时。',requestId:randomUUID()})
  assert.match(a.review.missing.join(),/主管/)
  const ap='tasks/'+a.id+'/'
  await post(ap+'reject',{note:'请补主管说明'})
  const last=await post(ap+'submit',{result:'12月18日 18:00 至 21:00，因盘点需要加班3小时。主管说明：盘点须闭店后完成，已确认延时必要性。'})
  assert.equal(last.review.missing.length,0)
  assert.equal((await post(ap+'accept',{})).status,'accepted')
} finally {server.close();rmSync(dir,{recursive:true})}
