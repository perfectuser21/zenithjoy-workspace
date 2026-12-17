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
    $('#summary').append(element('b', task.title), element('p', task.description))
    if (task.result) $('#summary').append(element('b','执行结果'),element('p',task.result))
  } else {
    $('#summary').append(element('p','执行与验收均由本人完成'))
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
  try {
    if (!current) await api('tasks', {title:$('#title').value, description:$('#description').value})
    else {
      const submit = current.status === 'open'
      await api('tasks/' + current.id + (submit ? '/submit' : '/accept'), submit ? {result:$('#result').value} : {})
    }
    dialog.close()
    filter = 'all'
    await refresh()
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
  tasks = (await api('tasks')).tasks
  render()
}
async function init() {
  let session = await api('session')
  const demo = session.mode === 'demo'
  $('#mode').textContent = demo ? '个人预览' : '钉钉内测'
  $('#foot').textContent = (demo ? '预览任务仅当前浏览器会话可见' : '仅本人可见') + ' · 不发送钉钉待办 · AI 尚未接入'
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
  $('#user').textContent = session.user.name
  await refresh()
  $('#create').disabled = false
}
init().catch(error => {
  $('#notice').hidden = false
  $('#notice').textContent = error.message + '。请刷新后重试。'
})
