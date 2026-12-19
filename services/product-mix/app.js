'use strict';
const $ = id => document.getElementById(id);
let nextRead = 0;
let state, draft, dirty = false, pending = false, reading = false;
let assets = new Map();
const statusNames = { pending: '待复核', paused: '已暂停', ready: '可混剪', done: '已完成', failed: '交付失败', running: '生产中', queued: '排队中' };

function node(tag, label = '', cls = '') {
  const el = document.createElement(tag);
  el.textContent = label;
  el.className = cls;
  return el;
}
function button(label, handler) {
  const el = node('button', label);
  el.type = 'button';
  el.onclick = handler;
  return el;
}
function options(list, chosen, label) {
  const el = node('select');
  el.setAttribute('aria-label', label);
  for (const a of list) el.add(new Option(a.name, a.id, false, a.id === chosen));
  return el;
}
async function request(route, body) {
  const r = await fetch('/api/' + route, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  } : {});
  const data = await r.json();
  if (!r.ok || (route !== 'state' && data.error)) throw Error(data.error || '请求失败');
  return data;
}
function showError(e) {
  const box = $($('editor').open ? 'dialogError' : 'error');
  box.textContent = e.message;
  box.scrollIntoView({block:'nearest'});
}
async function act(fn) {
  if (pending) return;
  pending = true;
  $('dialogError').textContent = $('error').textContent = '';
  document.body.inert = true;
  $('editor').inert = true;
  try { await fn(); }
  catch (e) { showError(e); }
  finally {
    pending = false;
    document.body.inert = false;
    $('editor').inert = false;
  }
}
function pane(name) {
  for (const b of document.querySelectorAll('[data-pane]')) {
    const selected = b.dataset.pane === name;
    b.setAttribute('aria-pressed', String(selected));
    $(b.dataset.pane).hidden = !selected;
  }
}
for (const b of document.querySelectorAll('[data-pane]')) b.onclick = () => pane(b.dataset.pane);

function rows() {
  const query = $('search').value.trim().toLowerCase();
  const matches = [...assets.values()].filter(a =>
    (!$('filter').value || a.status === $('filter').value) &&
    [a.name, a.slot, a.transcript, a.topic, a.id].join(' ').toLowerCase().includes(query));
  const body = $('assets');
  body.replaceChildren();
  for (const a of matches) {
    const row = body.insertRow();
    row.insertCell().append(node('strong', a.slot), node('small', a.name),node('small', 'v' + a.version + ' · 已用 ' + a.uses + ' 次'));
    row.insertCell().append(node('div', a.transcript || '等待补充文案','excerpt'));
    row.insertCell().append(node('b',a.topic || '—'), node('small',[a.role,a.audience].filter(Boolean).join(' · ')));
    row.insertCell().append(node('span', Number(a.duration).toFixed(1)+' 秒'), node('small',a.lufs == null ? '响度未知' : a.lufs+' LUFS'));
    row.insertCell().append(node('span', statusNames[a.status], 'tag '+a.status),node('small',a.issues.length ? a.issues.length+' 项提示' : ''));
    row.insertCell().append(button('查看 / 编辑', () => editAsset(a)));
  }
  if (!matches.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 6;
    cell.append(node('p',assets.size ? '没有符合条件的素材' : '在分组文件夹中添加视频，再点击「扫描新增素材」','empty'));
  }
}
$('search').oninput = $('filter').onchange = rows;

function batches(items) {
  $('batches').replaceChildren();
  for (const batch of items) {
    const card = node('article');
    const bar = node('div','','row');
    const meter = node('progress');
    meter.max = batch.count || 1;
    meter.value = batch.completed;
    bar.append(node('b',batch.id),node('span',statusNames[batch.status],'tag '+batch.status),meter,node('span',batch.completed+' / '+batch.count));
    if (batch.status === 'failed') bar.append(button('重试',()=>act(async()=>{
      await request('retry',{id:batch.id});
      await refresh();
    })));
    card.append(bar,node('p',batch.path || ''),node('div',batch.error || '','warning'));
    if (batch.status === 'done') {
      for (let i=1;i<=batch.count;i++) card.append(button('播放 '+i,()=>{
        showPlayer(batch.id+' · '+i,'/output/'+encodeURIComponent(batch.id)+'/'+i);
      }));
    }
    $('batches').append(card);
  }
  if (!items.length) $('batches').append(node('p','确认组合后，批次进度会显示在这里。','empty'));
}
function invalidate() {
  dirty = true;
  $('checked').checked = false;
  $('checked').disabled = $('confirm').disabled = true;
  $('total').textContent = draft.plans.length+' 条 · 请重新预审';
}
async function refresh() {
  const read = ++nextRead;
  const data = await request('state');
  if (read !== nextRead) return;
  $('progress').textContent = data.progress || (data.busy ? '正在处理…' : '本地服务已连接');
  $('scan').disabled = !!data.scanning;
  $('product').textContent = data.product;
  $('source').textContent = data.source;
  $('delivery').textContent = data.delivery;
  if (data.error) $('error').textContent = data.error;
  else if ($('error').textContent === state?.error) $('error').textContent = '';
  const changed = JSON.stringify(data.assets) !== JSON.stringify(state?.assets);
  if (changed) {
    assets = new Map(data.assets.map(a=>[a.id,a]));
    rows();
    if (draft && draft.plans.flat().some(id=>assets.get(id)?.revision !== draft.versions[id])) invalidate();
  }
  if (changed || JSON.stringify(state?.report)!==JSON.stringify(data.report)) {
    $('report').querySelector('ul').replaceChildren(...data.report.map(text=>node('li',text)));
    $('report').hidden = !data.report.length;
  }
  if (changed || JSON.stringify(state?.batches)!==JSON.stringify(data.batches)) {
    batches(data.batches);
    const count = status=>data.assets.filter(a=>a.status === status).length;
    $('stats').replaceChildren(...[['现有素材',assets.size],['待复核',count('pending')],['可混剪',count('ready')],['生产批次',data.batches.length]].map(([label,n])=>{
      const item=node('div');
      item.append(node('small',label),node('b',n));
      return item;
    }));
  }
  state = data;
}
$('scan').onclick = ()=>act(async()=>{await request('scan',{});await refresh();});
const player = $('video');
$('close').onclick = ()=>$('editor').close();
$('editor').onclose = ()=>{
  player.onended=null;
  player.removeAttribute('src');
  player.load();
};
function showPlayer(title,url,mode='single') {
  $('title').textContent=title;
  $('dialogError').textContent='';
  $('edit').hidden=mode!=='edit';
  $('watch').hidden=mode!=='sequence';
  player.src=url;
  if (!$('editor').open) $('editor').showModal();
}
function editAsset(a) {
  showPlayer(a.name,'/media/'+a.id,'edit');
  const form=$('edit');
  $('issues').replaceChildren(...a.issues.map(text=>node('li',text)));
  const keys=['slot','transcript','topic','evidence','status'];
  for(const key of keys) form.elements[key].value=a[key] || '';
  form.onsubmit=e=>{
    e.preventDefault();
    act(async()=>{
      const fields=Object.fromEntries(new FormData(form));
      if(fields.status==='ready' && (!fields.transcript.trim() || (a.issues.length && !fields.evidence.trim()))) throw Error('请补齐文案，并为需核实的提示填写依据。');
      await request('edit',{...fields,id:a.id,revision:a.revision});
      $('editor').close();
      await refresh();
    });
  };
}
function sequence(plan) {
  let index=0;
  function play() {
    const asset=assets.get(plan[index]);
    if(!asset) return $('editor').close();
    showPlayer('逐段预览 '+(index+1)+' / '+plan.length+' · '+asset.slot,'/media/'+asset.id,'sequence');
    $('caption').textContent=asset.transcript;
    $('next').disabled=index===plan.length-1;
    player.play().catch(()=>{});
  }
  player.onended=$('next').onclick=()=>{if(index+1<plan.length){index++;play();}};
  play();
}

function renderDraft(data) {
  draft=data;
  dirty=false;
  const box=$('plans');
  box.replaceChildren();
  $('approval').hidden=!data.plans.length;
  $('total').textContent=data.plans.length+' 条待确认';
  $('checked').checked=$('checked').disabled=false;
  $('confirm').disabled=true;
  if(!data.plans.length) box.append(node('p','暂无新组合，请检查可混剪素材和分组。','empty'));
  data.plans.forEach((plan,i)=>{
    const card=node('article');
    const bar=node('div','','row');
    bar.append(node('b','候选 '+(i+1)),button('逐段预览',()=>sequence(plan)),button('移除',()=>{
      data.plans.splice(i,1);
      data.warnings.splice(i,1);
      renderDraft(data);
      invalidate();
    }));
    const parts=node('div','','parts');
    const copy=node('p');
    const warning=node('div',(data.warnings[i]||[]).join(' · '),'warning');
    const update=()=>{copy.textContent=plan.map(id=>assets.get(id)?.transcript||'素材已更新').join(' ');};
    plan.forEach((id,j)=>{
      const slot=assets.get(id)?.slot;
      const label=node('label',slot || '失效');
      const select=options([...assets.values()].filter(a=>a.slot===slot && a.status==='ready'),id,slot || '失效');
      select.onchange=()=>{
        plan[j]=select.value;
        if(!Object.hasOwn(data.versions,select.value)) data.versions[select.value]=assets.get(select.value).revision;
        invalidate();
        warning.textContent='待重新预审';
        update();
      };
      label.append(select);parts.append(label);
    });
    update();
    card.append(bar,parts,copy,warning);
    box.append(card);
  });
}
$('plan').onclick=()=>act(async()=>{
  if(!$('limit').reportValidity()) return;
  renderDraft(await request('plan',{limit:$('limit').valueAsNumber}));
});
function reviewed(data) {
  const versions=Object.fromEntries(data.plans.flat().map(id=>[id,data.versions[id]]));
  return {plans:data.plans,versions};
}
$('review').onclick=()=>act(async()=>renderDraft(await request('review',reviewed(draft))));
$('checked').onchange=()=>{$('confirm').disabled=dirty || !$('checked').checked;};
$('confirm').onclick=()=>act(async()=>{
  if(dirty || !$('checked').checked) return;
  await request('confirm',{...reviewed(draft),reviewed:true});
  renderDraft({plans:[],versions:{},warnings:[]});
  pane('history');
  await refresh();
});
$('export').onclick=()=>act(async()=>{
  const metadata=state.assets.map(({id,name,slot,topic,status,transcript,revision})=>({id,name,slot,topic,status,transcript,revision}));
  const data={schemaVersion:1,product:state.product,assets:metadata,plans:draft?.plans || []};
  const link=node('a');
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  link.download='混剪清单.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
});
$('load').onclick=()=>$('file').click();
$('file').onchange=()=>act(async()=>{
  const file=$('file').files[0];
  $('file').value='';
  if(!file) return;
  if(file.size>8388608) throw Error('清单不能超过 8 MB');
  const data=JSON.parse(await file.text());
  if(data.schemaVersion!==1 || !state || data.product!==state.product || !Array.isArray(data.assets) ||
    !Array.isArray(data.plans) || !data.plans.length || data.plans.length>200 ||
    data.plans.some(plan=>!Array.isArray(plan) || !plan.length || !plan.every(id=>assets.has(id)))) {
    throw Error('请导入当前商品的组合清单，确认其中的素材 ID 均存在。');
  }
  const versions=Object.fromEntries(data.assets.map(a=>[a.id,a.revision]));
  renderDraft(await request('review',{plans:data.plans,versions}));
});
renderDraft({plans:[],versions:{},warnings:[]});
async function poll(){
  if(!pending && !reading){
    reading=true;
    try {await refresh();}
    catch(e){$('progress').textContent='同步失败 · '+e.message;}
    finally {reading=false;}
  }
  setTimeout(poll,3000);
}
poll();
