import { evaluate } from './evaluate.ts'
import { resolveVariable } from './interpolation.ts'
import type { EnvironmentInput, EvaluationIssue } from './model.ts'
import { analyzePorts, type PortConflict, type UnverifiedPort } from './ports.ts'
import { analyzeTopology, type TopologyIssue } from './topology.ts'

type Environment = EnvironmentInput['environment'] & { profiles?: readonly string[] }
type Issue = EvaluationIssue | TopologyIssue | PortConflict | UnverifiedPort

export interface DiagnosticInput {
  files: EnvironmentInput['files']
  common?: EnvironmentInput['common']
  environments: readonly Environment[]
  environmentId: string
  localRevision: number
  variableGeneration: number
}

interface Ticket {
  runId: number
  localRevision: number
  variableGeneration: number
}

export interface DiagnosticJob extends Ticket {
  files: EnvironmentInput['files']
  common?: EnvironmentInput['common']
  environment: Environment
}

type Status = 'pending' | 'unverified' | 'error' | 'warning' | 'clear'

export interface DiagnosticReply extends Ticket {
  environmentId: string
  status: Exclude<Status, 'pending'>
  issues: Issue[]
  reads: string[]
}

export interface DiagnosticSnapshot {
  environmentId: string
  localRevision: number
  variableGeneration: number
  status: Status
  environments: { environmentId: string; status: Status; issues: Issue[] }[]
}

export interface DiagnosticStep {
  snapshot: DiagnosticSnapshot
  job?: DiagnosticJob
}

/** Pure worker entry point. No graph, effective values or write targets are cached. */
export function runDiagnosticJob(job: DiagnosticJob): DiagnosticReply {
  const { runId, localRevision, variableGeneration, environment } = job
  const reads = new Set<string>()
  const result = evaluate(job, reads)
  const base = { runId, localRevision, variableGeneration, environmentId: environment.id, reads: [...reads] }
  if (result.status !== 'evaluated') {
    return { ...base, status: 'unverified', issues: result.issues }
  }
  // Topology already carries evaluation warnings. Port analysis adds only its own issues.
  const topology = analyzeTopology(result, environment.profiles)
  const ports = analyzePorts(result, environment.profiles)
  const issues = [...topology.issues, ...ports.issues]
  const status = issues.some(i => i.severity === 'unverified') ? 'unverified' :
    issues.some(i => i.severity === 'error') ? 'error' : issues.length ? 'warning' : 'clear'
  return { ...base, status, issues }
}

function sameList(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((item, i) => item === b[i])
}

interface Entry {
  job: DiagnosticJob
  reply?: DiagnosticReply
}

function reuse(previous: Entry | undefined, job: DiagnosticJob): DiagnosticReply | undefined {
  if (!previous?.reply || previous.reply.status === 'unverified') return
  const { job: old, reply } = previous
  if (!sameList(old.environment.fileIds, job.environment.fileIds) ||
      !sameList(old.environment.profiles ?? [], job.environment.profiles ?? []) ||
      old.files.length !== job.files.length ||
      old.files.some((f, i) => f.id !== job.files[i].id || f.text !== job.files[i].text || f.path !== job.files[i].path)) return
  for (const name of reply.reads) {
    const a = resolveVariable(old, name)
    const b = resolveVariable(job, name)
    if (a.scope !== b.scope || a.input !== b.input || a.value !== b.value) return
  }
  // Unchanged source text, bindings and selection prove that all ranges still apply.
  // Advance both primary and related locations, never a graph from an older draft.
  reply.runId = job.runId
  reply.localRevision = job.localRevision
  reply.variableGeneration = job.variableGeneration
  for (const issue of reply.issues) {
    if ('ref' in issue) issue.ref.localRevision = job.localRevision
    if ('related' in issue) for (const ref of issue.related) ref.localRevision = job.localRevision
  }
  return reply
}

// Separate editors may share a worker, so run IDs are unique across schedulers.
let nextRunId = 0

// A run owns exactly one outstanding job. Starting a new run invalidates even
// a late reply from a previous A → B → A switch with identical revision numbers.
export function createDiagnostics() {
  let entries: Entry[] = []
  let pending: Entry | undefined

  function step(): DiagnosticStep {
    pending = entries.find(e => !e.reply)
    const { localRevision, variableGeneration, environment } = entries[0].job
    const environments: DiagnosticSnapshot['environments'] = entries.map(({ job, reply }) => ({
      environmentId: job.environment.id,
      status: reply?.status ?? 'pending',
      issues: reply?.issues ?? []
    }))
    const priority: Status[] = ['pending', 'unverified', 'error', 'warning', 'clear']
    const status = priority.find(s => environments.some(e => e.status === s))!
    const snapshot = { environmentId: environment.id, localRevision, variableGeneration, status, environments }
    return structuredClone(pending ? { snapshot, job: pending.job } : { snapshot })
  }

  function clear() {
    entries = []
    pending = undefined
  }

  function start(input: DiagnosticInput, options: { full?: boolean } = {}): DiagnosticStep {
    const previous = new Map(entries.map(e => [e.job.environment.id, e]))
    clear()
    const { files, common, environments, environmentId, localRevision, variableGeneration } = structuredClone(input)
    const current = environments.find(e => e.id === environmentId)
    if (!current || new Set(environments.map(e => e.id)).size !== environments.length) {
      throw new RangeError('Select one of the uniquely identified environments')
    }
    const byId = new Map(files.map(f => [f.id, f]))
    const runId = ++nextRunId
    entries = [current, ...environments.filter(e => e !== current)].map(environment => {
      // Preserve the evaluator's duplicate/missing-file checks.
      const selected = byId.size === files.length
        ? environment.fileIds.flatMap(id => byId.get(id) ?? []) : files
      const job = { runId, localRevision, variableGeneration, environment, files: selected, common }
      return { job, reply: options.full ? undefined : reuse(previous.get(environment.id), job) }
    })
    return step()
  }

  function accept(reply: DiagnosticReply): DiagnosticStep | undefined {
    if (!pending) return
    const { job } = pending
    if (reply.runId !== job.runId || reply.environmentId !== job.environment.id ||
        reply.localRevision !== job.localRevision || reply.variableGeneration !== job.variableGeneration) return
    pending.reply = structuredClone(reply)
    return step()
  }

  return { start, accept, clear }
}
