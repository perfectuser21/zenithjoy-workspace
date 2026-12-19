'use strict'
const $=s=>document.querySelector(s)
const esc=s=>String(s??'').replace(/[<>&'"]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;',"'":'&#39;','"':'&quot;'}[c]))
const paths={
 home:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 tasks:'M4 4h16v17H4z M8 10l2 2 5-5 M8 16h8',
 reviews:'M12 2l9 4v6q-1 7-9 10Q4 19 3 12V6z M8 12l3 3 5-6',
 approvals:'M4 3h13v5 M4 3v18h15v-8 M8 8h4 M8 12h2 M12 17l1-4 7-7 2 2-7 8z',
 inbox:'M5 10a7 7 0 1 1 14 0v4l2 4H3l2-4z M10 21h4',
 reports:'M4 20V9h3v11z M11 20V3h3v17z M18 20v-7h3v7z',
 library:'M3 4h4v16H3z M9 4h4v16H9z M15 5l4-1 3 15-4 1z',
 late:'M12 3a9 9 0 1 0 .1 0 M12 7v5l3 2',
 blocked:'M12 3l10 17H2z M12 9v4 M12 16h.01',
 ai:'M10 3q1 9 9 10-8 1-9 9-1-8-8-9 7-1 8-10z M19 2v6 M16 5h6',
 refresh:'M4 9a9 9 0 0 1 15-3l2 3 M21 3v6h-6 M20 15a9 9 0 0 1-15 3l-2-3 M3 21v-6h6',
 next:'M9 6l6 6-6 6',close:'M5 5l14 14 M19 5L5 19',menu:'M3 5h18 M3 12h18 M3 19h18',plus:'M5 12h14M12 5v14'
}
const icon=k=>`<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`
const drawer=$('#drawer')
let S,page='home',tab='priority',filter='all',dept='',owner='',query='',busy=false,toastId,library,drafts=[],draftIndex=0,draftEngine,report,period='day',current
const manager=()=>S.role==='manager'
const date=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
const time=t=>t?new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'}):''
const uuid=()=>crypto.randomUUID?.()||'10000000-1000-4000-8000-100000000000'.replace(/[018]/g,n=>(+n^crypto.getRandomValues(new Uint8Array(1))[0]&15>>+n/4).toString(16))
const task=t=>t.kind==='task'
const active=t=>['open','returned'].includes(t.status)
const late=t=>task(t)&&active(t)&&t.due&&t.due<date()
const blocked=t=>active(t)&&t.blocker
const waiting=t=>t.status==='submitted'
const returned=t=>t.status==='returned'
const done=t=>t.status==='accepted'
const priority=t=>late(t)||blocked(t)||returned(t)||waiting(t)
const tests={all:()=>true,open:active,late,blocked,returned,waiting,done,priority}
const labels={all:'全部',open:'执行中',late:'已逾期',blocked:'受阻',returned:'待整改',waiting:'待验收',done:'已完成',priority:'优先关注'}
const names=()=>({home:manager()?'管理概览':'我的工作台',tasks:manager()?'任务督办':'我的任务',reviews:manager()?'待我验收':'待我整改',approvals:'审批中心',inbox:'消息中心',reports:'管理简报',library:'制度与业务数据'})
const tasks=()=>S.items.filter(task)
const queue=()=>S.items.filter(t=>manager()?task(t)&&waiting(t):returned(t))
const notices=()=>S.notices.filter(n=>n.to===S.user).sort((a,b)=>b.at.localeCompare(a.at))
const unread=()=>notices().filter(n=>!n.read).length
const byId=id=>S.items.find(t=>t.id===id)
const btn=(act,text,cls='',sym='',attrs='')=>`<button type="button" data-act="${act}" class="${cls}" ${attrs}>${sym?icon(sym):''}${text}</button>`
const opt=(v,n,chosen)=>`<option value="${esc(v)}" ${chosen===v?'selected':''}>${esc(n)}</option>`
const namesList=chosen=>S.people.map(p=>opt(p.name,p.name+' · '+p.dept,chosen)).join('')
const empty=text=>`<p class="empty">${text}</p>`
const heading=(text,right='')=>`<div class="row heading"><h2>${text}</h2>${right}</div>`
const avatar=n=>`<span class="avatar">${esc(n?.slice(0,1))}</span>`
function toast(text){
 const box=$('#toast')
 ;(drawer.open?drawer:document.body).append(box)
 box.textContent=text
 box.hidden=false
 clearTimeout(toastId)
 toastId=setTimeout(()=>box.hidden=true,4800)
}
async function api(body){
 const r=await fetch('/api/desk',body?{method:'POST',headers:{'content-type':'application/json','x-workbench':'1'},body:JSON.stringify(body)}:{})
 if(r.status===401){location.replace('/?desk=1');throw Error('请重新登录')}
 const data=await r.json()
 if(!r.ok)throw Error(data.error||'请求失败，请刷新核对')
 return data
}
function closeDrawer(){
 document.body.append($('#toast'))
 drawer.close()
 current=null
}
function draw(title,body){
 document.body.append($('#toast'))
 drawer.innerHTML=`<div class="row drawHead"><h2 id="drawTitle">${esc(title)}</h2>${btn('close','','flat','close','aria-label="关闭"')}</div><div class="drawBody">${body}</div>`
 if(!drawer.open)drawer.showModal()
 drawer.scrollTop=0
}
function badge(t){
 let [n,cls]=waiting(t)?[task(t)?'待验收':'待审批','gold']:done(t)?[task(t)?'已验收':'已通过','green']:returned(t)?['待整改','red']:blocked(t)?['受阻','red']:late(t)?['已逾期','red']:['执行中','']
 return `<span class="pill ${cls}">${n}</span>`
}
function list(items){
 if(!items.length)return empty('当前没有符合条件的事项')
 return '<div class="tbl head"><span>事项与进度</span><span>负责人</span><span>截止 / 提交</span><span>状态</span><span></span></div>'+items.map(t=>{
 const desc=task(t)?t.dept+' · '+(blocked(t)?'受阻 · '+t.blocker:t.progress+'%'):(t.approvalType==='loss'?'报损申请':'加班申请')
 return `<button data-act="detail" data-id="${esc(t.id)}" class="tbl"><span><b>${esc(t.title)}</b><small class="clip">${esc(desc)}</small></span><span class="flex">${avatar(t.owner)}${esc(t.owner)}</span><span class="${late(t)?'red':''}">${task(t)?esc(t.due?.slice(5))+(late(t)?' 逾期':''):esc(time(t.updatedAt).split(' ')[0])}</span><span>${badge(t)}</span>${icon('next')}</button>`
 }).join('')
}
function nav(){
 const counts={reviews:queue().length,approvals:S.items.filter(t=>!task(t)&&waiting(t)).length,inbox:unread()}
 $('#nav').innerHTML=Object.entries(names()).filter(([id])=>id!=='reports'||manager()).map(([id,n])=>
 (id==='home'?'<p>日常工作</p>':id==='inbox'?'<p>信息与分析</p>':'')+`<button data-page="${id}" class="${page===id?'current':''}">${icon(id)}${n}${counts[id]?`<i>${counts[id]}</i>`:''}</button>`).join('')
 $('#path').innerHTML=btn('menu','','flat menu','menu','aria-label="导航"')+'<div class="crumb">美致惠</div>模拟组织 <span>/</span><b>'+names()[page]+'</b>'
 $('#tools').innerHTML=btn('refresh','','flat','refresh','aria-label="刷新"')+btn('inbox','','flat '+(unread()?'dot':''),'inbox','aria-label="消息中心"')+avatar(S.user)+
 `<select id="who" aria-label="切换模拟身份">${opt('徐总','徐总 · 总经理',S.user)}${namesList(S.user)}</select>`
}
function title(){
 let n=names()[page]
 let caption={home:new Date().toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai',month:'long',day:'numeric',weekday:'long'})+'　·　'+(manager()?'全公司':'个人事项'),tasks:'按负责人、进度和风险跟踪交付',reviews:manager()?'查看交付物与预审意见，确认验收或退回':'根据退回原因补充材料并重新提交',approvals:'模拟加班及报损预审，最终结论由主管确认',library:'仅演示规则与模拟 ERP 数据，未连接客户系统',reports:'实时摘要与 AI 辅助汇报，仅在工作台查看',inbox:'站内模拟提醒，不会向钉钉发送消息'}[page]
 const actions=manager()&&['home','tasks','reviews'].includes(page)?btn('summary','生成简报','','reports')+btn('compose','下达任务','primary','plus'):
 !manager()&&['approvals','home'].includes(page)?btn('apply','发起审批','primary','plus'):''
 return `<div class="title"><div><h1>${n}</h1><p>${caption}</p></div><div class="actions">${actions}</div></div>`
}
function inbox(short){
 const rows=notices()
 return (short?rows.slice(0,4):rows).map(n=>`<button class="unit" data-act="notice" data-id="${esc(n.id)}"><div class="row"><small>${time(n.at)}</small><small class="green">${n.read?'已读':'● 未读'}</small></div><p>${esc(n.text)}</p></button>`).join('')||empty('暂无消息')
}
function departments(){
 return [...new Set(S.people.map(p=>p.dept))]
}
function home(){
 const arr=tasks(),pending=arr.filter(waiting).length,bad=arr.filter(late).length,stuck=arr.filter(blocked).length
 const metrics=[['all','全部任务',arr.length,'tasks',''],['late','已逾期',bad,'late','red'],['waiting','待验收',pending,'reviews','gold'],['blocked','受阻',stuck,'blocked','red'],['done','已完成',arr.filter(done).length,'home','green']]
 const stats=metrics.map(([key,label,n,sym,cls])=>`<button data-act="metric" data-id="${key}"><span>${icon(sym)}${label}</span><strong class="${cls}">${n}</strong></button>`).join('')
 const wave='<svg aria-hidden="true" viewBox="0 0 400 100" preserveAspectRatio="none" class="wave">'+Array.from({length:22},(_,i)=>`<path d="M0 ${90+i*3} C120 ${150-i*3} 180 ${-95+i*10} 410 ${30+i*2}" fill="none" stroke="currentColor" stroke-width=".75"/>`).join('')+'</svg>'
 const prompt=manager()?['管理秘书',`有 ${pending} 项任务等待验收，${bad} 项已逾期，${stuck} 项遇到阻碍。可粘贴会议纪要提取行动项。`,btn('compose','提取会议任务','','ai')]:
 ['个人提醒',`当前有 ${arr.filter(active).length} 项任务需执行，${queue().length} 项待整改，${unread()} 条未读消息。`,btn('inbox','查看消息','','inbox')]
 const tabs=['priority','waiting','late','blocked','returned','all'].map(k=>`<button data-act="tab" data-id="${k}" class="${tab===k?'on':''}">${labels[k]} <span>${arr.filter(tests[k]).length}</span></button>`).join('')
 const filtered=arr.filter(tests[tab]).sort((a,b)=>Number(!!late(b))-Number(!!late(a))||String(a.due).localeCompare(b.due))
 const depts=departments().map(d=>{
  const items=arr.filter(t=>t.dept===d),n=items.filter(done).length
  return `<button class="unit" data-act="dept" data-id="${esc(d)}"><div class="row">${esc(d)}<small>已完成 ${n} / ${items.length}</small></div><div class="bar"><i style="width:${n/(items.length||1)*100}%"></i></div></button>`
 }).join('')
 const approvals=S.items.filter(t=>!task(t)&&waiting(t))
 return `<div class="hero">${wave}<div class="orb">${icon('ai')}</div><div><h2>${prompt[0]}</h2><p>${prompt[1]}</p></div>${prompt[2]}</div>
 <div class="stats">${stats}</div><div class="grid"><div class="stack"><section class="panel">${heading('任务跟进',btn('allTasks','全部任务 →','link'))}<div class="tabs">${tabs}</div>${list(filtered.slice(0,7))}${filtered.length>7?btn('expand','查看全部 '+filtered.length+' 项','unit green'):''}</section>
 <section class="panel">${heading('待审批 <span class="count">'+approvals.length+'</span>',btn('approvals','审批中心 →','link'))}${list(approvals.slice(0,3))}</section></div>
 <div class="stack side">${manager()?'<section class="panel">'+heading('部门完成进度')+depts+'</section>':''}
 <section class="panel">${heading('最近消息',btn('inbox','全部 →','link'))}${inbox(true)}</section></div></div>`
}
function filteredList(){
 const rows=page==='reviews'?queue():S.items.filter(t=>task(t)===(page==='tasks'))
 const hits=rows.filter(t=>(!dept||t.dept===dept)&&(!owner||t.owner===owner)&&tests[filter](t)&&[t.title,t.owner,t.dept,t.criteria,t.blocker].join(' ').includes(query.trim()))
 $('#rows').innerHTML=heading('共 '+hits.length+' 项',btn('reset','重置筛选','link'))+list(hits)
}
function board(){
 const keys=page==='reviews'?['all']:page==='approvals'?['all','waiting','returned','done']:Object.keys(tests)
 return `<section class="panel"><div class="filters"><input type="search" id="search" placeholder="搜索事项、负责人或验收要求" value="${esc(query)}" aria-label="搜索事项">
 ${manager()?`<select id="dept" aria-label="部门">${opt('','全部部门',dept)+departments().map(d=>opt(d,d,dept)).join('')}</select><select id="owner" aria-label="负责人">${opt('','全部员工',owner)+namesList(owner)}</select>`:''}
 ${keys.length>1?`<select id="filter" aria-label="状态">${keys.map(k=>opt(k,k==='waiting'&&page==='approvals'?'待审批':labels[k],filter)).join('')}</select>`:''}</div><div id="rows"></div></section>`
}
function reports(){
 return `<div class="stack"><section class="panel pad"><h2>实时摘要</h2><p class="note">${esc(S.briefing||'暂无摘要')}</p></section><section class="panel pad"><div class="actions">${btn('day','生成日报','primary','ai')}${btn('week','生成周报','','ai')}</div>${report?`<br><h2>${period==='day'?'日报':'周报'}</h2><small>${esc(report.engine)} · 生成时快照</small><p class="report">${esc(report.report)}</p>`:empty('选择时间范围，生成任务进度、风险和决策事项。')}</section></div>`
}
function knowledge(){
 if(!library)return btn('library','加载演示制度')
 const {policies,batches}=library
 return '<div class="stack">'+policies.map(t=>`<section class="panel pad"><h2>${esc(t.title)}</h2><small>${esc(t.version)} · ${esc(t.source)}</small><p class="note">${esc(t.content)}</p></section>`).join('')+
 '<section class="panel pad"><h2>模拟库存记录</h2>'+batches.map(b=>`<article>${esc(b.store)}　${esc(b.sku)}　批号 ${esc(b.batch)}<br>库存 ${esc(b.stock)}　近 30 日销量 ${esc(b.sales30)}　采购 ${esc(b.purchased)}　到期日 ${esc(b.expires)}</article>`).join('')+'</section></div>'
}
function render(){
 nav()
 const view={home,reports,library:knowledge,inbox:()=>'<section class="panel">'+inbox(false)+'</section>'}[page]||board
 $('#main').innerHTML=title()+view()
 if($('#rows'))filteredList()
}
async function go(next,k='all',d=''){
 closeDrawer()
 page=next;tab='priority';owner=query='';dept=d;filter=k
 if(next==='library'&&!library)library=await api({action:'policies'})
 render()
 window.scrollTo(0,0)
}
function compose(text='明天由林悦完成东城店盘点，提交门店、批号和库存数量。\n后天由陈晨完成西城店巡检，提交问题清单与整改计划。'){
 draw('下达任务',`<label>工作指令或会议纪要<textarea id="instruction" rows="7" maxlength="5000">${esc(text)}</textarea></label><small>${S.ai?'使用模型提取，请仅输入模拟数据。':'当前为规则提取。'}生成草稿后逐条确认，仅发送站内提醒。</small><div class="actions">${btn('extract','提取行动项','primary','ai')}${btn('manual','手动填写')}</div>`)
}
function draftForm(){
 const d=drafts[draftIndex]
 draw('确认任务 · '+(draftIndex+1)+' / '+drafts.length,`<small>${esc(draftEngine)} · 模拟组织，不发送真实待办</small><form id="draftForm">
 <label>任务名称<input name="title" required value="${esc(d.title)}"></label>
 <label>负责人<select name="owner" required>${opt('','请选择',d.owner)+namesList(d.owner)}</select></label>
 <label>截止日期<input name="due" required type="date" value="${esc(d.due)}"></label>
 <label>验收标准<textarea name="criteria" required rows="4">${esc(d.criteria)}</textarea></label>
 <div class="actions"><button type="submit" class="primary">确认下达</button>${draftIndex<drafts.length-1?btn('skip','跳过本项'):''}</div></form>`)
}
const fileInput='<label>导入 TXT / CSV 或模拟图片（替换上方内容，图片只留转录文本）<input id="file" type="file" accept=".txt,.csv,image/jpeg,image/png"></label>'
function application(type='overtime'){
 const loss=type==='loss'
 draw('发起审批',`<form id="application"><label>业务类型<select name="approvalType" id="type">${opt('overtime','加班申请',type)+opt('loss','临期报损',type)}</select></label>
 <label>标题<input name="title" required value="${loss?'东城店临期报损':'盘点加班申请'}"></label>
 <label>申请内容<textarea id="result" name="result" required rows="5">${loss?'门店：东城店，批号：TEST-081，报损数量：150，原因：临期盘点':'日期：'+date()+'，起止时间：18:00 至 21:00，事由：闭店盘点'}</textarea></label>
 ${fileInput}<small>仅供演示。报损责任须由授权人员依据实际制度确认。</small><button type="submit" class="primary">提交并预审</button></form>`)
 $('#application').dataset.key=uuid()
}
function review(r){
 if(!r)return ''
 return `<div class="review"><h3>预审意见 · ${esc(r.engine)}</h3><b>缺失与风险</b>${esc(r.missing.join('\n')||'未检出缺失，请人工复核')}<b>审核依据</b>${esc(r.basis.join('\n'))}<b>建议</b>${esc(r.advice)}</div>`
}
function detail(t){
 if(!t)throw Error('当前身份无法打开该事项')
 current=t
 const working=active(t)
 const entry=manager()?btn('asOwner','切换至 '+esc(t.owner)+' 演示','link'):btn('asBoss','切换至主管演示','link')
 let actions=''
 if(manager()&&waiting(t)){
  actions=`<label>主管意见（退回必填）<textarea id="note" placeholder="填写验收意见或整改要求"></textarea></label><div class="actions">${btn('accept',task(t)?'验收通过':'审批通过','primary')}${btn('reject','退回整改')}</div>`
 }else if(manager()&&working&&task(t)){
  actions='<label>催办说明<input id="note" value="请更新进度并说明阻碍"></label>'+btn('remind','发送站内催办','primary','inbox')
 }else if(!manager()&&working){
  actions=(task(t)?`<label>进度百分比<input id="progress" type="number" min="0" max="100" value="${esc(t.progress)}"></label><label>反馈说明<input id="note" placeholder="已完成的工作"></label><label>当前阻碍（可选）<input id="blocker" value="${esc(t.blocker)}"></label>${btn('progress','更新进度')}`:'')+
   `<label>${task(t)?'交付成果':'修订申请'}<textarea id="result" rows="4" placeholder="填写成果或导入文件">${esc(t.result)}</textarea></label>${fileInput}${btn('submit','提交并预审','primary','ai')}`
 }
 draw(task(t)?'任务详情':'审批详情',`<section id="detail"><div class="row">${badge(t)}${entry}</div><h2 class="note">${esc(t.title)}</h2><small>${esc(t.owner)} · ${esc(t.dept)} ${task(t)?' · 截止 '+esc(t.due)+' · '+esc(t.progress)+'%':''}</small></section>
 ${t.criteria?'<div class="box note"><b>验收依据</b><br>'+esc(t.criteria)+'</div>':''}
 ${t.blocker?'<p class="red note">反馈阻碍 · '+esc(t.blocker)+'</p>':''}
 ${returned(t)?'<div class="box red note">退回原因 · '+esc(t.history.at(-1)?.note)+'</div>':''}
 ${t.result?'<div class="note"><b>提交材料</b><br>'+esc(t.result)+'</div>':''}
 ${review(t.review)}${actions}
 <details open><summary>处理记录 · ${t.history.length}</summary>${[...t.history].reverse().map(h=>`<article><small>${time(h.at)} · ${esc(h.by)}</small><br><b>${esc(h.action)}</b>　${esc(h.note)}${h.review?'<details><summary>本次预审</summary>'+review(h.review)+'</details>':''}</article>`).join('')}</details>`)
}
async function update(action,payload={}){
 S=await api({action,...payload})
 render()
}
async function switchUser(user,id){
 await update('switch',{user})
 report=library=null
 await go('home')
 if(id)detail(byId(id))
}
function val(id){return $('#'+id).value.trim()}
async function action(a,id){
 switch(a){
 case 'close':return closeDrawer()
 case 'menu':return document.body.classList.toggle('open')
 case 'refresh':S=await api();render();return toast('已更新')
 case 'inbox':case 'approvals':case 'library':return go(a)
 case 'tab':tab=id;return render()
 case 'dept':return go('tasks','all',id)
 case 'metric':return go('tasks',id)
 case 'expand':return go('tasks',tab)
 case 'allTasks':return go('tasks')
 case 'reset':return go(page)
 case 'detail':return detail(byId(id))
 case 'notice':{
  const n=notices().find(n=>n.id===id)
  if(!n.read)await update('read',{noticeId:id})
  if(n.itemId)detail(byId(n.itemId))
  return
 }
 case 'compose':return compose()
 case 'apply':return application()
 case 'extract':case 'manual':{
  const result=a==='manual'?{engine:'手动填写',drafts:[{}]}:await api({action:a,text:val('instruction')})
  if(!result.drafts.length)throw Error('未提取到任务，请补充指令或手动填写')
  drafts=result.drafts.map(d=>({...d,requestId:uuid()}));draftIndex=0;draftEngine=result.engine
  return draftForm()
 }
 case 'skip':draftIndex++;return draftForm()
 case 'asBoss':return switchUser('徐总',current.id)
 case 'asOwner':return switchUser(current.owner,current.id)
 case 'summary':await go('reports');a='day'
 case 'day':case 'week':
  report=await api({action:'report',period:a});period=a;return render()
 }
 if(!current)return
 const body={id:current.id,version:current.version}
 if(a==='submit')body.result=val('result')
 else body.note=val('note')
 if(a==='progress')Object.assign(body,{progress:$('#progress').valueAsNumber,blocker:val('blocker')})
 if(a==='accept'&&!confirm('确认已人工核对材料并通过？'))return
 await update(a,body)
 detail(byId(body.id));toast(a==='remind'?'站内催办已发出':'已更新记录')
}
async function run(work){
 if(busy)return
 busy=true
 const surface=drawer.open?drawer:$('#shell')
 surface.inert=true
 const timer=setTimeout(()=>toast('正在处理，请稍候…'),400)
 try{
  await work()
  if($('#toast').textContent==='正在处理，请稍候…')$('#toast').hidden=true
 }catch(e){
  if($('#who')&&S)$('#who').value=S.user
  toast(e.message||'未完成，请刷新后核对')
 }finally{
  clearTimeout(timer);surface.inert=false;busy=false
 }
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button')
 if(!b||(!b.dataset.page&&!b.dataset.act))return
 if(b.dataset.act!=='menu')document.body.classList.remove('open')
 run(()=>b.dataset.page?go(b.dataset.page):action(b.dataset.act,b.dataset.id))
})
document.addEventListener('input',e=>{
 if(e.target.id==='search'){query=e.target.value;filteredList()}
})
document.addEventListener('change',e=>{
 const {id,value}=e.target
 if(id==='who')return run(()=>switchUser(value))
 if(id==='type')return application(value)
 if(id==='file')return run(async()=>{
  const f=e.target.files[0]
  if(!f)return
  if(['image/jpeg','image/png'].includes(f.type)){
   const output=$('#result')
   if(f.size>8000000)throw Error('图片不能超过 8 MB')
   if(!confirm('确认是模拟图片？将发送给千问识别并替换文本，提交前请核对。'))return
   const img=await createImageBitmap(f)
   const scale=Math.min(1,1400/Math.max(img.width,img.height))
   const canvas=document.createElement('canvas')
   canvas.width=img.width*scale
   canvas.height=img.height*scale
   const ctx=canvas.getContext('2d')
   ctx.fillStyle='#fff'
   ctx.fillRect(0,0,canvas.width,canvas.height)
   ctx.drawImage(img,0,0,canvas.width,canvas.height)
   img.close()
   const jpeg=canvas.toDataURL('image/jpeg',0.8).split(',')[1]
   if(jpeg.length>990000)throw Error('图片过大，请裁剪后重试')
   const data=await api({action:'photo',jpeg})
   output.value=data.text
   return toast(data.engine+' 已转录，请核对批号和数量')
  }
  if(!/\.(txt|csv)$/i.test(f.name)||f.size>40000)throw Error('仅支持 40 KB 以内的 TXT、CSV')
  const text=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())
  if(text.length>10000||text.includes('\0'))throw Error('请检查文件内容，最多 1 万字')
  $('#result').value=text
 })
 if(id==='dept')dept=value
 if(id==='owner')owner=value
 if(id==='filter')filter=value
 if($('#rows'))filteredList()
})
document.addEventListener('submit',e=>{
 e.preventDefault()
 const form=e.target
 run(async()=>{
  const applying=form.id==='application'
  const requestId=applying?form.dataset.key:drafts[draftIndex].requestId
  const old=new Set(S.items.map(t=>t.id))
  const fields=Object.fromEntries(new FormData(form))
  await update(applying?'apply':'create',{requestId,...fields})
  const created=S.items.find(t=>!old.has(t.id)&&t.title===fields.title.trim())
  if(!applying&&++draftIndex<drafts.length){
   draftForm();return toast('已下达，请确认下一项')
  }
  if(created)detail(created)
  else await go(applying?'approvals':'tasks')
  toast(applying?'预审已返回，请人工核对':'站内任务已下达')
 })
})
drawer.addEventListener('cancel',e=>{e.preventDefault();if(!busy)closeDrawer()})
drawer.addEventListener('click',e=>{if(!busy&&e.target===drawer&&e.clientX<drawer.getBoundingClientRect().left)closeDrawer()})
async function start(){
 const session=await (await fetch('/api/session')).json()
 if(!session.user){location.replace('/?desk=1');return}
 S=await api()
 render()
 setInterval(async()=>{
  if(document.hidden||busy||drawer.open||document.activeElement.matches('input,select,textarea'))return
  const old=S
  try{
   const latest=await api()
   if(old!==S||busy||drawer.open||document.activeElement.matches('input,select,textarea'))return
   if(latest.user!==S.user){report=library=null;page='home'}
   S=latest;render()
  }catch{toast('暂时无法更新提醒，请手动刷新')}
 },55000)
}
start().catch(e=>{$('#main').textContent=e.message+'。请刷新页面后重试。'})
