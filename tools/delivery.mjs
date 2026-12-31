import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { verification } from './verification.mjs'
import { repo, url, checks, matchPR, validateBody, issueNumber, Pending, requireThat } from './delivery-policy.mjs'

const fields = 'number,state,body,isDraft,headRepository,headRefName,headRefOid,baseRefName,baseRefOid,' +
  'statusCheckRollup,reviewDecision,mergeable,mergeStateStatus,mergeCommit'

function command(program, args, input) {
  const result = spawnSync(program, args, { encoding: 'utf8', input, timeout: 90000, maxBuffer: 8388608 })
  // Never print arguments, PR bodies or raw git/gh logs.
  requireThat(!result.error && result.status === 0, program + ' ' + args[0] + ' 失败；请检查权限、网络及远程状态')
  return result.stdout.trim()
}

function git(...args) { return command('git', args) }
export function covers(proof, c, parents) {
  return proof.base === c.base && proof.branch === c.branch && proof.tree === c.tree &&
    (proof.staged === true ? parents === proof.head : proof.head === c.head)
}

function candidate(staged = false, mergedBase) {
  const branch = git('branch', '--show-current')
  const issue = issueNumber(branch)
  const head = git('rev-parse', 'HEAD')
  const base = mergedBase ?? git('rev-parse', 'origin/main')
  requireThat(!git('ls-files', '--others', '--exclude-standard') &&
    !git('diff', '--name-only', ...(staged ? [] : ['HEAD'])), '存在未纳入验收的文件，请先逐项核对改动')
  const committed = git('rev-parse', 'HEAD^{tree}')
  const tree = staged ? git('write-tree') : committed
  requireThat(git('merge-base', base, head) === base && !git('rev-list', '--merges', base + '..' + head) &&
    tree !== git('rev-parse', base + '^{tree}'), '需要基于最新 origin/main 的非空线性改动')
  return { branch, issue, base, head, tree, staged: tree !== committed }
}

function verify(path) {
  const before = candidate(true)
  writeFileSync(path, '{}')
  const scope = verification(git, before.base, before.tree)
  const label = scope === 'docs' ? '文档验收' : '完整验收'
  const args = scope === 'docs' ? ['--test', 'tools/delivery.test.mjs'] : [process.env.npm_execpath, 'run', 'verify']
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' })
  requireThat(result.status === 0 && !result.error, label + '失败')
  requireThat(JSON.stringify(before) === JSON.stringify(candidate(true)), '验收期间工作树或基线已变化')
  writeFileSync(path, JSON.stringify({ ...before, scope }))
  console.log(label + '已关联到当前文件树和基线，尚未授权任何远程操作。')
}

function local() {
  const path = git('rev-parse', '--git-path', 'studio-verify.json')
  return {
    verify: () => verify(path),
    status() {
      const branch = git('branch', '--show-current')
      const c = { branch, issue: issueNumber(branch), head: git('rev-parse', 'HEAD'), base: git('rev-parse', 'origin/main') }
      console.log(git('rev-parse', '--show-toplevel'), c)
      console.log(git('status', '--short') || '工作树干净', git('diff', '--shortstat', c.base))
      try { this.read(); console.log('本地验收记录匹配') } catch (error) { console.log(error.message) }
      return c
    },
    includes: (older, head) => git('merge-base', older, head) === older,
    read() {
      let proof
      try { proof = JSON.parse(readFileSync(path, 'utf8')) } catch { proof = {} }
      // A fetch after merging may have advanced origin/main. Only a recorded
      // merge attempt can resume; open PRs must still match remote main.
      const resume = proof.commit === git('rev-parse', 'HEAD') && /^[0-9a-f]{40}$/.test(proof.base)
      const c = candidate(false, resume ? proof.base : undefined)
      for (const args of [['origin'], ['--push', 'origin']]) {
        const remote = git('remote', 'get-url', '--all', ...args).replace(/\.git$/, '')
        requireThat([url, 'git@github.com:' + repo].includes(remote), 'origin 与目标仓库不一致')
      }
      requireThat(covers(proof, c, git('show', '-s', '--format=%P', 'HEAD')), '缺少对应本地记录，请运行 npm run delivery -- verify')
      if (proof.scope === 'docs') requireThat(verification(git, c.base, c.tree) === 'docs', '改动需要完整验收')
      return { ...c, title: git('log', '-1', '--format=%s'), proof }
    },
    record: proof => writeFileSync(path, JSON.stringify(proof))
  }
}

export function remote(c) {
  const gh = (...args) => command('gh', [...args, '--repo', repo])
  const api = path => JSON.parse(command('gh', ['api', 'repos/' + repo + '/' + path]))
  const all = path => JSON.parse(command('gh', ['api', '--paginate', '--slurp', 'repos/' + repo + '/' + path])).flat()
  const view = number => JSON.parse(gh('pr', 'view', String(number), '--json', fields))
  return {
    main: () => api('branches/main').commit.sha,
    issue: () => gh('issue', 'view', String(c.issue), '--json', 'state', '--jq', '.state'),
    lookup() {
      const prs = JSON.parse(gh('pr', 'list', '--state', 'all', '--head', c.branch, '--limit', '2',
        '--json', 'number,headRepository')).filter(p => p.headRepository?.nameWithOwner === repo)
      requireThat(prs.length <= 1, '同一分支存在多个 PR，请人工核对')
      return prs.length ? view(prs[0].number) : null
    },
    draft: number => gh('pr', 'ready', String(number), '--undo'),
    push: () => git('push', 'origin', c.head + ':refs/heads/' + c.branch),
    publish(body) {
      this.push()
      command('gh', ['pr', 'create', '--repo', repo, '--draft', '--base', 'main',
        '--head', c.branch, '--title', c.title, '--body-file', '-'], body)
    },
    comment(kind, text) {
      const marker = '<!-- studio-' + kind + ':' + c.head + ' -->'
      const login = JSON.parse(command('gh', ['api', 'user'])).login
      const comments = all('issues/' + c.issue + '/comments')
      if (comments.some(m => m.user.login === login && m.body.includes(marker))) return
      command('gh', ['issue', 'comment', String(c.issue), '--repo', repo, '--body-file', '-'], text + '\n\n' + marker)
    },
    run: id => api('actions/runs/' + id),
    ready: number => gh('pr', 'ready', String(number)),
    merge: number => gh('pr', 'merge', String(number), '--merge', '--match-head-commit', c.head,
      '--subject', '合入 #' + number + '：' + c.title),
    merged(sha) {
      const parents = api('commits/' + sha).parents
      return parents.length === 2 && parents[0].sha === c.base && parents[1].sha === c.head &&
        ['identical', 'ahead'].includes(api('compare/' + sha + '...main').status)
    },
    close: () => gh('issue', 'close', String(c.issue))
  }
}

function sameCandidate(localState, c) {
  const current = localState.read()
  requireThat(current.head === c.head && current.branch === c.branch && current.base === c.base, '本地候选已变化')
}

export async function deliver(args, state = local(), connect = remote, pause = () => sleep(15000)) {
  const [action, flag, file] = args
  if (action === 'ci-scope' && args.length === 2) {
    console.log('scope=' + verification(git, flag, 'HEAD'))
    return
  }
  if (action === 'verify' && args.length === 1) return state.verify()
  if (action === 'status' && args.length === 1) {
    const c = state.status()
    const hub = connect(c)
    console.log('远程 main', hub.main(), 'Issue #' + c.issue, hub.issue())
    const pr = hub.lookup()
    if (!pr) return console.log('尚无 PR')
    console.log('#' + pr.number, pr.isDraft ? 'DRAFT' : pr.state, pr.headRefOid, '→', pr.baseRefName, pr.baseRefOid)
    for (const check of pr.statusCheckRollup ?? []) {
      console.log(check.name ?? check.context, check.conclusion || check.status || check.state)
    }
    return
  }
  const publish = action === 'publish'
  const finish = action === 'finish'
  requireThat((action === 'check' && args.length === 1) ||
    (flag === '--approved' && ((publish && args.length === 3) || (finish && args.length === 2))),
    '用法：npm run delivery -- status | verify | check | publish --approved <正文文件> | finish --approved')
  const c = state.read()
  const hub = connect(c)
  const open = () => {
    requireThat(hub.main() === c.base, 'main 已变化，请重新核对、验收')
    requireThat(hub.issue() === 'OPEN', 'Issue 未开放')
  }
  let pr = hub.lookup()
  if (publish) {
    open()
    const body = readFileSync(file, 'utf8').trim()
    validateBody(body, c.issue)
    const sameBody = p => p.body.trim().replaceAll('\r\n', '\n') === body.replaceAll('\r\n', '\n')
    const number = pr?.number
    if (pr && pr.headRefOid !== c.head) {
      const old = { ...c, head: pr.headRefOid }
      matchPR(pr, old)
      requireThat(pr.state === 'OPEN' && sameBody(pr) && state.includes(old.head, c.head),
        '仅可向同一开放 PR 追加提交，请核对正文和历史')
      sameCandidate(state, c)
      if (!pr.isDraft) hub.draft(number)
      const latest = hub.lookup()
      requireThat(latest?.number === number && latest.state === 'OPEN' && latest.isDraft && sameBody(latest),
        '草稿或正文已变化')
      matchPR(latest, old)
      open()
      sameCandidate(state, c)
      hub.push()
      pr = hub.lookup()
    }
    if (!number) {
      sameCandidate(state, c)
      hub.publish(body)
      pr = hub.lookup()
    }
    requireThat(pr?.isDraft && pr.state === 'OPEN' && (!number || pr.number === number) && sameBody(pr), '草稿不存在或正文不一致，请核对')
    matchPR(pr, c)
    state.record({ ...c.proof, staged: false, head: c.head })
    const label = c.proof.scope === 'docs' ? '文档验收' : '完整验收'
    hub.comment('publish', c.title + '，见 #' + pr.number + '（' + c.head + '）。本地' + label + '已通过，复验步骤与结果见 PR。')
    console.log(url + '/pull/' + pr.number)
    return
  }
  requireThat(pr, '未找到当前分支的 PR')
  const number = pr.number
  let proof = c.proof
  const deadline = Date.now() + 45 * 60 * 1000
  while (true) {
    requireThat(pr?.number === number, 'PR 已变化')
    matchPR(pr, c)
    if (pr.state === 'MERGED') {
      const sha = pr.mergeCommit?.oid
      requireThat(sha && hub.merged(sha), '尚未确认目标提交已合入 main')
      if (finish && hub.issue() === 'OPEN') {
        requireThat(proof.number === number && proof.commit === c.head && proof.ci,
          '缺少本次合并前的 CI 记录，请人工检查')
        hub.comment('merge', '已通过 #' + number + ' 合入 main（' + sha + '）。[Studio CI](' +
          url + '/actions/runs/' + proof.ci + ') 已通过。')
        hub.close()
      }
      console.log('已确认合入 main：' + sha)
      return
    }
    requireThat(pr.state === 'OPEN', 'PR 已关闭，未合入')
    open()
    try {
      const ci = checks(pr, hub.run)
      console.log('#' + number + ' ' + c.head + ' → main ' + c.base, 'CI', ci)
      if (!pr.isDraft) requireThat(proof.number === number && proof.ci === ci && proof.head === c.head,
        '缺少当前候选的草稿检查记录，请转回草稿后重新核对')
      if (!finish) return
      sameCandidate(state, c)
      // Re-read the PR immediately before a mutation, including its checks.
      const latest = hub.lookup()
      requireThat(latest?.number === number && latest.state === 'OPEN' && latest.isDraft === pr.isDraft,
        'PR 状态已变化')
      matchPR(latest, c)
      const signature = p => p.statusCheckRollup.map(c => JSON.stringify(c)).sort().join('\n')
      requireThat(signature(latest) === signature(pr) &&
        latest.reviewDecision === pr.reviewDecision && latest.mergeStateStatus === pr.mergeStateStatus &&
        latest.mergeable === pr.mergeable, '检查或评审状态已变化，请重试')
      open()
      if (pr.isDraft) {
        proof = { ...proof, number, ci }
        state.record(proof)
        hub.ready(number)
      } else {
        proof = { ...proof, commit: c.head }
        state.record(proof)
        hub.merge(number)
        pr = hub.lookup()
        requireThat(pr?.state === 'MERGED', '等待 GitHub 确认合并，请稍后重新执行 finish')
        continue
      }
    } catch (error) {
      if (!finish || !(error instanceof Pending)) throw error
      console.log(error.message)
    }
    requireThat(Date.now() < deadline, '等待超时，请稍后重试')
    await pause()
    pr = hub.lookup()
  }
}

if (import.meta.main) {
  try { await deliver(process.argv.slice(2)) }
  catch (error) {
    console.error(error.code ? '文件或命令不可用：' + error.code : error.message)
    process.exitCode = 1
  }
}
