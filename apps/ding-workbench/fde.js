const $ = s => document.querySelector(s)
const panel = $('#panel')
const escapeText = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const statusName = {open:'执行中',submitted:'待验收',returned:'待整改',accepted:'已完成'}
const syncLabel = {synced:'待办已发送',pending:'待办同步中',failed:'待办发送失败',unknown:'待办状态未知',done:'待办已完成',off:'仅工作台'}
const tag = t => '<span class="tag '+t.status+'">'+(t.kind==='approval' && t.status==='submitted'?'待审批':statusName[t.status])+'</span>'
const taskExample = '明天由小李完成盘点，提交门店、批号、库存。'
const approvalExample = '日期 12月20日，起止时间 18:00 至 21:00，事由 门店盘点，加班3小时。'
let mode='task', tasks=[], session, current, draft, busy=false

function uuid(){
  if(crypto.randomUUID) return crypto.randomUUID()
  const b=crypto.getRandomValues(new Uint8Array(16))
  b[6]=(b[6]&15)|64
  b[8]=(b[8]&63)|128
  return Array.from(b,(v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('')
}

async function api(path,data){
  const response=await fetch('/api/'+path,data?{method:'POST',headers:{'x-fde':'1','content-type':'application/json','x-workbench':'1'},body:JSON.stringify(data)}:{headers:{"x-fde":"1"}})
  const json=await response.json()
  if(!response.ok) throw Error(json.error || '操作未完成，请刷新后核对')
  return json
}

async function run(work){
  if(busy) return
  busy=true
  const toggle=disabled=>document.querySelectorAll('button,textarea,input').forEach(b=>b.disabled=disabled)
  toggle(true)
  $('#notice').textContent='处理中，请稍候…'
  try{
    await work()
    $('#notice').textContent=''
  }catch(e){
    $('#notice').textContent=e.message+'。请核对记录后重试。'
  }finally{
    busy=false
    toggle(false)
  }
}

function renderList(){
  const isTask=mode==='task'
  const items=tasks.filter(t=>t.kind===mode)
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
  const late=t=>t.due && t.due<today && t.status!=='accepted'
  const count=status=>items.filter(t=>t.status===status).length
  const stats=[['全部',items.length],[isTask?'待验收':'待审批',count('submitted')],['待整改',count('returned')],['已完成',count('accepted')]]
  if(isTask) stats.push(['逾期',items.filter(late).length])
  $('#summary').innerHTML=stats.map(([label,n])=>`<div><b class="${label==='逾期' && n?'risk':''}">${n}</b>${label}</div>`).join('')
  document.querySelectorAll('[data-mode]').forEach(btn=>btn.setAttribute('aria-pressed',btn.dataset.mode===mode))
  $('#listTitle').textContent=isTask?'任务清单':'申请记录'
  $('#new').textContent=isTask?'＋ 下达任务':'＋ 发起审批'
  $('#items').innerHTML=items.map(t=>`<button class="row" aria-pressed="${current?.id===t.id}">${escapeText(t.title)}<span class="bar"><small>${isTask?escapeText(t.owner)+' · '+escapeText(t.due)+(late(t)?' 已逾期':''):'加班申请'}</small>${tag(t)}</span></button>`).join('') || '<p class="foot">暂无记录，试试下方或右侧的示例</p>'
  document.querySelectorAll('.row').forEach((btn,i)=>btn.onclick=()=>select(items[i]))
}

function attachment(){
  return '<label>导入文本或表格 · UTF-8，最多 10,000 字，仅提交文本内容<input id="file" type="file" accept=".txt,.csv"></label>'
}

function bindAttachment(){
  $('#file').onchange=()=>run(async()=>{
    const file=$('#file').files[0]
    if(!file) return
    if(!/\.(txt|csv)$/i.test(file.name) || file.size>40000) throw Error('请选择不超过 40 KB 的 TXT 或 CSV')
    const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    if(text.length>10000 || text.includes('\0')) throw Error('文件过长或格式有误')
    $('#result').value=text
  })
}

function createForm(){
  const requestId=uuid()
  if(mode==='approval'){
    panel.innerHTML=`<h1>发起加班审批</h1><small>员工申请 · 模拟制度</small>
    <div class="box">请填写日期、起止时间和事由。超过 2 小时需附主管说明。</div>
    <label>申请标题<input id="title" value="门店盘点加班申请" maxlength="200"></label>
    <label>申请内容<textarea id="result" maxlength="10000">${approvalExample}</textarea></label>${attachment()}
    <button id="apply">提交申请并预审</button>`
    bindAttachment()
    $('#apply').onclick=()=>run(async()=>save('approvals',{title:value('title'),result:value('result'),requestId}))
    return
  }
  panel.innerHTML=`<h1>下达任务</h1><small>管理者 · 粘贴一条工作指令或会议行动项</small>
    <label>任务指令<textarea id="text" maxlength="2000">${taskExample}</textarea></label>
    <button id="extract">提取任务信息</button>
    <div class="box">确认负责人、截止日期与验收标准后再下达。员工提交成果后，由主管决定是否通过。</div>`
  $('#extract').onclick=()=>run(async()=>{
    const text=value('text')
    draft=(await api('extract',{text})).draft
    panel.innerHTML=`<h1>确认任务信息</h1><small>${escapeText(draft.engine)} · 请核对提取结果</small>
    <div class="box">${escapeText(text)}</div>
    <label>任务名称<input id="title" maxlength="200" value="${escapeText(draft.title)}"></label>
    <label>模拟负责人<input id="owner" value="${escapeText(draft.owner)}"></label>
    <label>截止日期<input id="due" type="date" value="${escapeText(draft.due)}"></label>
    <label>验收标准<textarea id="criteria">${escapeText(draft.criteria)}</textarea></label>
    <p>${session.todoEnabled && !session.pilotOnly?'将向当前登录的本人发送真实钉钉待办。模拟负责人不会收到通知。':'仅在工作台记录，不发送钉钉待办。'}</p>
    <div class="bar"><button id="confirmTask">确认下达</button><button class="secondary" id="back">修改指令</button></div>`
    $('#back').onclick=()=>{createForm();$('#text').value=text}
    $('#confirmTask').onclick=()=>run(async()=>{
      const body={kind:'task',requestId,title:value('title'),owner:value('owner'),due:value('due'),criteria:value('criteria'),engine:draft.engine}
      if(session.todoEnabled && !session.pilotOnly && !confirm('确认向你本人发送一条真实钉钉待办？')) return
      await save('tasks',body)
    })
  })
}

function value(id){
  const text=$('#'+id).value.trim()
  if(!text) throw Error('请填写'+$('#'+id).parentNode.firstChild.textContent)
  return text
}

async function save(path,data){
  const {task}=await api(path,data)
  tasks=[task,...tasks.filter(t=>t.id!==task.id)]
  select(task)
}

function report(review){
  if(!review) return ''
  return `<div class="box"><h2>预审意见 · ${escapeText(review.engine)}</h2>缺失或异常<br>${escapeText(review.missing.join('\n') || '未发现明显缺失，请人工复核')}<br><br>审核依据<br>${escapeText(review.basis.join('\n'))}<br><br>整改建议<br>${escapeText(review.advice)}</div>`
}

function detail(t){
  const task=t.kind==='task'
  const editing=['open','returned'].includes(t.status)
  const deciding=t.status==='submitted'
  const history=t.history || []
  const action=(name,data)=>run(()=>save('tasks/'+t.id+'/'+name,data()))
  panel.innerHTML=`<h1>${escapeText(t.title)} ${tag(t)}</h1>
    ${task?`<small>${escapeText(t.owner)} · 截止 ${escapeText(t.due)} · ${escapeText(syncLabel[t.sync])}</small><div class="box"><b>验收标准</b><br>${escapeText(t.criteria)}</div>`:''}
    ${task && session.todoEnabled && ['unknown','failed'].includes(t.sync)?'<button class="secondary" id="reconcile">'+(t.sync==='failed'?'重试待办同步':'核对待办状态')+'</button>':''}
    ${t.result?'<h2>'+(task?'交付内容':'申请内容')+'</h2><article>'+escapeText(t.result)+'</article>':''}
    ${report(t.review)}
    ${history.length?'<h2>最近更新</h2><article>'+escapeText(history.at(-1).action)+'　'+escapeText(history.at(-1).note)+'</article>':''}
    ${editing && task?'<label>员工 · 进度或问题<input id="progress" placeholder="已盘点 2 家门店，等待复核"></label><button class="secondary" id="update">反馈进度</button>':''}
    ${editing?`<label>员工 · ${task?'交付成果':'修改申请'}<textarea id="result" maxlength="10000" placeholder="门店 A，批号 X，库存 50">${escapeText(t.result)}</textarea></label>${attachment()}<button id="submit">提交并预审</button>`:''}
    ${deciding?`<label>主管 · 退回原因（退回时必填）<input id="note" placeholder="请说明需要补充的材料"></label>
      <div class="bar"><button id="accept">${task?'验收通过':'审批通过'}</button><button class="secondary" id="reject">退回整改</button></div>`:''}
    <details><summary>操作记录 · ${history.length} 条</summary>${history.slice().reverse().map(h=>`<article><small>${escapeText(new Date(h.at).toLocaleString('zh-CN'))}</small><br><b>${escapeText(h.action)}</b>　${escapeText(h.note)}${report(h.review)}</article>`).join('')}</details>`
  if($('#reconcile')) $('#reconcile').onclick=()=>action('sync',()=>({}))
  if(editing){
    bindAttachment()
    if(task) $('#update').onclick=()=>action('progress',()=>({note:value('progress')}))
    $('#submit').onclick=()=>action('submit',()=>({result:value('result')}))
  }
  if(deciding){
    $('#reject').onclick=()=>action('reject',()=>({note:value('note')}))
    $('#accept').onclick=()=>{
      if(confirm('确认已完成人工复核并通过？'+(task && session.todoEnabled && !session.pilotOnly?'关联待办也将标记完成。':''))) action('accept',()=>({}))
    }
  }
}

function select(t){
  current=t
  if (t) mode=t.kind
  renderList()
  if(t) detail(t)
  else createForm()
  if(matchMedia('(max-width:760px)').matches) panel.scrollIntoView({block:'nearest'})
}

async function refresh(){
  tasks=(await api('tasks')).tasks.filter(t=>['task','approval'].includes(t.kind))
  select(tasks.find(t=>t.id===current?.id) || tasks.find(t=>t.kind===mode))
}

run(async()=>{
  session=await api('session')
  if(!session.user){
    throw Error('请点击右上角返回我的任务，在钉钉中登录后再进入')
  }
  $('#engine').textContent=session.ai?'已启用模型 · 仅限模拟数据':'本地规则预览 · 未调用模型'
  $('#engine').textContent+=(session.table?' · 钉钉 AI 表格':' · 本地测试')
  current={id:new URLSearchParams(location.search).get('task')}
  await refresh()
  document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{
    mode=b.dataset.mode
    select(tasks.find(t=>t.kind===mode))
  })
  $('#new').onclick=()=>select()
  $('#refresh').onclick=()=>run(refresh)
  $('#workspace').hidden=false
})
