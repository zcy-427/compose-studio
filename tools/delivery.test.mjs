import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deliver } from './delivery.mjs'
import { checks, matchPR, validateBody, issueNumber, Pending, repo, url } from './delivery-policy.mjs'

const body = '关联 Issue：Refs #32\n\n## 改动\n\n编辑关系\n\n## 验证\n\n完整验收通过'
const candidate = { branch: 'feat/32-topology-relations', issue: 32, head: 'new', base: 'main-tip', title: '编辑关系' }
const readyAt = '2026-12-28T15:20:15Z'
const draft = 52323929581, ready = 52324653966
const check = id => ({
  __typename: 'CheckRun', workflowName: 'Studio CI', name: 'Compose + Playwright',
  detailsUrl: url + '/actions/runs/' + id + '/job/1', status: 'COMPLETED', conclusion: 'SUCCESS'
})
const run = id => ({
  id: Number(id), path: '.github/workflows/studio.yml', event: 'pull_request',
  created_at: Number(id) === draft ? '2026-12-28T15:16:18Z' : '2026-12-28T15:20:17Z',
  status: 'completed', conclusion: 'success', head_sha: candidate.head,
  pull_requests: [{ number: 85, head: { sha: candidate.head }, base: { sha: candidate.base } }]
})
const pr = {
  number: 85, state: 'OPEN', body, baseRefName: 'main', baseRefOid: candidate.base,
  headRefName: candidate.branch, headRefOid: candidate.head, headRepository: { nameWithOwner: repo },
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: '',
  statusCheckRollup: [check(draft), check(ready)]
}

test('branch, PR and Issue must identify the same delivery', () => {
  assert.equal(issueNumber(candidate.branch), 32)
  assert.throws(() => issueNumber('main'))
  for (const invalid of [body.replace('32', '33'), body + '\nFixes #14', body + '\nCloses owner/repo#2', 'Refs #32']) {
    assert.throws(() => validateBody(invalid, 32))
  }
  for (const change of [{ headRefOid: 'stale' }, { baseRefName: 'other' }, { baseRefOid: 'stale' },
    { headRefName: 'other' }, { headRepository: { nameWithOwner: 'fork' } }]) {
    assert.throws(() => matchPR({ ...pr, ...change }, candidate))
  }
})

test('two same-name checks in either order are distinct rounds', () => {
  for (const list of [pr.statusCheckRollup, [...pr.statusCheckRollup].reverse()]) {
    assert.deepEqual(checks({ ...pr, statusCheckRollup: list }, readyAt, run), { draft, ready })
  }
  assert.throws(() => checks(pr, undefined, run), Pending)
  for (const list of [[], [check(draft)], [check(draft), check(draft)], [check(ready)]]) {
    assert.throws(() => checks({ ...pr, statusCheckRollup: list }, readyAt, run))
  }
})

test('reject skipped, pending, failing, unrelated or stale checks and blocked reviews', () => {
  for (const conclusion of ['SKIPPED', 'CANCELLED', 'FAILURE', null]) {
    assert.throws(() => checks({ ...pr, statusCheckRollup: [check(draft), { ...check(ready), conclusion }] }, readyAt, run))
  }
  for (const change of [{ event: 'push' }, { head_sha: 'old' }, { path: 'other.yml' }, { pull_requests: [] },
    { pull_requests: [{ number: 85, base: { sha: 'stale' } }] }, { conclusion: 'cancelled' }]) {
    assert.throws(() => checks(pr, readyAt, id => ({ ...run(id), ...change })))
  }
  for (const change of [{ mergeStateStatus: 'BLOCKED' }, { mergeable: 'CONFLICTING' },
    { reviewDecision: 'REVIEW_REQUIRED' }, { reviewDecision: 'CHANGES_REQUESTED' }]) {
    assert.throws(() => checks({ ...pr, ...change }, readyAt, run))
  }
})

// No git/gh commands or network access. Model delayed CI registration and
// multiple calls from separate processes, including a post-merge retry.
function fixture() {
  const writes = []
  const c = { ...candidate, proof: {} }
  let current, issue = 'OPEN'
  const state = { read: () => c, record: proof => { c.proof = proof } }
  const hub = {
    main: () => c.base, issue: () => issue, lookup: () => structuredClone(current), run, readyAt: () => readyAt,
    publish: () => {
      writes.push('publish')
      current = { ...pr, isDraft: true, statusCheckRollup: [check(draft)] }
    },
    comment: kind => { if (!writes.includes(kind + '-comment')) writes.push(kind + '-comment') },
    ready: () => { writes.push('ready'); current.isDraft = false },
    merge: () => { writes.push('merge'); current.state = 'MERGED'; current.mergeCommit = { oid: 'merged' } },
    merged: sha => sha === 'merged', close: () => { writes.push('close'); issue = 'CLOSED' }
  }
  let waits = 0
  const pause = async () => {
    assert.ok(++waits <= 2)
    if (waits === 2) current.statusCheckRollup.push(check(ready))
  }
  return { writes, hub, execute: (...args) => deliver(args, state, () => hub, pause) }
}

test('explicit approval, read-only check, idempotent publish and finish', async t => {
  const { writes, execute } = fixture()
  const dir = mkdtempSync(join(tmpdir(), 'delivery-test-'))
  const file = join(dir, 'pr.md')
  writeFileSync(file, body)
  t.after(() => { unlinkSync(file); rmdirSync(dir) })
  await assert.rejects(execute('publish', file))
  await assert.rejects(execute('finish'))
  assert.deepEqual(writes, [])
  await execute('publish', '--approved', file)
  await execute('publish', '--approved', file)
  await execute('check')
  assert.deepEqual(writes, ['publish', 'publish-comment'])
  await execute('finish', '--approved')
  await execute('finish', '--approved')
  assert.deepEqual(writes, ['publish', 'publish-comment', 'ready', 'merge', 'merge-comment', 'close'])
})

test('stop if main advances or approval is revoked immediately before merge', async () => {
  for (const change of [{ baseRefOid: 'advanced' }, { reviewDecision: 'CHANGES_REQUESTED' }]) {
    const { writes, hub, execute } = fixture()
    let first = true
    hub.lookup = () => { if (first) { first = false; return pr } return { ...pr, ...change } }
    await assert.rejects(execute('finish', '--approved'))
    assert.deepEqual(writes, [])
  }
})

test('never close without confirmed merge; recover without merging again', async () => {
  const { writes, hub, execute } = fixture()
  hub.publish()
  hub.merged = () => false
  await assert.rejects(execute('finish', '--approved'), /尚未确认/)
  assert.deepEqual(writes, ['publish', 'ready', 'merge'])
  hub.merged = () => true
  await execute('finish', '--approved')
  assert.deepEqual(writes, ['publish', 'ready', 'merge', 'merge-comment', 'close'])
})
