import {ask} from './review.mjs'

const localDay=(offset=0)=>new Date(Date.now()+28800000+offset*86400000).toISOString().slice(0,10)
const text=(s,max)=>typeof s==='string'?s.trim().slice(0,max):''
const date=s=>/^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s)?s:''

export function meeting(env,people,notes) {
  const staff=people.map(p=>p.name)
  function normalize(v) {
    if (!v || !text(v.title,200)) return null
    return {title:text(v.title,200),owner:staff.includes(v.owner) && notes.includes(v.owner)?v.owner:'',
      due:date(text(v.due,10)),criteria:text(v.criteria,2500)}
  }
  return ask(env,'今天是'+localDay()+'（上海）。从会议文字中逐项提取不同的行动指令，不把背景、风险或审批意见当指令。返回 JSON 对象 drafts 数组，最多 10 条，每条 title 简明标题、owner 名单中明确提到的负责人姓名、due 截止日 YYYY-MM-DD、criteria 原始验收要求。缺失字段返回空字符串。不得推断责任或下发任务。',
    {staff,notes},value=>{
      if (!Array.isArray(value?.drafts) || !value.drafts.length || value.drafts.length>10) return null
      const drafts=value.drafts.map(normalize)
      return drafts.every(Boolean)?{drafts}:null
    },()=>({
      drafts:notes.split(/[\n；;]+/).filter(s=>s.trim()).slice(0,10).map(line=>{
        const offset=['今天','明天','后天'].findIndex(d=>line.includes(d))
        return normalize({title:line.split(/[，,。]/)[0].trim()||line,owner:staff.find(name=>line.includes(name)),
          due:line.match(/\d{4}-\d\d-\d\d/)?.[0] || (offset<0?'':localDay(offset)),
          criteria:line.match(/(?:提交|验收标准|交付)[：:]?(.+)/)?.[1]||''})
      }).filter(Boolean)
    }))
}

function view(items) {
  const tasks=items.filter(t=>t.kind==='task')
  const open=tasks.filter(t=>['open','returned'].includes(t.status))
  const pending=items.filter(t=>t.status==='submitted')
  const blocked=open.filter(t=>t.blocker?.trim())
  const late=open.filter(t=>t.due && t.due<localDay())
  return {tasks,open,pending,blocked,late}
}

export function briefing(items) {
  const {pending,blocked,late}=view(items)
  const first=blocked[0] || late[0] || pending[0]
  const prompt=first?' 建议先看「'+first.title+'」'+(first.blocker?'，'+first.blocker:'')+'。':' 当前无紧急决策。'
  return '逾期 '+late.length+' 项，受阻 '+blocked.length+' 项，待验收或审批 '+pending.length+' 项。'+prompt
}

export function report(env,items,period) {
  const {tasks,pending,blocked,late}=view(items)
  const start=localDay(period==='week'?-6:0)
  const end=localDay()
  const updates=items.filter(i=>i.updatedAt && Date.parse(i.updatedAt)>=Date.parse(start+'T00:00:00+08:00'))
  const closed=updates.filter(i=>i.status==='accepted')
  const rank=[...new Set([...blocked,...late,...pending])].slice(0,20)
  const summary=[
    (period==='week'?'近七天周报 · '+start+' 至 ':'今日简报 · ')+end,
    '期间有更新 '+updates.length+' 项，其中已通过 '+closed.length+' 项。当前任务 '+tasks.length+' 项。',
    briefing(items),
    ...['待决策','逾期','受阻'].map((label,i)=>{
      const rows=[pending,late,blocked][i]
      return label+'（'+rows.length+'）\n'+(rows.slice(0,6).map(r=>'· '+r.title+' · '+r.owner+'（'+r.dept+'）'+
        (i===1?' · '+r.due:i===2?' · '+r.blocker:'')).join('\n')||'暂无')
    })
  ].join('\n\n')
  const suggestions=rank.map(({title,dept,owner,due,blocker,status,kind},index)=>({index,title,dept,owner,due,blocker,status,kind}))
  if (!rank.length) return {report:summary,engine:'台账统计'}
  return ask(env,'你是总经理秘书。只根据所给事项选至多三项重点，逐条给可执行的核实建议。返回 priorities 数组，元素为 index 数字和 advice 一句短建议。禁止补造数字、人名、事实、制度或代为批准。建议中省略标题。',
    {period,suggestions},out=>{
      if (!Array.isArray(out?.priorities)) return null
      const used=new Set(),lines=[]
      for (const p of out.priorities) {
        if (!Number.isInteger(p?.index) || !rank[p.index] || used.has(p.index) || !text(p.advice,150)) continue
        used.add(p.index)
        lines.push('· '+rank[p.index].title+' — '+text(p.advice,150))
      }
      return lines.length?{report:summary+'\n\n建议跟进\n'+lines.slice(0,3).join('\n')}:null
    },()=>({report:summary}))
}
