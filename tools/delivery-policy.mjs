export const repo = 'zcy-427/compose-studio'
export const url = 'https://github.com/' + repo
export const workflow = 'Studio CI'
export const job = 'Compose + Playwright'

export function requireThat(value, message) {
  if (!value) throw Error(message)
}

export function issueNumber(branch) {
  const match = /^[a-z]+\/([1-9]\d*)-[a-z0-9-]+$/.exec(branch)
  requireThat(match, '请切换到 <类型>/<Issue号>-<主题> 独立分支')
  return Number(match[1])
}

export function validateBody(body, issue) {
  const refs = [...body.matchAll(/\bRefs\s+#(\d+)\b/gi)]
  requireThat(refs.length === 1 && Number(refs[0][1]) === issue &&
    !/\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s*:?\s*(?:[\w./:-]+)?(?:#\d+|\/issues\/\d+)/i.test(body),
    '请只用 Refs #号 关联当前 Issue，不要自动关单')
  requireThat(!body.includes('<!--'), '请移除 PR 模板的占位注释')
  const lines = body.split(/\r?\n/)
  for (const title of ['改动', '验证']) {
    const start = lines.findIndex(line => line.trimEnd() === '## ' + title)
    const content = lines.slice(start + 1).find(line => line.trim())
    requireThat(start >= 0 && content && !/^ {0,3}#{1,2}(?:\s|$)/.test(content),
      '请在 PR 的「' + title + '」标题下填写本次交付内容')
  }
}

export function matchPR(pr, candidate) {
  requireThat(pr.baseRefName === 'main' && pr.baseRefOid === candidate.base &&
    pr.headRefName === candidate.branch && pr.headRefOid === candidate.head &&
    pr.headRepository?.nameWithOwner === repo, 'PR 基线、仓库或最新提交已改变')
  validateBody(pr.body, candidate.issue)
}

export class Pending extends Error {}
function pending(message) { throw new Pending(message) }

// Use the individual run linked by GitHub, not just the shared job name.
// An old run cannot stand in for a new check after ready_for_review.
export function checks(pr, readyAt, readRun) {
  const checks = pr.statusCheckRollup ?? []
  for (const c of checks) {
    const result = c.__typename === 'StatusContext' ? c.state : c.conclusion
    if (!result || ['PENDING', 'EXPECTED'].includes(result)) continue
    requireThat(result === 'SUCCESS', '存在失败、取消或跳过的检查：' + (c.name ?? c.context))
  }
  if (checks.some(c => c.__typename === 'StatusContext' ? c.state !== 'SUCCESS' :
      c.status !== 'COMPLETED' || c.conclusion !== 'SUCCESS')) pending('检查尚未完成')
  const runs = new Map()
  for (const c of checks.filter(c => c.workflowName === workflow && c.name === job)) {
    const link = c.detailsUrl?.match(/\/actions\/runs\/(\d+)\/job\/(\d+)$/)
    requireThat(link && c.detailsUrl === url + link[0], '无法确认检查来源')
    const run = readRun(link[1])
    requireThat(String(run.id) === link[1] && run.path === '.github/workflows/studio.yml' &&
      run.event === 'pull_request' && run.head_sha === pr.headRefOid &&
      run.pull_requests.some(p => p.number === pr.number && p.base.sha === pr.baseRefOid &&
        p.head.sha === pr.headRefOid), 'CI 不属于当前 PR 或基线已过期')
    if (run.status !== 'completed') pending('Studio CI 正在收尾')
    requireThat(run.conclusion === 'success', 'Studio CI 未成功')
    runs.set(run.id, run)
  }
  if (!runs.size) pending('缺少 Studio CI')
  const ordered = [...runs.values()].sort((a, b) => b.id - a.id)
  if (pr.isDraft) return { draft: ordered[0].id }
  if (!readyAt) pending('尚未找到转为可评审的事件')
  const draft = ordered.find(r => r.created_at < readyAt)
  const ready = ordered.find(r => r.created_at >= readyAt)
  requireThat(draft, '缺少同一提交和基线的草稿 CI')
  if (!ready) pending('等待转为可评审后的新 CI')
  requireThat(['', 'APPROVED'].includes(pr.reviewDecision), '仍需评审或修改')
  if (pr.mergeStateStatus === 'UNKNOWN') pending('GitHub 正在计算可合并状态')
  requireThat(pr.mergeStateStatus === 'CLEAN' && pr.mergeable === 'MERGEABLE', '分支保护、冲突或其他合并条件未满足')
  return { draft: draft.id, ready: ready.id }
}
