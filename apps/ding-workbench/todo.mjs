// An ambiguous create may already have succeeded. Only a pre-write failure can retry it.
export async function syncTodo(task, env, unionId, transport, create, complete) {
  let wrote = false
  try {
    if (!unionId) throw Error()
    const token = await transport('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(6000),
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({appKey:env.DING_APP_KEY,appSecret:env.DING_APP_SECRET})
    })
    if (!token.ok) throw Error()
    const {accessToken} = await token.json()
    if (!accessToken) throw Error()
    const actor = encodeURIComponent(unionId)
    const base = 'https://api.dingtalk.com/v1.0/todo/users/'+actor+'/tasks'
    async function call(method, path, body) {
      if (method !== 'GET') wrote = true
      const response = await transport(base+path,{
        method, redirect:'error', signal:AbortSignal.timeout(6000),
        headers:{'Content-Type':'application/json','x-acs-dingtalk-access-token':accessToken},
        body:JSON.stringify(body)
      })
      if (!response.ok) throw Error()
      return response.json()
    }
    async function read() {
      const remote = await call('GET','/sources/'+task.id)
      if (!remote.id || remote.sourceId !== task.id || remote.creatorId !== unionId ||
          remote.executorIds?.length !== 1 || remote.executorIds[0] !== unionId ||
          typeof remote.done !== 'boolean') throw Error()
      return remote
    }
    const operator = '?operatorId='+actor
    if (create) {
      const target = new URL(env.DING_TASK_URL)
      target.searchParams.set('task',task.id)
      if (task.kind) target.searchParams.set('fde','1')
      const url = env.DING_AGENT_ID
        ? 'dingtalk://dingtalkclient/action/openapp?'+new URLSearchParams({
          corpid:env.DING_CORP_ID,container_type:'work_platform',app_id:'0_'+env.DING_AGENT_ID,redirect_type:'jump',redirect_url:target.href
        }) : target.href
      await call('POST',operator,{
        subject:task.title, sourceId:task.id, creatorId:unionId, executorIds:[unionId],
        detailUrl:{appUrl:url,pcUrl:url}
      })
    }
    const remote = await read()
    if (task.status !== 'accepted') return remote.done ? 'unknown' : 'synced'
    if (remote.done) return 'done'
    if (!complete) return 'unknown'
    await call('PUT','/'+encodeURIComponent(remote.id)+operator,{done:true})
    return (await read()).done ? 'done' : 'unknown'
  } catch {
    return create && !wrote ? 'failed' : 'unknown'
  }
}
