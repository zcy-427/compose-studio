import { resolveVariable, runDiagnosticJob, sensitiveName, analyzeTopology, evaluateEnvironment, type Evaluation, type Value } from '../../../../packages/compose-core/src/index'
import type { Project } from '../features/workspace/project'

export type ReviewRequest = { project: Project; baselines: Record<string, Project> }
export type Difference = { path: string; before?: string; after?: string }
export type Review = { id: string; changes: Difference[]; unknown: boolean; restore?: Project['files'] }

const object = (v?: Value): v is Record<string, Value> => !!v && typeof v === 'object' && !Array.isArray(v)
function compare(a: Value | undefined, b: Value | undefined, changes: Difference[], path: string[] = []) {
  if (a === b) return
  if (object(a) && object(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      compare(Object.hasOwn(a, key) ? a[key] : undefined, Object.hasOwn(b, key) ? b[key] : undefined, changes, [...path, key])
    }
  } else if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) compare(a[i], b[i], changes, [...path, String(i)])
  } else {
    changes.push({ path: path.join('.'), before: JSON.stringify(a), after: JSON.stringify(b) })
  }
}

function broken(evaluation: Evaluation) {
  return new Set(analyzeTopology(evaluation, ['*']).issues.flatMap(i =>
    'service' in i && i.severity === 'error' ? [JSON.stringify([i.code, i.service, 'target' in i && i.target])] : []))
}

// Restoring one environment must not strand a later override or reference
// in another. Keep the entire draft if the dependency cannot be ruled out.
function restore(project: Project, original: Project, ids: string[], id: string, changes: Difference[],
                 before: Evaluation, after: Evaluation, unknown: boolean) {
  const files = project.files.slice()
  if (unknown) {
    for (const key of ids) files[files.findIndex(f => f.id === key)] = original.files.find(f => f.id === key)!
  } else {
    const edits = new Map<number, Map<number, { end: number; text: string }>>()
    for (const change of changes) {
      const origin = (value: Evaluation) => value.sources.filter(s => s.pathSegments.join('.') === change.path)
      const a = origin(before), b = origin(after)
      if (a.length !== 1 || b.length !== 1) return
      const left = a[0].chain.at(-1)!, right = b[0].chain.at(-1)!
      if (left.via || right.via || left.ref.kind !== 'scalar' || right.ref.kind !== 'scalar' ||
          left.ref.fileId !== right.ref.fileId || !ids.includes(right.ref.fileId)) return
      const index = files.findIndex(f => f.id === right.ref.fileId)
      const prior = original.files.find(f => f.id === left.ref.fileId)!
      const patches = edits.get(index) ?? new Map<number, { end: number; text: string }>()
      patches.set(right.ref.start, { end: right.ref.end, text: prior.text.slice(left.ref.start, left.ref.end) })
      edits.set(index, patches)
    }
    for (const [index, patches] of edits) {
      let { text } = files[index]
      for (const [start, p] of [...patches].sort(([a], [b]) => b - a)) text = text.slice(0, start) + p.text + text.slice(p.end)
      files[index] = { ...files[index], text }
    }
    const environment = project.environments.find(e => e.id === id)!
    const restored = evaluateEnvironment({ ...project, files, environment })
    const remaining: Difference[] = []
    compare(before.value, restored.value, remaining)
    if (remaining.length) return
  }
  if (files.some(f => !f)) return
  for (const environment of project.environments) {
    if (environment.id === id || !environment.fileIds.some(f => ids.includes(f))) continue
    const current = evaluateEnvironment({ ...project, environment })
    const next = evaluateEnvironment({ ...project, files, environment })
    if (!next.value || !current.value) return
    const previous = broken(current)
    if ([...broken(next)].some(k => !previous.has(k))) return
    const base = original.environments.find(e => e.id === environment.id)
    if (!base) return
    const prior = evaluateEnvironment({ ...original, environment: base }).value?.services
    for (const source of current.sources) {
      if (source.pathSegments.length !== 2 || source.pathSegments[0] !== 'services') continue
      const name = source.pathSegments[1]
      if (!source.chain.some(o => ids.includes(o.ref.fileId))) continue
      if ((!object(prior) || !Object.hasOwn(prior, name)) &&
          source.chain.some(o => !ids.includes(o.ref.fileId))) return
    }
  }
  return files
}

function review(project: Project, original: Project, id: string): Review | undefined {
  const environment = project.environments.find(e => e.id === id)!
  const base = original.environments.find(e => e.id === id)!
  const changed = project.files.filter(f => environment.fileIds.includes(f.id) &&
    original.files.find(o => o.id === f.id)?.text !== f.text)
  const before = evaluateEnvironment({ ...original, environment: base })
  const after = evaluateEnvironment({ ...project, environment })
  const unknown = !before.value || !after.value || [...before.issues, ...after.issues].some(i => i.code === 'VARIABLE_UNSET')
  const changes: Difference[] = []
  if (unknown) {
    for (const f of changed) changes.push({ path: f.path, before: original.files.find(o => o.id === f.id)?.text, after: f.text })
    const input = { ...project, environment }
    const previous = { ...original, environment: base }
    const ticket = { localRevision: 0, runId: 1, variableGeneration: 0 }
    const reads = new Set([...runDiagnosticJob({ ...input, ...ticket }).reads,
      ...runDiagnosticJob({ ...previous, ...ticket }).reads])
    for (const key of reads) {
      if (resolveVariable(input, key).value !== resolveVariable(previous, key).value) {
        changes.push({ path: '$' + key, before: '••••', after: '••••' })
      }
    }
  } else compare(before.value, after.value, changes)
  if (!changes.length) return
  for (const change of changes) {
    if (sensitiveName(change.path) || [before, after].some(e => e.sources.some(s =>
      s.pathSegments.join('.') === change.path && s.chain.some(o => o.bindings.length)))) {
      change.before = change.after = '••••'
    }
  }
  const ids = changed.map(f => f.id)
  return { id, changes, unknown, restore: ids.length ? restore(project, original, ids, id, changes, before, after, unknown) : undefined }
}

self.onmessage = ({ data: { project, baselines } }: MessageEvent<ReviewRequest>) => {
  const pending = Object.entries(baselines).map(([id, base]) => review(project, base, id)).filter(Boolean)
  self.postMessage(pending)
  self.close()
}
