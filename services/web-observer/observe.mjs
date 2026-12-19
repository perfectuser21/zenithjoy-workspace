// Executed in the tab. Never use text from filenames or the full page as a control.
function inspect(scope,state,labels,clipAt) {
  const all = selector => [...document.querySelectorAll(selector)].filter(e =>
    e.offsetWidth!==0 && e.offsetHeight!==0 && getComputedStyle(e).visibility==='visible')
  const body=document.body.innerText
  if (body.includes('已选择 ') || all('[role=dialog],.ovui-drawer').length) return null
  const field = (selector,expected) => {
    const values=all(selector).map(el=>el.innerText.trim().match(/^ID[:：]\s*(\d+)$/)?.[1]).filter(Boolean)
    return values.length===1 && values[0]===expected
  }
  if (!field('.account-info-box .shop-name',scope.account) ||
      !field('.oc-promotion-key-info-bar-text-con',scope.plan)) return null
  const dates=all('input[placeholder*=日期]').map(el=>el.value)
  const rows=all('tr').filter(t=>t.innerText.includes('素材ID'))
  const total=Number(body.match(/共\s*([\d,]+)\s*个视频/)?.[1]?.replaceAll(',',''))
  const index=Number(document.querySelector('.ovui-page-turner__item--active')?.innerText)
  if (total!==state.total ||
      (index || (total===rows.length?1:0))!==state.page ||
      dates.join()!==scope.dates.join() || dates.join()!==state.dates.join() ||
      rows.length!==state.rows.length || !rows.length || body.includes('加载中...')) return null
  const controls=Object.fromEntries(labels.map(k=>[k,0]))
  const ambiguous=[]
  for (const [i,tr] of rows.entries()) {
    if (tr.cells.length!==32 || [...tr.cells].some((c,j)=>c.innerText!==state.rows[i][j])) return null
    const found=new Map()
    for (const j of [2,4]) {
      const cell=tr.cells[j]
      for (const el of cell.querySelectorAll('*')) {
        const key=el.innerText?.trim()
        if (!labels.includes(key) || !el.getClientRects().length ||
            el.closest('[disabled],[aria-disabled=true],[hidden]') ||
            [...el.children].some(c=>c.innerText?.trim()===key)) continue
        const style=getComputedStyle(el)
        if (style.visibility!=='visible' || style.opacity==='0' || style.pointerEvents==='none') continue
        if (!found.has(key)) found.set(key,[])
        found.get(key).push(j)
      }
    }
    for (const [key,columns] of found) {
      if (columns.length===1) controls[key]++
      else ambiguous.push([i,columns[0]])
    }
  }
  const result={controls,ambiguous}
  if (clipAt) {
    const [i,j]=clipAt
    const cell=rows[i].cells[j]
    const {x,y,width,height}=cell.getBoundingClientRect()
    if (x>=0 && y>=0 && width>0 && height>0 && width<=480 && height<=240 &&
        x+width<=innerWidth && y+height<=innerHeight &&
        cell.contains(document.elementFromPoint(x+width/2,y+height/2))) {
      result.clip={x:x+scrollX,y:y+scrollY,width,height}
    }
  }
  return result
}

function focusRow(id) {
  const matches=[...document.querySelectorAll('tr')].filter(r=>r.offsetWidth &&
    r.cells[1]?.innerText.match(/素材ID[:：]\s*(\d+)/)?.[1]===id)
  return matches.length===1 ? matches[0] : null
}

const labels=['审核建议','删除','编辑','一键修复']
export async function observe(page,scope,state,allowImage=true) {
  const ids=state.rows.map(row=>row[1]?.match(/素材ID[:：]\s*(\d+)/)?.[1])
  if (!ids.every(Boolean) || ids.length!==new Set(ids).size ||
      state.rows.some(row=>row.length!==32 || row[5].match(/ID[:：]\s*(\d+)/)?.[1]!==scope.product))
    throw Error('素材身份或商品不一致')
  const id=ids.includes(scope.focusId)?scope.focusId:ids[0]
  const index=ids.indexOf(id)
  const start=await page.run(inspect,scope,state,labels)
  if (!start) throw Error('观察前页面范围变化')
  let nodes
  try { nodes=await page.ax(focusRow,id) } catch { nodes=[] }
  const row=nodes.find(n=>n.role?.value==='row')
  const cells=(row?.childIds||[]).map(key=>nodes.find(n=>n.nodeId===key && n.role?.value==='cell'))
  const axCells=cells.filter(Boolean).length
  const axId=cells[1]?.name?.value?.match(/素材ID[:：]\s*(\d+)/)?.[1]
  const axStatus=cells[4]?.name?.value?.trim().split(/\s/)[0]
  if ((axId && axId!==id) || (axStatus && axStatus!==state.rows[index][4].trim().split(/\s/)[0]))
    throw Error('无障碍树与页面身份或审核状态不符')
  const ambiguous=start.ambiguous.length
  const review=Boolean(ambiguous || axCells!==32 || !axId || !axStatus)
  const clipAt=review ? start.ambiguous[0] || [index,4] : null
  const end=await page.run(inspect,scope,state,labels,clipAt)
  if (!end || JSON.stringify(start)!==JSON.stringify({controls:end.controls,ambiguous:end.ambiguous}))
    throw Error('观察后页面范围或候选变化')
  const summary={page:state.page,rows:ids.length,controls:end.controls,axCells,ambiguous,review}
  if (allowImage && review && end.clip) {
    const image=await page.screenshot(end.clip)
    const after=await page.run(inspect,scope,state,labels,clipAt)
    if (JSON.stringify(after)!==JSON.stringify(end)) throw Error('局部取证范围变化')
    return {summary,image}
  }
  return {summary}
}
