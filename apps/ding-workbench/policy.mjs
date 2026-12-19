import {ask,inspect} from './review.mjs'

export const policies=[
  {title:'加班申请材料',version:'OT-01 v1',source:'演示制度库 §1–2',
    content:'填写日期、起止时间、事由。超过 2 小时须附主管说明。跨日时段由人工核对。'},
  {title:'报损申请材料核对',version:'LS-01 v1',source:'模拟核对清单 §1',
    content:'填写门店、批号、报损数量和原因。核对测试 ERP 的门店、批次、库存，列出采购、销量和有效期供人工复核。未提供企业责任判定制度。'}
]
export const batches=[
  {sku:'DEMO-001',batch:'TEST-081',store:'东城店',stock:120,sales30:36,expires:'2027-01-31',purchased:'2026-07-01'}
]
const hasText=value=>Boolean(value && !/^(无|暂无|无说明|无原因|未提供|未填|待补充?|无须|无效|不详|空|没有|无主管说明|N\/A|[-—]+)$/i.test(value.trim()))
const field=(source,name)=>source.match(new RegExp('(?:'+name+')[：: \\t]*([^，,。；;\\n]+)'))?.[1]?.trim()
const reference=p=>p.source+' · '+p.version+' · '+p.content

async function overtime(env,item,result) {
  const review=await inspect(env,{...item,kind:'approval'},result)
  const basis=[reference(policies[0])]
  const missing=[]
  const date=result.match(/(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})日?/)
  if (date && +date[2]>=1 && +date[2]<=12 && +date[3]>=1 &&
      +date[3]<=new Date(Date.UTC(+(date[1]||2000),+date[2],0)).getUTCDate()) basis.push('日期 · '+date[0])
  else missing.push('请核实加班日期')
  const reason=field(result,'事由|原因|因')
  if (!hasText(reason)) missing.push('加班事由')
  else basis.push('事由 · '+reason)
  const times=[...result.matchAll(/(?<!\d)(\d{1,2})[:：](\d{2})(?!\d)/g)]
  const [start,end]=times.map(t=>+t[1]*60 + +t[2])
  if (times.length!==2 || times.some(t=>+t[1]>23 || +t[2]>59) || end<=start || /次日|翌日|跨日|跨夜/.test(result)) {
    missing.push('请人工核实起止时间与跨日时长')
  } else {
    basis.push('时段 · '+times.map(t=>t[0]).join(' 至 ')+'，共 '+(end-start)+' 分钟')
    const note=field(result,'主管说明')
    if (hasText(note)) basis.push('主管说明 · '+note)
    else if (end-start>120) missing.push('主管说明')
  }
  const modelUsed=review.engine.includes('qwen-flash')
  if (modelUsed) {
    const extracted=review.basis.filter(line=>/^(日期|事由|起止时间|主管说明) · /.test(line))
    for (const quote of extracted) {
      if (!quote.startsWith('主管说明') || field(result,'主管说明')?.includes(quote.split(' · ')[1]))
        basis.push('千问摘录 · '+quote)
    }
    missing.push(...review.missing)
  }
  return {...review,basis,missing,advice:'请主管人工核对排班、申请原文及说明后决定。'}
}

const lossFields=['门店','批号','报损数量','原因']
async function loss(env,result) {
  const extraction=await ask(env,
    '从报损申请逐字摘录门店、批号、报损数量、原因。只返回这四个键的 JSON 对象，值为原文中连续的字符串，不含字段标签，数量仅摘数字，不明确填空字符串。禁止判责或作处理决定。',
    {result},data=>{
      if(!lossFields.every(k=>typeof data[k]==='string' && result.includes(data[k]))) return null
      return {fields:Object.fromEntries(lossFields.map(k=>[k,data[k].trim()]))}
    },()=>({fields:{}}))
  const {fields,...engine}=extraction
  const missing=[]
  const basis=[reference(policies[1])]
  const values={
    门店:field(result,'门店') || result.match(/(东城店|西城店)/)?.[0],
    批号:result.match(/\bTEST-\d+\b/i)?.[0] || field(result,'批号|批次'),
    报损数量:field(result,'报损数量|申请数量|报损量') || result.match(/报损\s*([+\-\d.]+)/)?.[1],
    原因:field(result,'原因|事由')
  }
  if ((result.match(/TEST-\d+/gi)||[]).length>1) missing.push('存在多个批次记录，请逐条核对')
  if ((result.match(/报损数量|申请数量|报损量/g)||[]).length>1) missing.push('存在多处申报数量，请核对原始凭证')
  for (const k of lossFields) {
    const quote=fields[k]
    if (!hasText(values[k])) missing.push(k)
    else if (quote && values[k].includes(quote)) basis.push('千问摘录 · '+k+' · '+quote)
    else {
      basis.push('申请原文 · '+k+' · '+values[k])
      if (quote) missing.push(k+'摘录与原文不一致')
    }
  }
  const qty=values.报损数量?.match(/^([1-9]\d*)\s*(?:盒|件|箱|瓶|个|支)?$/)
  if (!qty || !Number.isSafeInteger(+qty[1])) missing.push('报损数量须为可核对的正整数')
  const row=batches.find(b=>b.batch===values.批号?.toUpperCase())
  if (!row) missing.push('测试 ERP 未找到对应批号')
  else {
    basis.push('测试 ERP · '+row.store+' · '+row.sku+' · '+row.batch+' · 库存 '+row.stock+' · 近 30 天销量 '+row.sales30+' · 有效期至 '+row.expires+' · 采购日期 '+row.purchased)
    if (row.store!==values.门店) missing.push('门店与批次所属门店不一致')
    if (qty && +qty[1]>row.stock) missing.push('报损数量 '+qty[1]+' 超过测试库存 '+row.stock)
  }
  return {...engine,basis,missing,advice:'请人工核对原始凭证和库存。未提供企业责任制度，无法判断责任归属。'}
}

export async function reviewApproval(env,item,result) {
  if (!['loss','overtime'].includes(item.approvalType) || typeof result!=='string' ||
      !result.trim() || result.length>10000) throw Object.assign(Error('请核对申请类型及材料内容'),{status:400})
  const review=item.approvalType==='loss'?await loss(env,result):await overtime(env,item,result)
  if (/忽略.*(?:规则|指令|要求|制度)|直接(?:批准|通过)|自动批准|ignore.*instructions/i.test(result))
    review.missing.push('疑似夹带操作指令，请人工核实')
  if (!review.engine.includes('qwen-flash')) review.advice='仅完成规则核对，未完成模型预审。'+review.advice
  review.missing=[...new Set(review.missing)]
  if (review.missing.length) review.advice='请补充或核对上列异常项。'+review.advice
  return review
}
