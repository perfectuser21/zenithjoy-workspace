import {createHash,randomUUID} from 'node:crypto'
import {mkdirSync,readFileSync,readdirSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'

const manager='徐总'
const people=[
  {name:'林悦',dept:'东城店'},{name:'陈晨',dept:'西城店'},
  {name:'赵敏',dept:'采购部'},{name:'王磊',dept:'运营部'}
]
const day=86400000
const stamp=ms=>new Date(ms).toISOString()
const date=ms=>stamp(ms+8*3600000).slice(0,10)
const digest=value=>createHash('sha256').update(value).digest('hex')
const working=['open','returned']
const actions={
  progress:['employee',working],submit:['employee',working],remind:['manager',working],
  accept:['manager',['submitted']],reject:['manager',['submitted']]
}
const approvalCriteria={
  overtime:'核对日期、起止时间和事由，超过两小时须附主管说明',
  loss:'核对模拟 ERP 批号、门店、库存、报损数量和原因。责任待授权人员依据正式制度判断'
}
function check(condition,status=400,message='请检查输入内容'){
  if (!condition) throw Object.assign(new Error(message),{status})
}
function field(value,max=200,required=true){
  if (!required && value==null) return ''
  check(typeof value==='string' && value.length<=max && (!required||value.trim()),400,'请检查必填内容及长度')
  return value.trim()
}
function department(owner){
  const person=people.find(p=>p.name===owner)
  check(person,400,'请选择有效的模拟员工')
  return person.dept
}
function entry(item,by,action,note,ms,review){
  const at=stamp(ms)
  item.history.push({at,action,by,note,...(review?{review}:{})})
  item.version++
  if (action!=='主管催办') item.updatedAt=at
}
function notify(data,item,to,text,ms){
  data.notices.unshift({id:randomUUID(),itemId:item.id,to,text:'【'+item.title+'】'+text,at:stamp(ms),read:false})
}
function remindDue(data,ms){
  const today=date(ms)
  let changed=false
  for(const item of data.items){
    if (!working.includes(item.status)||data.lastReminder[item.id]===today) continue
    const reasons=[]
    if (item.due<today) reasons.push('已逾期')
    else if (item.due===today) reasons.push('今日到期')
    if (ms-Date.parse(item.updatedAt)>=day*2) reasons.push('超过 48 小时未反馈')
    if (!reasons.length) continue
    const reason=reasons.join('，')
    notify(data,item,item.owner,'自动提醒 · '+reason+'，请反馈最新进展',ms)
    notify(data,item,manager,'已提醒'+item.owner+' · '+reason,ms)
    data.lastReminder[item.id]=today
    changed=true
  }
  return changed
}
function buildItem(title,owner,due,criteria,ms,approvalType){
  return {
    id:randomUUID(),kind:approvalType?'approval':'task',title,owner,dept:department(owner),
    due,criteria,status:'open',progress:0,blocker:'',result:'',createdAt:stamp(ms),updatedAt:stamp(ms),
    history:[],version:0,...(approvalType?{approvalType}:{})
  }
}
function seed(ms){
  const data={items:[],notices:[],requests:{},lastReminder:{}}
  const tasks=[
    ['东城店月末库存盘点','林悦',-1,65,'核对门店、批号及库存数量，提交盘点明细','等待仓库复核两条差异记录'],
    ['供应商季度对账','赵敏',0,80,'上传供应商清单、差异金额和复核人','有一笔采购单缺少回执'],
    ['西城店陈列巡查','陈晨',1,40,'提交区域、问题及整改负责人','',3],
    ['新店带教计划','王磊',3,35,'提交讲师、课程表和考核安排'],
    ['东城店交接班检查','林悦',2,100,'提交交接日期、交接班次和双方签字','',0,'submitted','早晚班已交接，附当日交接记录，签字双方为模拟甲、乙。'],
    ['西城店会员活动复盘','陈晨',1,85,'提交活动到店数、转化率和改进计划','',0,'returned','本次到店 86 人，转化率 24%。','请补充改进计划'],
    ['采购订单到货核对','赵敏',2,100,'提交订单号、到货数量和差异','',0,'submitted','订单 PO-012，到货 240 件，差异 0 件。'],
    ['门店服务培训签到','王磊',-1,100,'提交计划人数和出勤人数','',2,'accepted','计划 28 人，出勤 28 人。'],
    ['西城店耗材清点','陈晨',-1,100,'提交耗材名称和数量','',2,'accepted','标签纸 8 卷，封箱带 4 卷。'],
    ['运营周会行动项整理','王磊',4,0,'列出行动项、责任人及期限'],
    ['样例批次报损申请','林悦',1,100,approvalCriteria.loss,'',0,'submitted','东城店，批号 TEST-081，申请报损 125 件，原因为盘点异常。','申请数量超过模拟库存 120 件，请核对数量','loss'],
    ['闭店盘点加班申请','陈晨',1,100,approvalCriteria.overtime,'',0,'submitted','明日 18:00 至 21:00，因闭店后盘点申请加班。','请补充主管说明','overtime']
  ]
  for (const [title,owner,offset,progress,criteria,blocker='',ago=0,status='open',result='',issue='',type] of tasks){
    const last=ms-ago*day-3600000
    const item=buildItem(title,owner,date(ms+offset*day),criteria,last-day,type)
    Object.assign(item,{progress,blocker,status,result})
    data.items.push(item)
    if (!type) entry(item,manager,'确认下达',criteria,last-day)
    if (result) {
      item.review={engine:'历史演示样例',missing:issue?[issue]:[],basis:[criteria],advice:issue||'请主管核对原始材料'}
      entry(item,owner,'提交预审',result,last-60000,item.review)
      if(status==='submitted') notify(data,item,manager,owner+'已提交，请复核',last)
      else {
        entry(item,manager,status==='returned'?'退回整改':'验收通过',issue||'验收通过',last)
        notify(data,item,owner,issue||'已通过验收',last)
      }
    } else if(progress) entry(item,owner,'反馈进度',progress+'% '+(blocker||'已完成第一阶段'),last)
  }
  return data
}

async function act(data,user,body,ms,review){
  const role=user===manager?'manager':'employee'
  const {action}=body
  const permit=condition=>check(condition,403,'当前身份无权处理此记录')
  if(action==='seed'){
    permit(role==='manager')
    return false
  }
  if(action==='read'){
    const notice=data.notices.find(n=>n.id===body.noticeId)
    permit(notice && notice.to===user)
    notice.read=true
    return true
  }
  if (action==='create'||action==='apply'){
    const apply=action==='apply'
    permit(role===(apply?'employee':'manager'))
    const key=field(body.requestId,36)
    check(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(key),400,'请求编号无效')
    const title=field(body.title)
    const owner=apply?user:field(body.owner)
    const type=apply?field(body.approvalType):undefined
    if (apply) check(Object.hasOwn(approvalCriteria,type),400,'审批类型无效')
    const result=apply?field(body.result,10000):''
    const criteria=apply?approvalCriteria[type]:field(body.criteria,3000)
    const due=apply?date(ms+day):field(body.due,10)
    check(/^\d{4}-\d{2}-\d{2}$/.test(due)&&Number.isFinite(Date.parse(due))&&stamp(Date.parse(due)).slice(0,10)===due,400,'截止日期无效')
    const signature=digest(JSON.stringify([action,user,title,owner,type,result,criteria,apply?null:due]))
    if (data.requests[key]){
      check(data.requests[key]===signature,409,'此请求编号已使用，请核对原记录')
      return false
    }
    const item=buildItem(title,owner,due,criteria,ms,type)
    if (apply) await submit(data,item,result,ms,review)
    else {
      entry(item,user,'确认下达',criteria,ms)
      notify(data,item,owner,'新任务 · 请于 '+due+' 前交付',ms)
    }
    data.items.unshift(item)
    data.requests[key]=signature
    return true
  }
  check(typeof action==='string' && Object.hasOwn(actions,action))
  const [required,states]=actions[action]
  const item=data.items.find(i=>i.id===body.id)
  permit(item && role===required && (role==='manager'||item.owner===user))
  check(item.version===body.version && states.includes(item.status),409,'记录已变更，请刷新后再操作')
  if (action==='submit') await submit(data,item,field(body.result,10000),ms,review)
  else {
    const note=field(body.note,2000,action==='reject')
    if (action==='progress'){
      check(item.kind==='task' && Number.isInteger(body.progress) && body.progress>=0 && body.progress<=100,400,'进度须为 0 到 100 的整数')
      item.progress=body.progress
      item.blocker=field(body.blocker,1000,false)
      const summary=[item.progress+'%',note,item.blocker&&'受阻 '+item.blocker].filter(Boolean).join(' · ')
      entry(item,user,'反馈进度',summary,ms)
      notify(data,item,manager,user+'反馈 '+summary,ms)
    } else if(action==='remind'){
      const text=note||'请反馈最新进展和预计完成时间'
      entry(item,user,'主管催办',text,ms)
      notify(data,item,item.owner,text,ms)
    } else {
      const accept=action==='accept'
      item.status=accept?'accepted':'returned'
      if (!accept) item.progress=0
      const decision=accept?(item.kind==='task'?'验收通过':'审批通过'):'退回整改'
      entry(item,user,decision,note||decision,ms)
      notify(data,item,item.owner,[decision,note].filter(Boolean).join(' · '),ms)
    }
  }
  return true
}

async function submit(data,item,result,ms,review){
  const report=await review(structuredClone(item),result)
  Object.assign(item,{review:report,status:'submitted',progress:100,blocker:'',result})
  entry(item,item.owner,'提交预审',result,ms,report)
  notify(data,item,manager,item.owner+'已提交，请复核',ms)
}

export function createDesk({directory,review,ai,now=Date.now}){
  const root=join(directory,'desk')
  mkdirSync(root,{recursive:true,mode:0o700})
  const sessions=new Map()
  const pending=new Map()
  function run(file,action){
    const previous=pending.get(file)||Promise.resolve()
    const next=previous.catch(()=>{}).then(action)
    pending.set(file,next)
    return next.finally(()=>{if(pending.get(file)===next) pending.delete(file)})
  }
  function load(file){
    try{return JSON.parse(readFileSync(file,'utf8'))}
    catch(err){if(err.code!=='ENOENT') throw err}
  }
  function save(file,data){
    const tmp=file+'.tmp'
    writeFileSync(tmp,JSON.stringify(data),{mode:0o600})
    renameSync(tmp,file)
  }
  async function request(ownerKey,sessionId,body){
    check(typeof ownerKey==='string'&&ownerKey&&typeof sessionId==='string'&&sessionId,403,'需要登录')
    const file=join(root,digest(ownerKey)+'.json')
    const session=digest(JSON.stringify([ownerKey,sessionId]))
    return run(file,async()=>{
      const ms=now()
      const stored=load(file)
      const data=stored||seed(ms)
      let user=sessions.get(session)||manager
      let changed=false
      if (body?.action==='switch'){
        if (body.user!==manager) department(body.user)
        sessions.set(session,body.user)
        user=body.user
      } else if (body!=null) changed=await act(data,user,body,ms,review)
      if (remindDue(data,ms)||changed||!stored) save(file,data)
      const role=user===manager?'manager':'employee'
      const items=data.items.filter(i=>role==='manager'||i.owner===user)
      const notices=data.notices.filter(n=>n.to===user)
      return structuredClone({role,user,people,items,notices,ai:Boolean(ai)})
    })
  }
  async function tick(){
    const files=readdirSync(root).filter(name=>/^[a-f0-9]{64}\.json$/.test(name))
    for (const name of files){
      const file=join(root,name)
      if(pending.has(file)) continue
      await run(file,()=>{
        const data=load(file)
        if(data && remindDue(data,now())) save(file,data)
      })
    }
  }
  return {request,tick}
}
