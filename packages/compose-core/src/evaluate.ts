import { isAlias, isMap, isScalar, isSeq, type ParsedNode } from 'yaml'
import { parseSource, type SourceFile, type SourceRef } from './source.ts'
import { interpolate, type InterpolationContext } from './interpolation.ts'
import { merge } from './merge.ts'
import {
  issueAt, type EnvironmentInput, type Evaluation, type EvaluationIssue,
  type Field, type FieldSource, type Origin, type Value
} from './model.ts'

const maxBytes = 5 * 1024 * 1024

function readLayer(file: SourceFile, input: EnvironmentInput, issues: EvaluationIssue[],
                   context: InterpolationContext): Field | undefined {
  const { analysis, root, refs } = parseSource(file, input.localRevision ?? 0)
  if (analysis.status !== 'parsed') {
    for (const issue of analysis.issues) {
      issues.push({ ...issue, severity: analysis.status === 'syntax-error' ? 'error' : analysis.status })
    }
    return
  }
  if (!root) return
  const anchors = new Map<string, Field>()
  function read(node: ParsedNode, keyRef?: SourceRef): Field {
    const ref = refs.get(node)!
    const origin: Origin = { ref, bindings: [] }
    if (keyRef) origin.keyRef = keyRef
    if (isAlias(node)) {
      const target = anchors.get(node.source)
      if (!target) throw issueAt(ref, 'YAML_UNRESOLVED_ALIAS', 'unverified')
      return { data: target.data, chain: target.chain.concat(origin) }
    }
    let data: Field['data']
    if (isScalar(node)) {
      const value = node.value
      if (value !== null && typeof value !== 'string' && typeof value !== 'boolean' &&
          (typeof value !== 'number' || !Number.isFinite(value))) {
        throw issueAt(ref, 'UNSUPPORTED_STRUCTURE', 'unverified')
      }
      data = typeof value === 'string' && value.includes('$')
        ? interpolate(value, file.text.slice(ref.start, ref.end), origin, input, issues, context)
        : value
    } else if (isSeq(node)) {
      data = node.items.map(item => read(item))
    } else {
      const own = new Map<string, Field>()
      const inherited = new Map<string, Field>()
      for (const pair of node.items) {
        if (!isScalar(pair.key)) throw issueAt(ref, 'YAML_COMPLEX_KEY', 'unverified')
        const key = pair.key.source ?? ''
        const keyRef = refs.get(pair.key)!
        if (pair.key.anchor) anchors.set(pair.key.anchor, { data: key, chain: [{ ref: keyRef, bindings: [] }] })
        const child = pair.value ? read(pair.value, keyRef) : { data: null, chain: [{ ...origin, keyRef }] }
        if (key === '<<' && pair.key.type === 'PLAIN') {
          for (const part of Array.isArray(child.data) ? child.data : [child]) {
            if (!(part.data instanceof Map)) throw issueAt(ref, 'UNSUPPORTED_STRUCTURE', 'unverified')
            const via = part.chain.at(-1)!.ref
            for (const [name, field] of part.data) {
              if (!inherited.has(name)) {
                inherited.set(name, { data: field.data, chain: field.chain.concat({ ref: via, bindings: [] }) })
              }
            }
          }
        } else own.set(key, child)
      }
      data = new Map([...inherited, ...own])
    }
    const field = { data, chain: [origin] }
    if (node.anchor) anchors.set(node.anchor, field)
    return field
  }
  const result = read(root)
  if (!isMap(root) || !(result.data instanceof Map)) {
    throw issueAt(result.chain[0].ref, 'UNSUPPORTED_STRUCTURE', 'unverified')
  }
  const include = result.data.get('include')
  if (include) throw issueAt(include.chain[0].ref, 'EXTERNAL_REFERENCE', 'unverified')
  const services = result.data.get('services')
  if (services) {
    if (!(services.data instanceof Map)) throw issueAt(services.chain[0].ref, 'UNSUPPORTED_STRUCTURE', 'unverified')
    for (const service of services.data.values()) {
      if (!(service.data instanceof Map)) throw issueAt(service.chain[0].ref, 'UNSUPPORTED_STRUCTURE', 'unverified')
      const external = service.data.get('extends')
      if (external) throw issueAt(external.chain[0].ref, 'EXTERNAL_REFERENCE', 'unverified')
    }
  }
  return result
}

function materialize(field: Field, sources: FieldSource[], pathSegments: SourceRef['pathSegments'] = [],
                     via: SourceRef[] = []): Value {
  const { data, chain } = field
  const aliases = chain.filter(o => o.ref.kind === 'alias').map(o => o.ref)
  const through = via.concat(aliases)
  // YAML aliases are local to one document. A later overlay at the same
  // effective path did not pass through an earlier document's anchor.
  const origins = through.length ? chain.map(origin => {
    const local = through.filter(ref => ref.fileId === origin.ref.fileId && ref !== origin.ref)
    return local.length ? { ...origin, via: local } : origin
  }) : chain
  sources.push({ pathSegments, chain: origins })
  const child = (item: Field, key: string | number) => materialize(item, sources, [...pathSegments, key], through)
  if (Array.isArray(data)) return data.map(child)
  if (data instanceof Map) return Object.fromEntries(Array.from(data, ([key, item]) => [key, child(item, key)]))
  return data
}

/** Evaluate only the selected layers, using explicit session values. */
export function evaluateEnvironment(input: EnvironmentInput): Evaluation {
  return evaluate(input)
}

export function evaluate(input: EnvironmentInput, reads?: Set<string>): Evaluation {
  const { environment, files, localRevision = 0, variableGeneration = 0 } = input
  const issues: EvaluationIssue[] = []
  const base = { environmentId: environment.id, localRevision, variableGeneration, issues }
  function failed(): Evaluation {
    const status = issues.some(i => i.severity === 'rejected') ? 'rejected' :
      issues.some(i => i.severity === 'error') ? 'error' : 'unverified'
    return { ...base, status, sources: [], value: null }
  }
  const ids = environment.fileIds
  if (ids.length > 50) {
    issues.push({ code: 'INPUT_LIMIT', severity: 'rejected' })
    return failed()
  }
  const byId = new Map(files.map(file => [file.id, file]))
  if (!ids.length || byId.size !== files.length || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id))) {
    issues.push({ code: 'FILE_SELECTION', severity: 'error' })
    return failed()
  }
  const context = { remaining: maxBytes, reads }
  let bytes = 0
  let result: Field | undefined
  try {
    for (const id of ids) {
      const file = byId.get(id)!
      if (file.text.length > maxBytes || (bytes += new TextEncoder().encode(file.text).length) > maxBytes) {
        issues.push({ code: 'INPUT_LIMIT', severity: 'rejected', fileId: id })
        return failed()
      }
      const layer = readLayer(file, input, issues, context)
      if (layer && issues.every(i => i.severity === 'warning')) result = merge(result, layer)
    }
  } catch (error) {
    if (!error || typeof error !== 'object' || !('severity' in error)) throw error
    issues.push(error as EvaluationIssue)
    return failed()
  }
  if (!result || issues.some(i => i.severity !== 'warning')) return failed()
  const sources: FieldSource[] = []
  const value = materialize(result, sources) as Record<string, Value>
  return { ...base, status: 'evaluated', value, sources }
}
