import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const repo = 'perfectuser21/zenithjoy-workspace'
const sha = /^[0-9a-f]{40}$/
const slot = 20 * 60_000
const query = `query($endCursor: String) {
  repository(owner:"perfectuser21", name:"zenithjoy-workspace") {
    nameWithOwner
    ref(qualifiedName:"refs/heads/main") { target { oid ... on Commit { committedDate } } }
    pullRequests(states:OPEN, baseRefName:"main", first:50, after:$endCursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number body state baseRefName headRepository { nameWithOwner } headRefName headRefOid
        isDraft mergeable reviewDecision autoMergeRequest { enabledAt }
        headRef {
          target { oid ... on Commit { committedDate statusCheckRollup { state } } }
          compare(headRef:"refs/heads/main") { aheadBy }
        }
      }
    }
  }
}`

function read() {
  return JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', 'graphql',
    '--paginate', '--slurp', '-f', 'query=' + query], { timeout: 45_000, maxBuffer: 16 << 20 }))
}

function batch(pr) {
  const lines = pr.body.split(/\r?\n/).filter(line => /^PStack-Batch:/.test(line))
  if (!lines.length) return null
  const tag = /^PStack-Batch: ([a-z0-9][a-z0-9-]{0,63})$/.exec(lines[0])
  if (lines.length !== 1 || !tag) throw Error('ambiguous batch')
  return tag[1]
}

export function decide(pages, number, head, now = Date.now()) {
  const main = pages[0].data.repository.ref.target
  const elapsed = now - Date.parse(main.committedDate)
  if (!sha.test(main.oid) || !(elapsed >= 0) || !sha.test(head)) throw Error('invalid revision')
  const open = new Map()
  for (const [i, page] of pages.entries()) {
    const r = page.data.repository
    const { nodes, pageInfo } = r.pullRequests
    if (page.errors || r.nameWithOwner !== repo || r.ref.target.oid !== main.oid ||
        pageInfo.hasNextPage !== (i < pages.length - 1)) throw Error('incomplete snapshot')
    for (const pr of nodes) {
      if (pr.headRepository?.nameWithOwner !== repo || !/^cp-[a-z0-9-]+$/.test(pr.headRefName)) continue
      if (!Number.isSafeInteger(pr.number) || pr.number < 1 || open.has(pr.number) ||
          pr.state !== 'OPEN' || pr.baseRefName !== 'main') throw Error('unstable PR list')
      open.set(pr.number, pr)
    }
  }
  const own = open.get(number)
  if (own?.headRefOid !== head) throw Error('closed, foreign or stale candidate')
  const tag = batch(own)
  const result = (action, leader = null) => ({ action, leader, batch: tag, main: main.oid, number, head })
  if (!tag) return result('unbatched')
  const current = [], ready = []
  for (const pr of open.values()) {
    if (!pr.body.split(/\r?\n/).includes('PStack-Batch: ' + tag) || batch(pr) !== tag) continue
    const { target, compare } = pr.headRef
    const state = target.statusCheckRollup?.state
    const age = now - Date.parse(target.committedDate)
    if (!sha.test(target.oid) || target.oid !== pr.headRefOid || !(age >= 0) ||
        !Number.isSafeInteger(compare.aheadBy) || compare.aheadBy < 0 ||
        typeof pr.isDraft !== 'boolean' ||
        ![null, 'REVIEW_REQUIRED', 'APPROVED', 'CHANGES_REQUESTED'].includes(pr.reviewDecision) ||
        !['UNKNOWN', 'CONFLICTING', 'MERGEABLE'].includes(pr.mergeable) ||
        (target.statusCheckRollup !== null && !['EXPECTED', 'PENDING', 'SUCCESS', 'FAILURE', 'ERROR'].includes(state))) throw Error('invalid candidate snapshot')
    if (pr.isDraft || ['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(pr.reviewDecision) || pr.mergeable === 'CONFLICTING' ||
        state === 'FAILURE' || state === 'ERROR') continue
    if (compare.aheadBy === 0) {
      if (age < 3 * slot) current.push(pr.number)
    } else if (state === 'SUCCESS' && pr.mergeable === 'MERGEABLE' && pr.autoMergeRequest === null) {
      ready.push({ number: pr.number, age })
    }
  }
  if (!own.headRef.compare.aheadBy) return result('current')
  if (!ready.some(p => p.number === number)) return result('hold')
  if (current.length) return result('wait', Math.min(...current))
  ready.sort((a, b) => b.age - a.age || a.number - b.number)
  const leader = ready[Math.floor(elapsed / slot) % ready.length].number
  return result(number === leader ? 'refresh' : 'wait', leader)
}

export function run(number, head, load = read) {
  const first = decide(load(), number, head)
  if (first.action !== 'refresh') return first
  const next = decide(load(), number, head)
  if (next.batch !== first.batch || next.main !== first.main || next.action !== 'refresh') throw Error('recompute')
  return next
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , number, head] = process.argv
    if (process.argv.length !== 4 || !/^[1-9]\d*$/.test(number) || !sha.test(head))
      throw Error('usage: batch-refresh.mjs <PR> <full HEAD>')
    const origin = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim()
    if (!/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)perfectuser21\/zenithjoy-workspace(?:\.git)?$/.test(origin))
      throw Error('wrong Workspace origin')
    console.log(JSON.stringify(run(Number(number), head)))
  } catch (error) {
    console.log(JSON.stringify({ action: 'recheck', reason: error.message.split('\n')[0] }))
    process.exitCode = 1
  }
}
