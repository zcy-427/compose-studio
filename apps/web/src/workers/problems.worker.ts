import {
  inspectVariables, analyzePorts, analyzeTopology, createDiagnostics, evaluateEnvironment, previewEdit, runDiagnosticJob,
  type DiagnosticReply, type DiagnosticInput, type Evaluation, type SourceRef, type Value
} from '../../../../packages/compose-core/src/index'
import type { Candidate, Range } from '../features/workspace/analysis'
import type { Policies } from '../features/workspace/Protection'

export type Level = 'problemError' | 'problemWarning' | 'advice' | 'unverified'
type Issue = DiagnosticReply['issues'][number]
type Rule = 'latestTag' | 'noLimits' | 'noRestart' | 'noHealth'
export type Rules = Partial<Record<Rule, 'off' | 'advice' | 'problemWarning'>>
export type Problem = {
  env: string; code: Issue['code'] | Rule | 'inlineCredential'; level: Level; detail: string; key: string
  refs: (Range & { service?: string; line?: number; column?: number })[]
  ignore?: string
  fix?: { candidate: Candidate; service: string; before: string; after: string }
}
export type Scan = DiagnosticInput & { policies: Policies; rules: Record<string, Rules>; full: boolean }
export type Report = { problems: Problem[]; pending: boolean; localRevision: number; failed?: boolean }
const scheduler = createDiagnostics()
const record = (v?: Value) => v && typeof v === 'object' && !Array.isArray(v) ? v : {}
const serviceOf = (ref: SourceRef) => ref.pathSegments[0] === 'services' ? String(ref.pathSegments[1]) : undefined

function repair(input: Scan, env: string, issue: Extract<Issue, { code: 'PORT_CONFLICT' }>, evaluation: Evaluation) {
  const environment = input.environments.find(e => e.id === env)!
  const occupied = new Set<number>()
  for (const spec of Object.values(record(evaluation.value?.services))) {
    const ports = record(spec).ports
    if (Array.isArray(ports)) for (const p of ports) {
      const [low, high = low] = String(record(p).published).split('-').map(Number)
      if (low > 0 && high <= 65535) for (let i = low; i <= high; i++) occupied.add(i)
    }
  }
  if (occupied.size >= 65535) return
  let port = issue.facts.published
  do { port = port % 65535 + 1 } while (occupied.has(port))
  for (const ref of [issue.ref, ...issue.related]) {
    if (input.environments.some(e => e.id !== env && e.fileIds.includes(ref.fileId))) continue
    const file = input.files.find(f => f.id === ref.fileId)!
    const field = evaluation.sources.find(s => s.pathSegments.at(-1) === 'published' &&
      s.pathSegments[1] === ref.service && s.chain.length === 1 && s.chain[0].ref.fileId === ref.fileId &&
      s.chain[0].ref.start === ref.start)
    if (!field) continue
    const result = previewEdit({ ...input, environmentId: env }, {
      field, source: field.chain[0].ref, expectedText: file.text.slice(ref.start, ref.end), value: String(port), scope: 'current'
    })
    if (result.status !== 'ready' || result.impacts.some(i => i.environmentId !== env && i.changedPaths.length)) continue
    const files = input.files.map(f => f.id === file.id ? result.file : f)
    const after = evaluateEnvironment({ ...input, files, environment })
    if (!after.value || analyzePorts(after, environment.profiles).issues.some(i =>
      i.code === 'PORT_CONFLICT' && i.facts.services.includes(ref.service) &&
      [issue.facts.published, port].includes(i.facts.published))) continue
    const { newText, expectedText } = result.edit
    return { service: ref.service, before: expectedText, after: newText, candidate: {
      file: result.file, affected: [env], range: { ...ref, end: ref.start + newText.length }
    } }
  }
}

function collect(input: Scan, env: string, issues: Issue[]) {
  const environment = input.environments.find(e => e.id === env)!
  const evaluation = evaluateEnvironment({ ...input, environment })
  const groups = new Map<string, Problem>()
  for (const issue of issues) {
    const detail = issue.code === 'PORT_CONFLICT' ? issue.facts.hostIp + ':' + issue.facts.published + '/' + issue.facts.protocol :
      'service' in issue ? issue.cycle?.join(' → ') ?? issue.target ?? issue.service :
        'variable' in issue ? issue.variable ?? '' : ''
    const level = issue.severity === 'error' ? 'problemError' : issue.severity === 'warning' ? 'problemWarning' : 'unverified'
    const refs: Problem['refs'] = 'ref' in issue ? [issue.ref, ...('related' in issue ? issue.related : [])]
      .map(ref => ({ ...ref, service: serviceOf(ref) })) : issue.fileId ? [{
        fileId: issue.fileId, line: issue.line, column: issue.column, start: issue.offset ?? 0, end: issue.offset ?? 0
      }] : []
    const key = JSON.stringify([env, issue.code, level, detail || refs[0]?.fileId])
    const old = groups.get(key)
    if (old) old.refs.push(...refs)
    else groups.set(key, { key, env, code: issue.code, detail, level, refs,
      fix: issue.code === 'PORT_CONFLICT' ? repair(input, env, issue, evaluation) : undefined })
  }
  for (const file of input.files) {
    if (!environment.fileIds.includes(file.id)) continue
    const { credentials } = inspectVariables(file)
    if (!credentials.length) continue
    const key = JSON.stringify([env, 'inlineCredential', file.id])
    groups.set(key, { key, env, code: 'inlineCredential', level: 'problemWarning', detail: file.path,
      refs: credentials.map(({ ref }) => ({ ...ref, service: serviceOf(ref) })) })
  }
  const preset = input.policies[env].preset
  const graph = analyzeTopology(evaluation, environment.profiles).graph
  for (const { name, ref, enabled } of graph?.services ?? []) {
    if (!enabled) continue
    const spec = record(record(evaluation.value?.services)[name])
    function suggest(code: Rule, fields: Value[]) {
      const level = input.rules[env]?.[code] ?? (preset === 'production' ? 'problemWarning' :
        preset === 'development' && code !== 'noHealth' ? 'off' : 'advice')
      if (level === 'off') return
      const key = JSON.stringify([env, code, name])
      const ignore = JSON.stringify([key, fields, level])
      groups.set(key, { env, key, code, refs: [{ ...ref, service: name }], level, detail: name, ignore })
    }
    const image = spec.image
    if (typeof image === 'string' && /:latest$/.test(image)) suggest('latestTag', [image])
    if (!spec.cpus && !spec.mem_limit && !record(record(spec.deploy).resources).limits) suggest('noLimits', [image])
    if (!spec.restart && !record(spec.deploy).restart_policy && !spec.command) suggest('noRestart', [image])
    if (!spec.healthcheck) suggest('noHealth', [image])
  }
  return [...groups.values()]
}

self.onmessage = ({ data }: MessageEvent<Scan>) => {
  const { localRevision } = data
  try {
    let step = scheduler.start(data, { full: data.full })
    const problems: Problem[] = []
    const seen = new Set<string>()
    while (true) {
      for (const group of step.snapshot.environments) {
        if (group.status === 'pending' || seen.has(group.environmentId) || !seen.size && group.environmentId !== data.environmentId) continue
        problems.push(...collect(data, group.environmentId, group.issues))
        seen.add(group.environmentId)
      }
      if (seen.size) self.postMessage({ localRevision, problems, pending: !!step.job })
      if (!step.job) break
      step = scheduler.accept(runDiagnosticJob(step.job))!
    }
  } catch {
    scheduler.clear()
    self.postMessage({ localRevision, problems: [], pending: false, failed: true })
  }
}
