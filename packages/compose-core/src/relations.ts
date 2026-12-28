import { isMap, isScalar, isSeq, type ParsedNode } from 'yaml'
import { evaluateEnvironment } from './evaluate.ts'
import type { Evaluation, Value } from './model.ts'
import type { PreviewInput } from './preview.ts'
import { equivalent, writeField } from './service.ts'
import { parseSource, type SourceFile, type SourceRef } from './source.ts'
import { connectionError } from './relationRules.ts'
export { connectionError } from './relationRules.ts'
import { analyzeTopology } from './topology.ts'

type Dict = Record<string, Value>
type MountType = 'volume' | 'bind' | 'anonymous' | 'tmpfs'
export type Mount = {
  service: string; type: MountType; name: string; path: string; readOnly: boolean
  ref: SourceRef; duplicate: boolean; standalone: boolean
}
export type RelationEdit = {
  action: 'declare' | 'add' | 'update' | 'remove'
  kind: 'dependency' | 'network' | 'mount'
  service: string; name: string
  condition?: string; required?: boolean; restart?: boolean
  type?: MountType; path?: string; previous?: string; readOnly?: boolean
  file: Pick<SourceFile, 'id' | 'path'>; shared?: boolean
}

const dict = (v: Value | undefined): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
const same = (ref: SourceRef, path: string[]) =>
  ref.pathSegments.length === path.length && path.every((k, i) => k === ref.pathSegments[i])
const own = (obj: Dict, k: string) => Object.hasOwn(obj, k) ? obj[k] : undefined

/** Include non-node mounts without guessing whether a bind source exists or is a file. */
export function inspectMounts(evaluation: Evaluation): Mount[] {
  const services = evaluation.value?.services
  if (!dict(services)) return []
  const index = new Map(evaluation.sources.map(s => [JSON.stringify(s.pathSegments), s.chain]))
  const mounts: Mount[] = []
  for (const [service, spec] of Object.entries(services)) {
    if (!dict(spec)) continue
    const seen = new Map<string, Mount>()
    for (const key of ['volumes', 'tmpfs'] as const) {
      const data = spec[key]
      const items = Array.isArray(data) ? data : typeof data === 'string' ? [data] : []
      items.forEach((m, i) => {
        const path = ['services', service, key, ...(Array.isArray(data) ? [i] : [])]
        const chain = index.get(JSON.stringify(path))!
        const ref = chain.at(-1)!.ref
        const entry = dict(m) ? m : undefined
        const target = entry?.target ?? (typeof m === 'string' ? m.split(':')[0] : null)
        if (typeof target !== 'string') return
        const type = key === 'tmpfs' ? 'tmpfs' : entry?.type
        if (type !== 'bind' && type !== 'volume' && type !== 'tmpfs') return
        const name = typeof entry?.source === 'string' ? entry.source : ''
        const earlier = seen.get(target)
        if (earlier) earlier.duplicate = true
        const mount: Mount = { service, name, path: target, ref,
          type: type === 'volume' && !name ? 'anonymous' : type, standalone: key === 'tmpfs',
          readOnly: entry?.read_only === true || (typeof m === 'string' && /[:,]ro(?:,|$)/.test(m)),
          duplicate: !!earlier || new Set(chain.map(o => o.ref.fileId)).size < chain.length }
        seen.set(target, mount)
        mounts.push(mount)
      })
    }
  }
  return mounts
}

// Only the edited collection in the selected source is eligible for rewriting.
// Reject indirect values and attached metadata rather than expanding or losing them.
function collection(file: SourceFile, path: string[]) {
  const { analysis, refs } = parseSource(file, 0)
  const ref = analysis.references.find(r => same(r, path))
  if (!ref) return
  const raw = file.text.slice(ref.start, ref.end)
  if (/[#$]/.test(raw)) return null
  let node: ParsedNode | undefined
  for (const [n, r] of refs) {
    if (r === ref) node = n
    if (r.start >= ref.start && r.end <= ref.end &&
        (n.anchor || n.tag || n.comment || n.commentBefore || r.kind === 'alias')) return null
  }
  function read(n: ParsedNode): Value {
    if (isScalar(n)) return n.value as Value
    if (isSeq(n)) return n.items.map(read)
    if (isMap(n)) return Object.fromEntries(n.items.map(p =>
      [isScalar(p.key) ? p.key.source : '', p.value ? read(p.value) : null]))
    return null
  }
  return node ? read(node) : null
}

function entries(value: Value | undefined, dependency: boolean): Dict | undefined {
  if (value === undefined) return {}
  if (dict(value)) return { ...value }
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string') || new Set(value).size !== value.length) return
  return Object.fromEntries(value.map(k => [k, dependency ? { condition: 'service_started', required: true } : null]))
}

function changeLinks(value: Value | undefined, edit: RelationEdit) {
  const { name, action, kind, condition = 'service_started', restart = false, required = true } = edit
  const dependency = kind === 'dependency'
  const links = entries(value, dependency)
  if (!links || !['service_started', 'service_healthy', 'service_completed_successfully'].includes(condition)) return
  if (action === 'remove') {
    if (!Object.hasOwn(links, name)) return
    delete links[name]
  } else if (dependency) {
    const old = own(links, name)
    if (old != null && !dict(old)) return
    links[name] = { ...old, condition, restart, required }
  } else links[name] = null
  return links
}

function changeMounts(value: Value | undefined, edit: RelationEdit, index: number) {
  const { action, type = 'volume', name, path, readOnly = false } = edit
  if (value !== undefined && !Array.isArray(value)) return
  const list = [...(value ?? [])]
  if (action !== 'add' && (index < 0 || index >= list.length)) return
  if (action === 'remove') {
    list.splice(index, 1)
    return list
  }
  if (!path?.startsWith('/') || /[\x00-\x1f$:]/.test(path) || !['volume', 'anonymous', 'bind', 'tmpfs'].includes(type)) return
  if (type === 'bind' && (!name || /[\x00-\x1f$]/.test(name))) return
  const old = list[index]
  const next = { ...(dict(old) ? old : {}), type: type === 'anonymous' ? 'volume' : type,
    ...(type === 'volume' || type === 'bind' ? { source: name } : {}), target: path, read_only: readOnly }
  if (action === 'add') list.push(next)
  else list[index] = next
  return list
}

function plan(before: Evaluation, file: SourceFile, edit: RelationEdit) {
  const { graph } = analyzeTopology(before, ['*'])
  const mounts = inspectMounts(before)
  if (!before.value || !graph || connectionError(graph, mounts, edit)) return
  const { action, kind, name, service } = edit
  const expected = structuredClone(before.value)
  if (action === 'declare') {
    if (kind === 'dependency' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) return
    const key = kind === 'network' ? 'networks' : 'volumes'
    const old = expected[key] ?? {}
    if (!dict(old) || Object.hasOwn(old, name)) return
    expected[key] = { ...old, [name]: {} }
    return { path: [key, name], value: {}, expected }
  }
  const services = expected.services
  if (!dict(services)) return
  const spec = own(services, service)
  if (!dict(spec)) return
  const key = kind === 'dependency' ? 'depends_on' : kind === 'network' ? 'networks' : 'volumes'
  const path = ['services', service, key]
  const local = collection(file, path)
  if (local === null) return
  if (kind === 'mount') {
    if (action !== 'remove' && (edit.type ?? 'volume') === 'volume' && !graph.volumes.some(v => v.name === name)) return
    const group = mounts.filter(m => m.service === service && !m.standalone)
    const index = group.findIndex(m => m.path === edit.previous)
    const mount = group[index]
    if (action !== 'add' && (!mount || mount.duplicate || mount.ref.fileId !== file.id ||
        mount.type !== (edit.type ?? 'volume') || mount.name !== name)) return
    const rawIndex = action === 'add' ? -1 : Number(mount.ref.pathSegments.at(-1))
    if (!Number.isInteger(rawIndex)) return
    const value = changeMounts(local, edit, rawIndex)
    const effective = changeMounts(spec[key], edit, action === 'add' ? -1 : index)
    if (!value || !effective) return
    spec[key] = effective
    return { path, value, expected }
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) return
  if (kind === 'network' && (spec.network_mode != null || action === 'update' ||
      (action === 'add' && !graph.networks.some(n => n.name === name)))) return
  if (kind === 'dependency' && action !== 'remove' && !graph.services.some(s => s.name === name)) return
  const original = entries(spec[key], kind === 'dependency')
  if (!original || (action === 'add') === Object.hasOwn(original, name)) return
  const value = changeLinks(local, edit)
  const effective = changeLinks(spec[key], edit)
  if (!value || !effective) return
  spec[key] = effective
  return { path, value, expected }
}

/** Apply nothing until every user of the selected layer has the exact intended result. */
export function previewRelation(input: PreviewInput, edit: RelationEdit) {
  const { files, environments, environmentId } = input
  const current = environments.find(e => e.id === environmentId)
  const layer = files.find(f => f.id === edit.file.id)
  const users = environments.filter(e => e.fileIds.includes(edit.file.id))
  if (!current || (layer && !users.includes(current)) || (users.length > 1 && !edit.shared) ||
      new Set(environments.map(e => e.id)).size !== environments.length) return
  if (!layer && (users.length || files.length >= 50 || files.some(f =>
    f.path.normalize().toLowerCase() === edit.file.path.normalize().toLowerCase()))) return
  const original = layer ?? { ...edit.file, text: 'services: {}\n' }
  let file: SourceFile | undefined
  let range: SourceRef | undefined
  const affected: string[] = []
  for (const environment of layer ? users : [current]) {
    const before = evaluateEnvironment({ ...input, environment })
    const change = plan(before, original, edit)
    if (!change) return
    const candidate = writeField(original, change.path, change.value)
    if (!candidate || candidate.text === original.text || (file && candidate.text !== file.text)) return
    const after = evaluateEnvironment({ ...input,
      files: layer ? files.map(f => f === layer ? candidate : f) : [...files, candidate],
      environment: layer ? environment : { ...environment, fileIds: [...environment.fileIds, candidate.id] } })
    if (!after.value || !equivalent(change.expected, after.value)) return
    const origin = after.sources.find(s => s.pathSegments.length === change.path.length &&
      change.path.every((k, i) => k === s.pathSegments[i]))?.chain.find(o => o.ref.fileId === candidate.id)
    if (!origin) return
    if (environment === current) range = edit.action === 'declare' ? origin.keyRef : origin.ref
    file = candidate
    affected.push(environment.id)
  }
  if (file && range) return { file, range, affected }
}
