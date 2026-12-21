import {setTimeout as sleep} from 'node:timers/promises'

// Serialized to the isolated tab. Identity and action are evaluated in the same JS turn.
function interact(scope, action, arg) {
  const body = document.body?.innerText || ''
  const visible = el => el.offsetWidth > 0 && el.offsetHeight > 0 && getComputedStyle(el).visibility === 'visible'
  const all = selector => [...document.querySelectorAll(selector)].filter(visible)
  const field = (selector,expected) => {
    const values=all(selector).map(el=>el.innerText.trim().match(/^ID[:：]\s*(\d+)$/)?.[1]).filter(Boolean)
    if (values.length && (values.length!==1 || values[0]!==expected)) return 'changed'
    return values.length===1
  }
  const account=field('.account-info-box .shop-name',scope.account)
  const plan=field('.oc-promotion-key-info-bar-text-con',scope.plan)
  if (account==='changed' || plan==='changed') return 'scope_changed'
  if (!account || !plan) return false
  if (!body.includes('投放状态：投放中')) return false
  if (all('[role=dialog],.ovui-drawer').length || body.includes('已选择 ')) return 'dialog_open'
  const click = nodes => {
    if (nodes.length>1) return 'ambiguous'
    const el = nodes[0]
    if (!el || el.closest('[disabled],[aria-disabled=true],.disabled') || getComputedStyle(el).pointerEvents==='none') return false
    el.click()
    return true
  }
  const dateInputs = all('input[placeholder*=日期]')
  const dates = dateInputs.map(el=>el.value)
  const rangeOK = dates.length===2 && dates.every((d,i)=>d===scope.dates[i])
  if (action === 'materials') {
    if (!body.includes('保障历史')) return false
    const matches = all('*').filter(el=>el.innerText?.trim()==='素材')
    return click(matches.filter(el=>!matches.some(x=>x!==el && el.contains(x))))
  }
  if (action === 'retry') {
    if (!rangeOK || !body.includes('添加视频') || !body.includes('暂无数据') ||
        !body.includes('获取素材列表失败') || body.includes('素材ID') || body.includes('加载中...')) return false
    return click([dateInputs[0]])
  }
  if (action === 'calendar') {
    if (!body.includes('添加视频') || body.includes('加载中...') || dateInputs.length!==2) return false
    return rangeOK ? 'ready' : click([dateInputs[0]])
  }
  if (action === 'previous' || action === 'date') {
    const cells = all('td.ovui-date__cell').filter(el=>el.title===arg && !el.className.includes('disabled'))
    const current = cells.filter(el=>el.classList.contains('ovui-date__cell--inview'))
    if (action === 'previous') return current.length ? 'ready' : click(all('.ovui-date__header-prev-month'))
    return click((current.length ? current : cells).flatMap(el=>[...el.querySelectorAll('span')].filter(visible)))
  }
  if (!rangeOK || body.includes('加载中...') || !body.includes('添加视频')) return false
  const controls = all('input').filter(el=>/^\d+条\/页$/.test(el.value))
  if (action === 'size') {
    if (!controls.length && /共\s*[1-9]\d?\s*个视频/.test(body)) return 'ready'
    return controls.length===1 && controls[0].value==='100条/页' ? 'ready' : click(controls)
  }
  if (action === 'resize') return click(all('.ovui-option__content').filter(el=>el.innerText.trim()==='100条/页'))
  const pages = all('.ovui-page-turner__item--active')
  const index = pages.length===1 ? Number(pages[0].innerText) : null
  if (action === 'jump' && (index===arg-1 || (arg===1 && index>1))) {
    return click(all('.ovui-page-turner li').filter(el=>el.innerText.trim()===String(arg)))
  }
  if (action !== 'read') return false
  const headers = all('tr').filter(t=>t.innerText.includes('整体消耗') && t.innerText.includes('审核状态'))
 const expected='|视频|操作|素材类型|审核状态|商品信息|标签|创建时间|整体展示次数|整体点击次数|整体点击率|整体转化率|整体消耗(元)|整体成交订单数|整体成交金额(元)|整体支付ROI|整体成交订单成本(元)|用户实际支付金额(元)|整体千次展现费用(元)|整体点击单价(元)|智能优惠券金额(元)|电商平台补贴金额(元)|综合成本(元)|1小时净成交综合营销ROI|1小时净成交单均综合成本(元)|预估达人佣金(元)|1小时净成交ROI|1小时净成交金额(元)|1小时净成交订单数|1小时净成交单均成本(元)|1小时净成交金额结算率|1小时内退款率'
  if (headers.length!==1 || Array.from(headers[0].cells,c=>c.innerText.trim()).join('|')!==expected) return false
  const totals = [...body.matchAll(/共\s*([\d,]+)\s*个视频/g)]
  if (totals.length!==1) return false
  const total = Number(totals[0][1].replaceAll(',',''))
  const rows = all('tr').filter(t=>t.innerText.includes('素材ID')).map(t=>Array.from(t.cells,c=>c.innerText))
  // Video IDs can appear well before product and moderation cells settle.
  if (rows.some(r=>!r[5]?.match(/ID[:：]\s*\d+/) || !/^(审核|未审核|未送审)/.test(r[4]?.trim()))) return false
  return {total,page:!pages.length && total===rows.length ? 1 : index,dates,rows}
}

export async function capture(page, scope, onPage) {
  if (![scope.account,scope.product,scope.plan].every(i=>typeof i==='string' && /^\d{16,22}$/.test(i)) ||
      !Array.isArray(scope.dates) || scope.dates.length!==2 || !scope.dates.every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) &&
        Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d)) {
    throw Error('计划范围无效')
  }
  const expires = Date.now() + 360000
  const guarded = async (action,arg) => {
    const value=await page.run(interact,scope,action,arg)
    if (['scope_changed','dialog_open','ambiguous'].includes(value)) {
      throw Object.assign(Error('页面身份变化、弹窗或控件不唯一 '+action),{code:value})
    }
    return value
  }
  const run = async (action,arg,accept=Boolean) => {
    const timeout = {materials:210000, calendar:90000, read:95000}[action] ?? 22000
    const deadline = Math.min(expires, Date.now() + timeout)
    if (deadline <= Date.now()) throw Error('采集超时')
    do {
      const value = await guarded(action,arg)
      if (value && accept(value)) return value
      await sleep(350)
    } while (Date.now()<deadline)
    throw Object.assign(Error('身份、控件或页面回读超时 '+action),{code:'timeout'})
  }
  const membership = rows=>rows.map(r=>r[1]?.match(/素材ID[:：]\s*(\d+)/)?.[1]).sort().join(',')
  let refreshed
  const old = page.managed && await guarded('read')
  if (old) {
    if (old.page!==1 || old.total<=100 || old.total>500 || old.rows.length!==100 ||
        !old.rows.every(r=>r[5]?.match(/ID[:：]\s*(\d+)/)?.[1]===scope.product)) throw Error('专用页不可用')
    await run('jump',2)
    refreshed = await run('read',2,s=>s.page===2 && s.rows.length && !old.rows.some(r=>r[1]===s.rows[0][1]))
    await run('jump',1)
  } else {
    if (!page.managed) await run('materials')
    const chooseDates = page.managed ? await run('retry') : await run('calendar') !== 'ready'
    if (chooseDates) {
      const [start,end] = scope.dates
      await sleep(400)
      if (start.slice(0,7)!==end.slice(0,7)) {
        await run('previous',start)
        await sleep(500)
      }
      for (const d of scope.dates) {
        await run('date',d)
        await sleep(400)
      }
      await sleep(1100)
    }
    if (await run('size') !== 'ready') {
      await run('resize')
      await sleep(1400)
    }
  }
  const rows = []
  const seen = new Set()
  let total
  for (let i=1;i<=5;i++) {
    const state = await run('read',i,s=>s.page===i && s.total>0 && s.total<=500 &&
      s.dates.join()===scope.dates.join() && s.rows.length===Math.min(100,s.total-rows.length) &&
      s.rows.length>0 && !rows.some(r=>r[1]===s.rows[0][1]))
    if (i===2 && refreshed && membership(refreshed.rows)!==membership(state.rows)) throw Error('第二页素材变化')
    total ??= state.total
    if (total!==state.total) throw Error('素材总数变化')
    for (const r of state.rows) {
      const id = r[1]?.match(/素材ID[:：]\s*(\d{16,22})\b/)?.[1]
      if (r.length!==32 || !id || seen.has(id) ||
          r[5]?.match(/ID[:：]\s*(\d+)/)?.[1]!==scope.product ||
          !/^(?:审核通过(?:可优化)?|审核不通过|审核中|未审核|未送审)$/.test(r[4]?.split('\n')[0]?.trim())) {
        throw Error('素材重复、商品不符或字段无效')
      }
      seen.add(id)
      rows.push(r)
    }
    await onPage(state)
    if (rows.length===total) {
      if (page.managed && i>1) {
        await run('jump',1)
        const first=await run('read',1,s=>s.page===1 && s.total===total && s.rows.length===100)
        if (membership(first.rows)!==membership(rows.slice(0,100))) throw Error('第一页素材变化')
      }
      return rows
    }
    await run('jump',i+1)
  }
  throw Error('素材缺页')
}
