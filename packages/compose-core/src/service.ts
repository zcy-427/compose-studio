import { evaluateEnvironment } from './evaluate.ts'
import type { Evaluation, Value } from './model.ts'
import type { PreviewInput } from './preview.ts'
import { parseSource, type SourceFile, type SourceRef } from './source.ts'

export type ServiceField = 'create' | 'rename' | 'image' | 'addPort' | 'context' | 'dockerfile' |
  'restart' | 'healthcheck' | 'interval' | 'timeout' | 'retries' | 'cpus' | 'mem_limit' | 'profiles'

export type ServiceEdit = {
  name: string
  field: ServiceField
  value: string
  target: Pick<SourceFile, 'id' | 'path'>
  shared?: boolean
}

type MapValue = { [key: string]: Value }
const map = (v: Value | undefined): v is MapValue => !!v && typeof v === 'object' && !Array.isArray(v)
const validName = (v: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(v)
const key = (name: string) => /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(name) && !/^(true|false|null)$/i.test(name)
  ? name : JSON.stringify(name)
const same = (a: readonly (string | number)[], b: string[]) =>
  a.length === b.length && b.every((k, i) => a[i] === k)
const source = (evaluation: Evaluation, path: string[]) => evaluation.sources.find(s => same(s.pathSegments, path))

function parse(edit: ServiceEdit, service: MapValue): { path: string[]; value: Value } | undefined {
  const { name, field, value } = edit
  if (!validName(name) || /[\x00-\x1f$]/.test(value) || (!value && field !== 'profiles')) return
  switch (field) {
    case 'create':
    case 'image':
      if (/\s/.test(value)) return
      return field === 'create' ? { path: [], value: { image: value } } : { path: [field], value }
    case 'rename':
      if (validName(value)) return { path: [], value }
      return
    case 'addPort': {
      const parts = /^(\d+):(\d+)$/.exec(value)
      if (!parts || parts.slice(1).some(p => +p < 1 || +p > 65535)) return
      return { path: ['ports'], value: { published: String(+parts[1]), target: +parts[2], protocol: 'tcp' } }
    }
    case 'context':
      return { path: typeof service.build === 'string' ? ['build'] : ['build', 'context'], value }
    case 'dockerfile':
      if (map(service.build) && Object.hasOwn(service.build, 'dockerfile_inline')) return
      return typeof service.build === 'string'
        ? { path: ['build'], value: { context: service.build, dockerfile: value } }
        : { path: ['build', field], value }
    case 'healthcheck': {
      if (map(service.healthcheck) && service.healthcheck.disable) return
      if (!value.startsWith('[')) return { path: ['healthcheck', 'test'], value }
      try {
        const test = JSON.parse(value)
        if (Array.isArray(test) && test.length >= 2 && ['CMD', 'CMD-SHELL'].includes(test[0]) &&
            test.every(s => typeof s === 'string' && !/[\x00-\x1f$]/.test(s))) {
          return { path: ['healthcheck', 'test'], value: test }
        }
      } catch { return }
      return
    }
    case 'interval':
    case 'timeout':
      if (/^(\d+(?:\.\d+)?(?:ns|us|ms|s|m|h))+$/.test(value)) return { path: ['healthcheck', field], value }
      return
    case 'retries':
      if (/^[1-9]\d*$/.test(value) && Number.isSafeInteger(+value)) return { path: ['healthcheck', field], value: +value }
      return
    case 'restart':
      if (/^(no|always|unless-stopped|on-failure(:\d+)?)$/.test(value)) return { path: [field], value }
      return
    case 'cpus':
      if (/^\d+(\.\d+)?$/.test(value) && Number.isFinite(+value) && +value >= 0) return { path: [field], value: +value }
      return
    case 'mem_limit':
      if (/^[1-9]\d*(?:[kmgt]b?|b)?$/i.test(value)) return { path: [field], value }
      return
    case 'profiles': {
      const names = value ? value.split(',').map(s => s.trim()) : []
      if (names.every(validName) && new Set(names).size === names.length) return { path: [field], value: names }
    }
  }
}

function literal(value: Value): string {
  if (map(value)) return '{ ' + Object.entries(value).map(([k, v]) => key(k) + ': ' + literal(v)).join(', ') + ' }'
  return JSON.stringify(value)
}

// Splice one value or one new entry. Never serialize a parent from its merged value.
export function writeField(file: SourceFile, path: string[], value: Value, edit?: ServiceEdit, rename?: SourceRef) {
  const { text } = file
  const { analysis, refs } = parseSource(file, 0)
  const at = (keys: string[]) => analysis.references.find(r => same(r.pathSegments, keys))
  const newline = text.match(/\r\n?|\n/)?.[0] ?? '\n'
  let depth = path.length
  while (depth && !at(path.slice(0, depth))) depth--
  const ref = at(path.slice(0, depth))
  if (!ref || ref.kind === 'alias') return
  for (const [node, r] of refs) {
    if (node.anchor && r.start <= ref.start && r.end >= ref.end) return
  }
  const splice = (start: number, end: number, replacement: string) =>
    ({ ...file, text: text.slice(0, start) + replacement + text.slice(end) })
  if (rename && edit) {
    if (rename.fileId !== file.id || rename.kind !== 'scalar') return
    return splice(rename.start, rename.end, key(edit.value))
  }
  const raw = text.slice(ref.start, ref.end)
  const indent = ' '.repeat(ref.column - 1)
  if (depth === path.length) {
    if (edit?.field === 'addPort') {
      if (ref.kind !== 'sequence') return
      const port = JSON.stringify(edit.value)
      if (raw.startsWith('[')) {
        const i = ref.end - 1
        return splice(i, i, (raw.slice(1, -1).trim() ? ', ' : '') + port)
      }
      const suffix = raw.endsWith('\n') || raw.endsWith('\r') ? '' : newline
      return splice(ref.end, ref.end, suffix + indent + '- ' + port + newline)
    }
    if ((edit && ref.kind === 'map') || raw.includes('$') ||
        (ref.kind === 'scalar' && /[\r\n]/.test(raw)) ||
        (ref.kind === 'sequence' && /[#&*!]/.test(raw))) return
    const trailing = raw.match(/(?:\r\n?|\n)$/)?.[0] ?? ''
    return splice(ref.start, ref.end, literal(value) + trailing)
  }
  if (ref.kind !== 'map') return
  const content = edit?.field === 'addPort' ? literal([edit.value]) : literal(value)
  if (raw.startsWith('{')) {
    if (raw === '{}' && depth === 1 && edit?.field === 'create' &&
        /(?:^|[\r\n])services: *$/.test(text.slice(0, ref.start)) && /^(?:\r?\n|$)/.test(text.slice(ref.end))) {
      const start = text.slice(0, ref.start).trimEnd().length
      return splice(start, ref.end, newline + '  ' + key(edit.name) + ':' + newline + '    image: ' + literal(edit.value))
    }
    let entry = content
    for (let i = path.length - 1; i > depth; i--) entry = '{ ' + key(path[i]) + ': ' + entry + ' }'
    entry = key(path[depth]) + ': ' + entry
    return splice(ref.start + 1, ref.start + 1, entry + (raw.slice(1, -1).trim() ? ', ' : ''))
  }
  // Keep generated service bodies readable as more settings are added.
  // Only the new path is formatted; surrounding source remains byte-for-byte.
  const keys = path.slice(depth)
  if (edit?.field === 'create') keys.push('image')
  const leaf = edit?.field === 'create' ? literal(edit.value) : content
  const entry = keys.map((name, i) => (i ? newline + indent + '  '.repeat(i) : '') + key(name) + ':').join('') + ' ' + leaf
  return splice(ref.start, ref.start, entry + newline + indent)
}

export function equivalent(a: Value, b: Value): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equivalent(v, b[i]))
  return map(a) && map(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b, k) && equivalent(a[k], b[k]))
}

// Renaming references belongs to a project-wide refactor. Only rename a lone,
// unreferenced definition here, including checks for inactive services.
function referenced(services: MapValue, name: string) {
  return Object.values(services).some(service => {
    if (!map(service)) return true
    const deps = service.depends_on
    if (map(deps) ? Object.hasOwn(deps, name) : Array.isArray(deps) && deps.includes(name)) return true
    return ['links', 'volumes_from', 'network_mode', 'ipc', 'pid', 'build', 'extends'].some(k =>
      Object.hasOwn(service, k) && JSON.stringify(service[k]).includes(k === 'build' ? 'service:' + name : name))
  })
}

export function previewService(input: PreviewInput, edit: ServiceEdit) {
  const { files, environmentId, environments } = input
  const { target, field, name } = edit
  const current = environments.find(e => e.id === environmentId)
  const layer = files.find(f => f.id === target.id)
  if (!current || (layer && !current.fileIds.includes(target.id)) ||
      new Set(environments.map(e => e.id)).size !== environments.length) return
  const users = environments.filter(e => e.fileIds.includes(target.id))
  if ((!layer && users.length) || (users.length > 1 && !edit.shared)) return
  if (!layer && (files.length >= 50 || files.some(f => f.path.normalize().toLowerCase() === target.path.normalize().toLowerCase()))) return
  const affected: string[] = []
  const basePath = ['services', name]
  let file: SourceFile | undefined
  let range: SourceRef | undefined
  for (const environment of layer ? users : [current]) {
    const before = evaluateEnvironment({ ...input, environment })
    if (!before.value || !map(before.value.services)) return
    const services = before.value.services
    const service = Object.hasOwn(services, name) ? services[name] : undefined
    if (field === 'create' ? service !== undefined : !map(service)) return
    const change = parse(edit, map(service) ? service : {})
    if (!change) return
    const path = [...basePath, ...change.path]
    const origins = source(before, path)?.chain ?? []
    if (origins.some(o => o.bindings.length || o.via?.length || o.ref.kind === 'alias')) return
    if (before.sources.some(s => s.pathSegments.length > path.length &&
        path.every((k, i) => s.pathSegments[i] === k) &&
        s.chain.some(o => o.bindings.length || o.via?.length || o.ref.kind === 'alias')) && field !== 'rename') return
    const rename = field === 'rename'
    const keyRef = origins[0]?.keyRef
    if (rename && (origins.length !== 1 || !keyRef || Object.hasOwn(services, edit.value) ||
        referenced(services, name))) return
    const existing = layer ?? { ...target, text: 'services: {}\n' }
    const candidate = writeField(existing, path, change.value, edit, rename ? keyRef : undefined)
    if (!candidate || (file && file.text !== candidate.text)) return
    file = candidate
    const after = evaluateEnvironment({ ...input, files: layer ? files.map(f => f === layer ? candidate : f) : [...files, candidate],
      environment: layer ? environment : { ...environment, fileIds: [...environment.fileIds, candidate.id] } })
    if (!after.value || equivalent(before.value, after.value)) return
    // Require an exact semantic delta in every affected environment.
    if (rename) {
      services[edit.value] = services[name]
      delete services[name]
    } else {
      let parent: MapValue = before.value
      for (const k of path.slice(0, -1)) {
        if (!Object.hasOwn(parent, k)) parent[k] = {}
        const child = parent[k]
        if (!map(child)) return
        parent = child
      }
      if (field === 'addPort') {
        const ports = parent.ports ?? []
        if (!Array.isArray(ports)) return
        parent.ports = [...ports, change.value]
      } else parent[path.at(-1)!] = change.value
    }
    if (!equivalent(before.value, after.value)) return
    const origin = source(after, rename ? ['services', edit.value] : path)?.chain.at(-1)
    if (!origin || origin.ref.fileId !== file.id) return
    if (environment === current) range = rename || field === 'create' ? origin.keyRef : origin.ref
    affected.push(environment.id)
  }
  if (file && range) return { file, range, affected }
}
