import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { covers, deliver } from './delivery.mjs'
import { checks, matchPR, validateBody, issueNumber, Pending, repo, url, job } from './delivery-policy.mjs'
import { docsOnly, verification, checkPage } from './verification.mjs'

const body = '关联 Issue：Refs #32\n\n## 改动\n\n编辑关系\n\n## 验证\n\n完整验收通过'
const candidate = { branch: 'feat/32-topology-relations', issue: 32, head: 'new', base: 'main-tip', title: '编辑关系' }
const draft = 52323929581, other = 52324653966
const check = id => ({
  __typename: 'CheckRun', workflowName: 'Studio CI', name: job,
  detailsUrl: url + '/actions/runs/' + id + '/job/1', status: 'COMPLETED', conclusion: 'SUCCESS'
})
const run = id => ({
  id: Number(id), path: '.github/workflows/studio.yml', event: 'pull_request',
  status: 'completed', conclusion: 'success', head_sha: candidate.head,
  pull_requests: [{ number: 85, head: { sha: candidate.head }, base: { ref:'main', sha: candidate.base } }]
})
const pr = {
  number: 85, state: 'OPEN', body, baseRefName: 'main', baseRefOid: candidate.base,
  headRefName: candidate.branch, headRefOid: candidate.head, headRepository: { nameWithOwner: repo },
  isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: '',
  statusCheckRollup: [check(draft)]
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

test('one current candidate check survives promotion; metadata alone never qualifies', () => {
  const metadata = { ...check(other), name: 'PR metadata' }
  for (const isDraft of [true,false]) {
    assert.equal(checks({ ...pr, isDraft }, run), draft)
    assert.equal(checks({ ...pr, isDraft, statusCheckRollup: [metadata,check(draft)] }, run), draft)
    for (const list of [[],[metadata]]) {
      assert.throws(() => checks({ ...pr, isDraft, statusCheckRollup: list }, run), Pending)
    }
  }
})

test('reject skipped, pending, failing, unrelated or stale checks and blocked reviews', () => {
  for (const conclusion of ['SKIPPED', 'CANCELLED', 'FAILURE', null]) {
    assert.throws(() => checks({ ...pr, statusCheckRollup: [check(draft), { ...check(other), conclusion }] }, run))
  }
  for (const change of [{ event: 'push' }, { head_sha: 'old' }, { path: 'other.yml' }, { pull_requests: [] },
    { pull_requests: [{ number: 85, base: { ref:'main', sha: 'stale' } }] },
    { pull_requests: [{ number: 85, base: { ref:'other', sha: candidate.base } }] }, { conclusion: 'cancelled' }]) {
    assert.throws(() => checks(pr, id => ({ ...run(id), ...change })))
  }
  for (const change of [{ mergeStateStatus: 'BLOCKED' }, { mergeable: 'CONFLICTING' },
    { reviewDecision: 'REVIEW_REQUIRED' }, { reviewDecision: 'CHANGES_REQUESTED' }]) {
    assert.throws(() => checks({ ...pr, ...change }, run))
  }
})

// No git/gh commands or network access. Model delayed CI registration and
// multiple calls from separate processes, including a post-merge retry.
function fixture(initial) {
  const writes = []
  const c = { ...candidate, proof: { ...candidate } }
  let current = initial, issue = 'OPEN'
  const state = { read: () => c, status: () => c, includes: old => old === 'previous', record: proof => { c.proof = proof } }
  const hub = {
    main: () => c.base, issue: () => issue, lookup: () => structuredClone(current), run,
    draft: () => { writes.push('draft'); current.isDraft = true },
    push: () => { writes.push('push'); current.headRefOid = c.head; current.statusCheckRollup = [check(draft)] },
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
  const pause = async () => { assert.ok(++waits <= 2) }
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
    hub.publish()
    const lookup = hub.lookup
    let reads = 0
    hub.lookup = () => ++reads === 4 ? { ...pr, ...change } : lookup()
    await assert.rejects(execute('finish', '--approved'))
    assert.deepEqual(writes, ['publish','ready'])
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

test('proof covers only the checked commit or a direct commit of the staged tree', () => {
  const c = { ...candidate, tree: 'contents' }
  const staged = { ...c, head: 'previous', staged: true }
  assert.ok(covers(staged, c, 'previous'))
  assert.ok(covers(c, c, 'previous'))
  assert.ok(!covers(staged, c, 'previous second-parent'))
  assert.ok(!covers(staged, c, 'intermediate'))
  assert.ok(!covers(c, { ...c, head: 'empty-commit' }, c.head))
  for (const change of [{ tree: 'changed' }, { base: 'advanced' }, { branch: 'other' }]) {
    assert.ok(!covers(staged, { ...c, ...change }, 'previous'))
  }
})

test('rework resumes after redraft and push without recreating the PR or reusing old CI', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'delivery-test-'))
  const file = join(dir, 'pr.md')
  writeFileSync(file, body)
  t.after(() => { unlinkSync(file); rmdirSync(dir) })
  const old = { ...pr, headRefOid: 'previous' }
  for (const change of [{ headRefOid: 'diverged' }, { state: 'CLOSED' }, { body: body + ' edited' }]) {
    const { execute, writes } = fixture({ ...old, ...change })
    await assert.rejects(execute('publish', '--approved', file))
    assert.deepEqual(writes, [])
  }
  const { execute, writes, hub } = fixture(old)
  await execute('status')
  const push = hub.push
  hub.push = () => { throw Error('offline') }
  await assert.rejects(execute('publish', '--approved', file), /offline/)
  assert.deepEqual(writes, ['draft'])
  hub.push = push
  await execute('publish', '--approved', file)
  await execute('publish', '--approved', file)
  assert.deepEqual(writes, ['draft', 'push', 'publish-comment'])
  await execute('finish', '--approved')
  assert.deepEqual(writes.slice(3), ['ready', 'merge', 'merge-comment', 'close'])
})

test('a missing draft receipt or a substituted run cannot authorize a merge', async () => {
  const manual = fixture(pr)
  await assert.rejects(manual.execute('finish', '--approved'), /草稿检查/)
  assert.deepEqual(manual.writes, [])
  const current = { ...pr, isDraft:true }
  const {hub, writes, execute} = fixture(current)
  const ready = hub.ready
  hub.ready = () => { ready(); current.statusCheckRollup = [check(other)] }
  await assert.rejects(execute('finish', '--approved'), /草稿检查/)
  assert.deepEqual(writes, ['ready'])
})

test('resume after promotion rechecks the same run, including failures', async () => {
  const current = { ...pr, isDraft:true }
  const {hub, writes, execute} = fixture(current)
  const ready = hub.ready
  hub.ready = () => { ready(); throw Error('offline') }
  await assert.rejects(execute('finish', '--approved'), /offline/)
  hub.run = id => ({ ...run(id), conclusion:'failure' })
  await assert.rejects(execute('finish', '--approved'), /未成功/)
  assert.deepEqual(writes, ['ready'])
  hub.run = run
  await execute('finish', '--approved')
  assert.deepEqual(writes, ['ready','merge','merge-comment','close'])
})

test('PR headings, blank lines and template comments do not count as delivery evidence', () => {
  assert.throws(() => validateBody(body.replace('编辑关系', '  '), 32), /改动/)
  assert.throws(() => validateBody(body.replace('完整验收通过', '\n## 界面截图\n截图'), 32), /验证/)
  assert.throws(() => validateBody(body.replace('编辑关系', '<!-- 待填 -->'), 32), /占位注释/)
  validateBody(body.replaceAll('\n', '\r\n'), 32)
})

test('workflow checks the merge candidate, not the change to review status', () => {
  const ci = readFileSync('.github/workflows/studio.yml', 'utf8')
  assert.match(ci, /types: \[opened, synchronize, reopened, edited\]/)
  assert.doesNotMatch(ci, /ready_for_review/)
  assert.ok(ci.includes("'" + job + "'"))
  assert.match(ci, /github\.event\.pull_request\.base\.sha \|\| github\.event\.before/)
  assert.match(ci, /ci-scope "\$BASE" >> "\$GITHUB_OUTPUT"/)
  assert.match(ci, /steps\.scope\.outputs\.scope == 'docs'\s+run: node --test tools\/delivery.test.mjs/)
  assert.equal(ci.match(/steps\.scope\.outputs\.scope != 'docs'/g)?.length, 2)
})

test('only regular added or modified prose qualifies; uncertain or mixed changes run in full', () => {
  const edit = path => ':100644 100644 abc def M\0' + path + '\0'
  const doc = edit('docs/specs/project-save.md')
  assert.ok(docsOnly(doc + ':000000 100644 000 abc A\0README.md\0'))
  for (const path of ['apps/web/index.html','docs/examples/test.md','docs/a.yaml','AGENTS.md',
    '.github/workflows/studio.yml','docs/help.md\nx','tools/proof.test.mjs','docs/AGENTS.md','.agents/skills/example/SKILL.md']) {
    assert.ok(!docsOnly(doc + edit(path)))
  }
  for (const raw of ['',doc.slice(0,-1),doc.replace(' M',' D'),doc.replace('100644','120000')]) {
    assert.ok(!docsOnly(raw))
  }
  const missing = () => { throw Error('shallow checkout') }
  assert.equal(verification(missing, 'a'.repeat(40), 'HEAD'), 'full')
  assert.equal(verification(missing, '', 'HEAD'), 'full')
})

test('documentation checks the entire candidate tree, local links and whitespace', () => {
  const base = '1'.repeat(40)
  const path = 'docs/overview.md'
  const page = '# Intro\n[Read](../README.md#use) · [URL](https://example.com) · [Here](#intro)'
  const git = (...args) => {
    switch (args[0]) {
      case 'diff':
        assert.deepEqual(args.slice(-3), [base,'tree','--'])
        if (args[1] === '--check') return ''
        return ':100644 100644 111 222 M\0' + path + '\0'
      case 'ls-tree': return 'README.md\0' + path + '\0'
      case 'show': assert.equal(args[1],'tree:' + path); return page
      default: assert.fail()
    }
  }
  assert.equal(verification(git,base,'tree'), 'docs')
  assert.throws(() => verification((...args) => {
    if (args[1] === '--check') throw Error('whitespace')
    return git(...args)
  },base,'tree'), /whitespace/)
  assert.throws(() => checkPage(path, 'no heading', new Set()), /标题/)
  checkPage(path, '# Intro\n[Files](examples/)', new Set(['docs/examples']))
  assert.throws(() => checkPage(path, '# Intro\n[bad]: ./missing.md', new Set()), /链接/)
})
