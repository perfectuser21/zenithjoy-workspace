import test from 'node:test'
import assert from 'node:assert/strict'
import { decide, run } from './batch-refresh.mjs'

const repo = { nameWithOwner: 'perfectuser21/zenithjoy-workspace' }
const head = n => String(n).padStart(40, '0')
const now = Date.now() - 1000
const date = minutes => new Date(now - minutes * 60_000).toISOString()
function pr(number, state = 'SUCCESS', behind = 1) {
  return {
    number, state: 'OPEN', headRepository: repo, headRefName: 'cp-test', baseRefName: 'main',
    headRefOid: head(number), body: 'Title\r\nPStack-Batch: test-1\r\n', isDraft: false,
    mergeable: 'MERGEABLE', reviewDecision: null, autoMergeRequest: null,
    headRef: { target: { oid: head(number), committedDate: date(1), statusCheckRollup: { state } },
      compare: { aheadBy: behind } },
  }
}
function pages(nodes, main = head(0)) {
  return nodes.map((node, i) => ({ data: { repository: {
    ...repo, ref: { target: { oid: main, committedDate: date(1) } },
    pullRequests: { nodes: [node], pageInfo: { hasNextPage: i < nodes.length - 1 } },
  } } }))
}
const choice = (nodes, n = 2) => decide(pages(nodes), n, head(n), now)

test('one owner across pages, rotation if stalled, bounded wait for refreshed CI', () => {
  const both = pages([pr(2), pr(1)])
  assert.equal(decide(both, 2, head(2), now).leader, 1)
  assert.equal(decide(both, 2, head(2), now + 20 * 60_000).action, 'refresh')
  const active = pr(1, 'PENDING', 0)
  assert.equal(choice([active, pr(2)]).action, 'wait')
  assert.equal(choice([active, pr(2)], 1).action, 'current')
  active.headRef.target.committedDate = date(61)
  assert.equal(choice([active, pr(2)]).action, 'refresh')
})

test('other batches, foreign heads, drafts, failures, conflicts, closed (absent) and reviews yield', () => {
  for (const peer of [{ ...pr(1), body: 'PStack-Batch: other' }, { ...pr(1), isDraft: true },
    { ...pr(1), headRepository: { nameWithOwner: 'other/repo' } }, pr(1, 'FAILURE', 0),
    pr(1, 'PENDING'), { ...pr(1), mergeable: 'CONFLICTING' },
    { ...pr(1), reviewDecision: 'CHANGES_REQUESTED' }]) {
    assert.equal(choice([peer, pr(2)]).action, 'refresh')
  }
  assert.equal(choice([pr(2)]).action, 'refresh')
  assert.equal(choice([{ ...pr(2), body: 'example PStack-Batch: test-1' }]).action, 'unbatched')
  assert.equal(choice([pr(2, 'FAILURE')]).action, 'hold')
})

test('closed owner, wrong repo or HEAD, broken pages, unavailable API and changed main stop refresh', () => {
  assert.throws(() => choice([pr(1)]))
  assert.throws(() => decide(pages([pr(2)]), 2, head(3)))
  assert.throws(() => decide(pages([pr(2), pr(1)]).slice(0, 1), 2, head(2)))
  const foreign = pages([pr(2)])
  foreign[0].data.repository.nameWithOwner = 'other/repo'
  assert.throws(() => decide(foreign, 2, head(2)))
  assert.throws(() => run(2, head(2), () => { throw Error('offline') }))
  const changed = [pages([pr(2)]), pages([pr(2)], head(10))]
  assert.throws(() => run(2, head(2), () => changed.shift()))
  for (const peer of [pr(1), pr(1, 'PENDING', 0)]) {
    const reads = [pages([pr(2)]), pages([pr(2), peer])]
    assert.throws(() => run(2, head(2), () => reads.shift()))
  }
  const renamed = [pages([pr(2)]), pages([{ ...pr(2), body: 'PStack-Batch: new' }])]
  assert.throws(() => run(2, head(2), () => renamed.shift()))
  assert.equal(run(2, head(2), () => pages([pr(2)])).action, 'refresh')
})

test('simulate green heads aged in historical landing order, excluding initial CI', () => {
  const order = [
    [2915, 'a09a0e362308272c3a1d2eb56049d5722f9cbe6e'],
    [2919, '992cfc2e2bad9149050c7df785297b340739b01f'],
    [2918, '8b5d800714c3463088d170bc9ab2889c58d677c4'],
    [2916, 'ce6cc5eaf177e3078fd91739bb7810dcf9580c36'],
    [2917, '2c92aae27b73574f574e40002057536c424cdbc6'],
  ]
  let parallel = 0, coordinated = 0
  for (const [i, [, main]] of order.entries()) {
    const peers = order.slice(i + 1).map(([n]) => pr(n))
    peers.forEach((p, index) => { p.headRef.target.committedDate = date(10 - index) })
    parallel += peers.length
    const snapshot = pages(peers, main)
    const selected = peers.filter(p => decide(snapshot, p.number, p.headRefOid, now).action === 'refresh')
    assert.deepEqual(selected.map(p => p.number), order.slice(i + 1, i + 2).map(([n]) => n))
    coordinated += selected.length
  }
  assert.deepEqual([parallel, coordinated], [10, 4])
})
