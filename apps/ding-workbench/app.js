const $ = selector => document.querySelector(selector)
const filters = {
  all: ['全部', 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'],
  open: ['待执行', 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M12 7v5l3 2'],
  submitted: ['待验收', 'M8 5H5v16h14V5h-3M8 3h8v4H8zM9 14l2 2 4-5'],
  accepted: ['已完成', 'M20 12a9 9 0 1 1-6-8M9 11l3 3 9-10']
}
const actions = {open:'提交结果', submitted:'确认验收', accepted:'查看详情'}
let tasks = []
let filter = 'all'
let current
let requestId
let todoEnabled = false
const syncLabels = {
  pending: '待办同步中',
  synced: '已添加到钉钉待办',
  failed: '待办同步失败',
  unknown: '待办状态未确认',
  done: '钉钉待办已完成',
  off: '仅工作台'
}
const checking = new Set()

function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = bytes[6] & 15 | 64
  bytes[8] = bytes[8] & 63 | 128
  return Array.from(bytes, (b,i) =>
    ([4,6,8,10].includes(i) ? '-' : '') + b.toString(16).padStart(2,'0')).join('')
}

function notice(text) {
  $('#notice').hidden = !text
  $('#notice').textContent = text
}

function deliveryStatus(task) {
  const state = Object.keys(syncLabels).includes(task.sync) ? task.sync : 'unknown'
  const box = element('div', '', 'delivery-status')
  box.append(element('span', syncLabels[state], 'sync ' + state))
  if (['pending','failed','unknown'].includes(state)) {
    const retry = element('button', state === 'failed' ? '重试同步' : '核对状态', 'retry')
    retry.type = 'button'
    retry.disabled = checking.has(task.id)
    retry.onclick = async () => {
      if (checking.has(task.id)) return
      checking.add(task.id)
      retry.disabled = true
      notice('')
      try {
        await api('tasks/' + task.id + '/sync', {})
      } catch {
        notice('暂时无法核对钉钉待办，请稍后再试，勿重复创建任务。')
      } finally {
        checking.delete(task.id)
        retry.disabled = false
      }
      try { await refresh() } catch { notice('无法读取最新状态，请刷新页面。') }
    }
    box.append(retry)
  }
  return box
}
const dialog = $('dialog')

function element(tag, text, className = '') {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = className
  return node
}

async function api(path, data) {
  const response = await fetch('/api/' + path, {
    method: data ? 'POST' : 'GET',
    headers: {'X-Workbench':'1', 'Content-Type':'application/json'},
    body: JSON.stringify(data)
  })
  const value = await response.json()
  if (!response.ok) throw Error(value.error || '请求失败，请刷新重试')
  return value
}

function render() {
  $('#filters').replaceChildren()
  $('#list').replaceChildren()
  for (const [key, [name, path]] of Object.entries(filters)) {
    const button = element('button', '')
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + path + '"/></svg>'
    const count = tasks.filter(task => key === 'all' || task.status === key).length
    button.append(name, element('b', count))
    button.setAttribute('aria-pressed', String(key === filter))
    button.onclick = () => { filter = key; render() }
    $('#filters').append(button)
  }
  const visible = tasks.filter(task => filter === 'all' || task.status === filter)
  if (!visible.length) {
    const empty = $('#empty').content.cloneNode(true)
    empty.querySelector('h2').textContent = tasks.length ? '暂无' + filters[filter][0] + '任务' : '创建你的第一条任务'
    empty.querySelector('p').textContent = '从一项小工作开始，试试提交结果和验收。'
    empty.querySelector('button').onclick = () => show(null, true)
    $('#list').append(empty)
  }
  for (const task of visible) {
    const row = element('article','')
    const info = element('div','')
    info.append(element('h2', task.title), element('time', new Date(task.createdAt).toLocaleString('zh-CN')))
    if (todoEnabled) info.append(deliveryStatus(task))
    const button = element('button', actions[task.status], 'secondary')
    button.onclick = () => show(task)
    row.append(element('span', filters[task.status][0], 'tag ' + task.status), info, button)
    $('#list').append(row)
  }
}

function show(task, sample = false) {
  current = task
  $('form').reset()
  $('#error').textContent = ''
  $('#fields').hidden = $('#title').disabled = Boolean(task)
  $('#proof').hidden = $('#result').disabled = task?.status !== 'open'
  $('#caption').textContent = task ? actions[task.status] : '新建任务'
  $('#confirm').textContent = task ? (task.status === 'accepted' ? '关闭' : actions[task.status]) : '创建任务'
  $('#summary').replaceChildren()
  if (task) {
    if (todoEnabled) {
      $('#summary').append(element('p', syncLabels[task.sync] || syncLabels.unknown))
      if (task.sync === 'synced' && task.status !== 'accepted') {
        $('#summary').append(element('p', '提交后钉钉待办仍保留，确认验收后才会标记完成。'))
      }
    }
    $('#summary').append(element('b', task.title), element('p', task.description))
    if (task.result) $('#summary').append(element('b','执行结果'),element('p',task.result))
  } else {
    requestId = newRequestId()
    $('#summary').append(element('p', todoEnabled
      ? '创建后会给你本人发送一条钉钉待办。'
      : '仅保存到当前工作台，不会发送钉钉待办。'))
    if (sample) {
      $('#title').value = '整理本周客户跟进情况'
      $('#description').value = '汇总本周新增需求，列出下周需要跟进的事项。'
    }
  }
  dialog.showModal()
  $(task ? (task.status === 'open' ? '#result' : '#confirm') : '#title').focus()
}

$('form').onsubmit = async event => {
  event.preventDefault()
  if (current?.status === 'accepted') return dialog.close()
  $('#confirm').disabled = $('#close').disabled = true
  notice('')
  try {
    if (!current) await api('tasks', {requestId, title:$('#title').value, description:$('#description').value})
    else {
      const submit = current.status === 'open'
      await api('tasks/' + current.id + (submit ? '/submit' : '/accept'), submit ? {result:$('#result').value} : {})
    }
    dialog.close()
    filter = 'all'
    try { await refresh() } catch { notice('任务已保存，刷新页面可查看最新状态。') }
  } catch (error) {
    $('#error').textContent = error.message + '。若网络中断，请先刷新核对结果。'
  } finally {
    $('#confirm').disabled = $('#close').disabled = false
  }
}
dialog.oncancel = e => { if ($('#close').disabled) e.preventDefault() }
$('#close').onclick = () => dialog.close()
$('#create').onclick = () => show(null)
$('#date').textContent = new Date().toLocaleDateString('zh-CN', {month:'long', day:'numeric', weekday:'long'})

async function refresh() {
  tasks = (await api('tasks')).tasks.filter(t => !t.kind)
  render()
}
function enablePilot(id) {
  if (!todoEnabled || typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return
  const button = $('#pilot button')
  const status = $('#pilot-status')
  $('#pilot').hidden = false
  button.onclick = async () => {
    button.disabled = true
    status.textContent = '正在核对钉钉待办…'
    try {
      let {task} = await api('tasks', {
        requestId:id,
        title:'【AI 工作台内测】验证待办创建与验收',
        description:'仅本人测试，验收后自动关闭钉钉待办。'
      })
      const path = 'tasks/' + task.id
      if (task.sync === 'synced' && task.status === 'open') {
        task = (await api(path + '/submit', {result:'已核对钉钉待办创建成功'})).task
      }
      if (task.sync === 'synced' && task.status === 'submitted') {
        task = (await api(path + '/accept', {})).task
      }
      status.textContent = task.sync === 'done' && task.status === 'accepted'
        ? '验证通过，已确认钉钉测试待办完成。'
        : '尚未确认完成。' + (syncLabels[task.sync] || syncLabels.unknown) + '，请查看任务列表。'
    } catch {
      status.textContent = '验证结果未确认，请查看任务列表，勿重复创建。'
    }
    filter = 'all'
    try { await refresh() } catch { notice('任务列表读取失败，请刷新页面核对。') }
    button.disabled = false
  }
}

async function init() {
  let session = await api('session')
  const demo = session.mode === 'demo'
  $('#mode').textContent = demo ? '个人预览' : '钉钉内测'
  $('#foot').textContent = '仅本人可见 · AI 尚未接入'
  if (!demo && !session.user) {
    const fail = Error('请在授权的钉钉工作台中重新打开')
    const code = await new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://g.alicdn.com/dingding/dingtalk-jsapi/3.0.43/dingtalk.open.js'
      script.onerror = () => reject(fail)
      script.onload = () => {
        window.dd?.requestAuthCode?.({
          corpId:session.corpId, clientId:session.clientId,
          success:res => resolve(res.code), fail:() => reject(fail)
        })
      }
      setTimeout(() => reject(fail),15000)
      document.head.append(script)
    })
    await api('login',{code})
    session = await api('session')
  }
  todoEnabled = session.mode === 'ding' && session.todoEnabled === true
  $('#delivery').hidden = false
  $('#delivery').classList.toggle('connected', todoEnabled)
  $('#delivery b').textContent = session.pilotOnly ? '单人内测 · 限一次待办验证' : todoEnabled ? '已启用钉钉待办' : demo ? '浏览器预览' : '钉钉待办未启用'
  $('#delivery p').textContent = session.pilotOnly ? '普通任务仅在工作台记录。验证按钮复用同一条测试待办。' : todoEnabled
    ? '新建任务会同步到你的钉钉待办。提交结果后待办仍会保留，确认验收后才会标记完成。'
    : demo ? '仅在当前浏览器会话中保存。这里创建的任务不会发送到钉钉。' : '任务只保存在工作台，不会发送到钉钉。'
  $('#user').textContent = session.user.name
  await refresh()
  if (new URLSearchParams(location.search).has('desk')) return location.replace('/desk')
  if (new URLSearchParams(location.search).has('fde')) return location.replace('/fde'+location.search)
  enablePilot(session.pilotCheckId)
  $('#create').disabled = false
  const linkedId = new URLSearchParams(location.search).get('task')
  if (linkedId) {
    const linked = tasks.find(task => task.id === linkedId)
    if (linked) show(linked)
    else notice('当前账号下找不到该任务，请检查待办链接和登录组织。')
  }
}
init().catch(error => {
  $('#notice').hidden = false
  $('#notice').textContent = error.message + '。请刷新后重试。'
})
