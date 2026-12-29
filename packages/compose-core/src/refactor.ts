import { isMap, isScalar, isSeq, type ParsedNode } from 'yaml'
import { parseSource, type SourceFile } from './source.ts'
import { evaluateEnvironment } from './evaluate.ts'
import { equivalent, previewService, writeField } from './service.ts'
import { previewRelation } from './relations.ts'
import type { Value } from './model.ts'
import type { PreviewInput } from './preview.ts'

type Dict = Record<string, Value>
const dict = (v: Value | undefined): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
const own = (v: Dict, k: string) => Object.hasOwn(v, k) ? v[k] : undefined
export type Batch = { kind: 'batch'; field: 'cpus' | 'mem_limit' | 'restart' | 'profiles' | 'environment' | 'labels' | 'network'
  value: string; key?: string; overwrite?: boolean }
export type Refactor = Batch | { kind: 'rename'; value: string } | { kind: 'delete' } |
  { kind: 'copy'; volumes: 'independent' | 'reuse' | 'omit' }
type Change = { start: number; end: number; text: string }
type Path = (string | number)[]
const stop = (): never => { throw Error('unsafe refactor') }

// Work with literal nodes, never with interpolated values. Keep key and value
// ranges separate so that renaming a dependency preserves its options.
function document(file: SourceFile) {
  const { root, analysis } = parseSource(file, 0)
  const nodes = new Map<string, ParsedNode>()
  const keys = new Map<string, ParsedNode>()
  function read(node: ParsedNode, path: Path): Value {
    nodes.set(JSON.stringify(path), node)
    if (node.anchor || node.tag) stop()
    if (isScalar(node)) return node.value as Value
    if (isSeq(node)) return node.items.map((v, i) => read(v, [...path, i]))
    if (!isMap(node)) return stop()
    return Object.fromEntries(node.items.map(p => {
      if (!isScalar(p.key) || p.key.anchor || p.key.source === '<<') return stop()
      const name = p.key.source ?? ''
      keys.set(JSON.stringify([...path, name]), p.key)
      return [name, p.value ? read(p.value, [...path, name]) : null]
    }))
  }
  if (!root || analysis.status !== 'parsed') return stop()
  const raw = read(root, [])
  if (!dict(raw)) return stop()
  const changes: Change[] = []
  function replace(path: Path, text: string, key = false) {
    const node = (key ? keys : nodes).get(JSON.stringify(path)) ?? stop()
    const [start, end] = node.range
    if (!isScalar(node) || /[\r\n]/.test(file.text.slice(start, end))) stop()
    changes.push({ start, end, text: JSON.stringify(text) })
  }
  function remove(path: Path, selected: Set<string | number>) {
    const node = nodes.get(JSON.stringify(path))
    if (!isMap(node) && !isSeq(node)) return stop()
    const seq = isSeq(node)
    const rows = isMap(node) ? node.items.map(p => ({
      name: isScalar(p.key) ? p.key.source ?? '' : stop(), first: p.key, last: p.value ?? p.key
    })) : node.items.map((item, i) => ({ name: i, first: item, last: item }))
    const { text } = file
    const startAt = (i: number) => {
      const index = rows[i].first.range[0]
      if (node.flow) return index
      const line = Math.max(text.lastIndexOf('\n', index - 1), text.lastIndexOf('\r', index - 1)) + 1
      if (!(seq ? /^ *- *$/ : /^ *$/).test(text.slice(line, index))) stop()
      return line
    }
    for (let i = 0; i < rows.length;) {
      if (!selected.has(rows[i].name)) { i++; continue }
      const first = i
      while (i < rows.length && selected.has(rows[i].name)) i++
      const all = !first && i === rows.length
      let start = all ? node.range[0] : startAt(first)
      let end = all ? node.range[1] : i < rows.length ? startAt(i) : rows[i - 1].last.range[2]
      if (!all && node.flow && i === rows.length) {
        start = rows[first - 1].last.range[1]
        end = rows[i - 1].last.range[1]
      }
      const chunk = text.slice(start, end)
      if (chunk.includes('#')) stop()
      changes.push({ start, end, text: all ? (seq ? '[]' : '{}') + (chunk.match(/(?:\r\n?|\n)$/)?.[0] ?? '') : '' })
    }
  }
  function finish() {
    let text = file.text
    for (const c of changes.sort((a, b) => b.start - a.start)) text = text.slice(0, c.start) + c.text + text.slice(c.end)
    return text === file.text ? file : { ...file, text }
  }
  return { raw, file, replace, remove, finish }
}

function unique(names: Set<string>, name: string) {
  let n = name + '-copy'
  for (let i = 2; names.has(n); i++) n = name + '-copy-' + i
  names.add(n)
  return n
}

function links(spec: Dict, targets: Map<string, string>, base: Path, notes: string[], doc?: ReturnType<typeof document>) {
  for (const key of ['depends_on', 'links', 'volumes_from', 'network_mode', 'pid', 'ipc', 'extends', 'build']) {
    let value = own(spec, key)
    let path = [...base, key]
    if (key === 'extends' || key === 'build') {
      if (!dict(value) || (key === 'extends' && value.file)) continue
      const sub = key === 'extends' ? 'service' : 'additional_contexts'
      path.push(sub)
      value = own(value, sub)
    }
    if (value == null) continue
    const mapKeys = key === 'depends_on' && dict(value)
    const parts = Array.isArray(value) ? value.map((v, i) => [i, v] as const) :
      dict(value) ? Object.entries(value) : [[null, value] as const]
    const removed = new Set<string | number>()
    for (const [index, part] of parts) {
      const str = mapKeys ? index : part
      if (typeof str !== 'string' || str.includes('$')) return stop()
      const match = ['network_mode', 'pid', 'ipc', 'build'].includes(key) ?
        /^((?:[^=]+=)?service:)([^:]+)$/.exec(str) : /^()([^:]+)(:.*)?$/.exec(str)
      if (!match || !targets.has(match[2])) continue
      const next = targets.get(match[2])!
      notes.push([...base, key].join('.') + ' · ' + match[2] + (next ? ' → ' + next : ' → ∅'))
      const replacement = match[1] + next + (match[3] ?? '')
      if (!next) {
        if (index === null) {
          doc?.remove(base, new Set([key]))
          delete spec[key]
        } else removed.add(index)
        continue
      }
      doc?.replace(index === null ? path : [...path, index], replacement, mapKeys)
      if (mapKeys && dict(value)) {
        if (Object.hasOwn(value, next)) stop()
        value[next] = part
        delete value[String(index)]
      } else if (Array.isArray(value)) value[Number(index)] = replacement
      else if (dict(value)) value[String(index)] = replacement
      else if (key === 'extends' && dict(spec.extends)) spec.extends.service = replacement
      else spec[key] = replacement
    }
    if (removed.size) {
      doc?.remove(path, removed)
      if (Array.isArray(value)) spec[key] = value.filter((_, i) => !removed.has(i))
      else if (dict(value)) for (const k of removed) delete value[k]
    }
  }
}

function structural(input: PreviewInput, selected: string[], action: Exclude<Refactor, Batch>) {
  const docs = input.files.filter(f => input.environments.some(e => e.fileIds.includes(f.id))).map(document)
  const names = new Set<string>(), volumes = new Set<string>(), ports = new Set<number>()
  const notes: string[] = [], suspects: string[] = []
  for (const { raw } of docs) {
    if (dict(raw.services)) Object.keys(raw.services).forEach(n => names.add(n))
    if (dict(raw.volumes)) Object.keys(raw.volumes).forEach(n => volumes.add(n))
  }
  for (const environment of input.environments) {
    const services = evaluateEnvironment({ ...input, environment }).value?.services
    if (!dict(services)) return stop()
    for (const spec of Object.values(services)) if (dict(spec) && Array.isArray(spec.ports)) {
      for (const p of spec.ports) if (dict(p) && p.published) {
        const [lo, hi = lo] = String(p.published).split('-').map(Number)
        if (!(lo >= 1 && lo <= hi && hi <= 65535)) return stop()
        for (let i = lo; i <= hi; i++) ports.add(i)
      }
    }
  }
  if (selected.some(n => !names.has(n))) return stop()
  if (action.kind === 'rename' && (selected.length !== 1 || names.has(action.value) ||
      !/^[a-zA-Z0-9][\w.-]*$/.test(action.value))) return stop()
  const targets = new Map(selected.map(n => [n, action.kind === 'copy' ? unique(names, n) :
    action.kind === 'rename' ? action.value : '']))
  const fresh = new Map<string, string>()
  const newPorts = new Map<string, number>()
  const result = new Map<string, SourceFile>()
  for (const doc of docs) {
    const { raw, file } = doc
    if (!dict(raw.services)) continue
    const services = raw.services
    let candidate = file
    const removed = new Set<string>()
    for (const [name, spec] of Object.entries(services)) {
      if (!dict(spec)) return stop()
      const target = targets.get(name)
      const path = ['services', name]
      if (action.kind === 'copy') {
        if (!target) continue
        const clone = structuredClone(spec)
        links(clone, targets, path, notes)
        delete clone.container_name
        if (Array.isArray(clone.ports)) clone.ports = clone.ports.map(p => {
          const match = typeof p === 'string' ? /^(.*:|)(\d+)(:\d+(?:\/\w+)?)$/.exec(p) : null
          if (!match && typeof p === 'string' && /[:$]/.test(p)) return stop()
          const old = match?.[2] ?? (dict(p) ? p.published : null)
          if (old == null) return p
          const id = JSON.stringify([name, p])
          if (!newPorts.has(id)) {
            if (!/^\d+$/.test(String(old)) || ports.size >= 65535) return stop()
            let n = Number(old) % 65535 + 1
            while (ports.has(n)) n = n % 65535 + 1
            newPorts.set(id, n)
            ports.add(n)
            notes.push(name + ' · ' + old + ' → ' + n)
          }
          const port = newPorts.get(id)!
          return match ? match[1] + port + match[3] : { ...(p as Dict), published: String(port) }
        })
        if (Array.isArray(clone.volumes)) clone.volumes = clone.volumes.flatMap<Value>(m => {
          const chunks = typeof m === 'string' ? m.split(':') : []
          const src = dict(m) && m.type === 'volume' && !m.read_only ? m.source :
            chunks.length >= 2 && !chunks[2]?.split(',').includes('ro') ? chunks[0] : null
          if (typeof src !== 'string' || !/^[\w.-]+$/.test(src) || src.startsWith('.') || action.volumes === 'reuse') return [m]
          if (action.volumes === 'omit') return []
          if (!fresh.has(src)) fresh.set(src, unique(volumes, src))
          const copy = fresh.get(src)!
          notes.push(src + ' → ' + copy)
          if (!dict(raw.volumes) || !Object.hasOwn(raw.volumes, copy)) {
            candidate = writeField(candidate, ['volumes', copy], {}) ?? stop()
            raw.volumes = { ...(dict(raw.volumes) ? raw.volumes : {}), [copy]: {} }
          }
          return [dict(m) ? { ...m, source: copy } : [copy, ...chunks.slice(1)].join(':')]
        })
        candidate = writeField(candidate, ['services', target], clone) ?? stop()
        services[target] = clone
        notes.push(file.path + ' · ' + name + ' → ' + target)
        continue
      }
      if (target === '') {
        removed.add(name)
        delete services[name]
        notes.push(file.path + ' · ' + name + ' → ∅')
        continue
      }
      if (target) {
        doc.replace(path, target, true)
        services[target] = spec
        delete services[name]
        notes.push(file.path + ' · ' + name + ' → ' + target)
      }
      links(spec, targets, path, notes, doc)
      for (const [k, v] of Object.entries(spec)) if (selected.some(n => JSON.stringify(v).includes(n))) {
        suspects.push(file.path + ' · ' + name + '.' + k)
      }
    }
    if (removed.size) doc.remove(['services'], removed)
    if (action.kind !== 'copy') candidate = doc.finish()
    if (!equivalent(document(candidate).raw, raw)) return stop()
    result.set(file.id, candidate)
  }
  return { files: input.files.map(f => result.get(f.id) ?? f), notes, suspects }
}

function batch(input: PreviewInput, names: string[], action: Batch) {
  const environment = input.environments.find(e => e.id === input.environmentId) ?? stop()
  const target = input.files.find(f => f.id === environment.fileIds.at(-1)) ?? stop()
  if (input.environments.some(e => e !== environment && e.fileIds.includes(target.id))) return stop()
  const { field, value, key, overwrite } = action
  let file = target
  const notes: string[] = []
  const files = () => input.files.map(f => f === target ? file : f)
  for (const name of names) {
    const current = { ...input, files: files() }
    if (field === 'environment' || field === 'labels') {
      if (!key || !/^[A-Za-z_][\w.-]*$/.test(key) || /[\r\n$]/.test(value)) return stop()
      const before = evaluateEnvironment({ ...current, environment })
      const services = before.value?.services
      const spec = dict(services) && own(services, name)
      if (!spec || !dict(spec)) return stop()
      const path = ['services', name, field, key]
      const data = spec[field] ?? {}
      if (!dict(data) || (!overwrite && Object.hasOwn(data, key)) || before.sources.some(s =>
        s.pathSegments.every((k, i) => path[i] === k) &&
        s.chain.some(o => o.bindings.length || o.via?.length || o.ref.kind === 'alias'))) return stop()
      file = writeField(file, path, value) ?? stop()
      spec[field] = { ...data, [key]: value }
      const after = evaluateEnvironment({ ...input, files: files(), environment })
      if (!after.value || !equivalent(before.value!, after.value)) return stop()
    } else if (field === 'network') {
      file = previewRelation(current, { file, service: name, name: value, kind: 'network', action: 'add' })?.file ?? stop()
    } else {
      file = previewService(current, { name, field, value, target })?.file ?? stop()
    }
    notes.push(name + ' · ' + field + (key ? '.' + key : ''))
  }
  return { files: files(), notes, suspects: [] as string[] }
}

export function previewRefactor(input: PreviewInput, names: string[], action: Refactor) {
  if (!names.length || new Set(names).size !== names.length) return
  try {
    const plan = action.kind === 'batch' ? batch(input, names, action) : structural(input, names, action)
    const changed = plan.files.filter((f, i) => f.text !== input.files[i].text)
    if (!changed.length) return
    const affected = input.environments.filter(e => changed.some(f => e.fileIds.includes(f.id)))
    for (const environment of affected) {
      if (!evaluateEnvironment({ ...input, files: plan.files, environment }).value) return
    }
    return { ...plan, changed: changed.map(f => f.path), affected: affected.map(e => e.id) }
  } catch { return }
}
