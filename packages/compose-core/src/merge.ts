import { issueAt, type Field, type Scalar } from './model.ts'

function unsupported(field: Field): never {
  throw issueAt(field.chain.at(-1)!.ref, 'UNSUPPORTED_STRUCTURE', 'unverified')
}

function literal(field: Field): Scalar {
  if (field.data !== null && typeof field.data === 'object') unsupported(field)
  return field.data
}

function attributes(item: Field, entries: Record<string, Scalar>): Map<string, Field> {
  return new Map(Object.entries(entries).map(([key, data]) => [key, { data, chain: item.chain }]))
}

const portKeys = ['host_ip', 'target', 'published', 'protocol']

function unresolvedPort(item: Field) {
  const unresolved = (field?: Field) => field?.chain.some(o => o.bindings.some(b => b.unresolved))
  const fields = item.data
  return fields instanceof Map ? portKeys.some(key => unresolved(fields.get(key))) : unresolved(item)
}

function port(item: Field) {
  let fields: Map<string, Field>
  if (item.data instanceof Map) fields = new Map(item.data)
  else {
    // Read the two port components from the right so an IPv6 host may contain colons.
    const match = /^(?:(?:(.*):)?(\d+(?:-\d+)?|):)?(\d+(?:-\d+)?)(?:\/([a-z]+))?$/.exec(String(literal(item)))
    if (!match) unsupported(item)
    const [, host, published, target, protocol = 'tcp'] = match
    fields = attributes(item, { target, protocol })
    if (host) fields.set('host_ip', { data: host.replace(/^\[([^\]]+)\]$/, '$1'), chain: item.chain })
    if (published !== undefined) fields.set('published', { data: published, chain: item.chain })
  }
  const target = fields.get('target')
  if (!target || !/^\d+(?:-\d+)?$/.test(String(literal(target)))) unsupported(item)
  if (!String(target.data).includes('-')) fields.set('target', { ...target, data: Number(target.data) })
  const published = fields.get('published')
  if (published) fields.set('published', { ...published, data: String(literal(published)) })
  if (!fields.has('protocol')) fields.set('protocol', { data: 'tcp', chain: item.chain })
  return fields
}

function volume(item: Field) {
  if (item.data instanceof Map) return new Map(item.data)
  const spec = String(literal(item))
  // A Windows drive letter belongs to the host path, not the column separator.
  const split = spec.indexOf(':', /^[A-Za-z]:[\\/]/.test(spec) ? 2 : 0)
  const source = split < 0 ? '' : spec.slice(0, split)
  const [target, mode, ...extra] = spec.slice(split + 1).split(':')
  if (!target || extra.length || (mode && mode !== 'ro' && mode !== 'rw')) unsupported(item)
  const type = /^(?:[./~\\]|[A-Za-z]:)/.test(source) ? 'bind' : 'volume'
  const fields = attributes(item, { type, target })
  if (source) fields.set('source', { data: source, chain: item.chain })
  if (mode) fields.set('read_only', { data: mode === 'ro', chain: item.chain })
  return fields
}

// Within a unique list a later declaration replaces the matching slot. Keep
// previous origins for shared attributes, but don't inherit stale options.
function resources(name: string, items: Field[]): Field[] {
  const slots = new Map<string, Field>()
  for (const item of items) {
    // Empty substitution can turn "80${PORT}80" into a plausible "8080".
    // Never let an unresolved declaration replace a known mapping.
    if (name === 'ports' && unresolvedPort(item)) {
      slots.set('unresolved:' + slots.size, item)
      continue
    }
    const fields = name === 'ports' ? port(item) : volume(item)
    const keys = name === 'ports' ? portKeys : ['target']
    const identity = keys.map(key => fields.has(key) ? literal(fields.get(key)!) : null)
    if (name === 'volumes' && (typeof identity[0] !== 'string' || !identity[0])) unsupported(item)
    const id = JSON.stringify(identity)
    const old = slots.get(id)
    if (old && old.data instanceof Map) {
      for (const [key, current] of fields) {
        const prior = old.data.get(key)
        if (prior) fields.set(key, { ...current, chain: prior.chain.concat(current.chain) })
      }
    }
    slots.set(id, { data: fields, chain: old ? old.chain.concat(item.chain) : item.chain })
  }
  return [...slots.values()]
}

function namedEntries(field: Field, name: string) {
  const entries = new Map<string, Field>()
  if (field.data instanceof Map) {
    for (const [key, child] of field.data) {
      const value = literal(child)
      entries.set(key, { ...child, data: value === null ? null : String(value) })
    }
  } else if (Array.isArray(field.data)) {
    for (const child of field.data) {
      const text = literal(child)
      if (typeof text !== 'string') unsupported(child)
      const equal = text.indexOf('=')
      const key = equal < 0 ? text : text.slice(0, equal)
      const data = equal < 0 ? (name === 'labels' ? '' : null) : text.slice(equal + 1)
      const previous = entries.get(key)
      entries.set(key, { data, chain: previous ? previous.chain.concat(child.chain) : child.chain })
    }
  } else unsupported(field)
  return entries
}

// An overlay may switch between sequence and mapping notation. Convert only
// when needed and retain each short entry's original source index.
function relationMap(items: Field[], name: string) {
  const fields = new Map<string, Field>()
  for (const item of items) {
    if (typeof item.data !== 'string') unsupported(item)
    fields.set(item.data, {
      data: name === 'networks' ? null : attributes(item, { condition: 'service_started', required: true }),
      chain: item.chain
    })
  }
  return fields
}

export function merge(previous: Field | undefined, next: Field, path: string[] = []): Field {
  const chain = previous ? previous.chain.concat(next.chain) : next.chain
  let prior = previous?.data
  let data = next.data
  const service = path[0] === 'services' && path.length === 3
  const name = path[2]
  if (service && (name === 'depends_on' || name === 'networks')) {
    if ((data instanceof Map || Array.isArray(data)) && Array.isArray(prior)) prior = relationMap(prior, name)
    if (prior instanceof Map && Array.isArray(data)) data = relationMap(data, name)
  }
  if (service && (name === 'environment' || name === 'labels') && data !== null) {
    data = namedEntries(next, name)
  }
  if (data instanceof Map) {
    const fields = new Map(prior instanceof Map ? prior : [])
    for (const [key, child] of data) fields.set(key, merge(fields.get(key), child, [...path, key]))
    return { chain, data: fields }
  }
  if (Array.isArray(data)) {
    const replace = (service && (name === 'command' || name === 'entrypoint')) ||
      (path[0] === 'services' && path.length === 4 && name === 'healthcheck' && path[3] === 'test')
    if (!replace && Array.isArray(prior)) data = prior.concat(data)
    if (service && (name === 'ports' || name === 'volumes')) data = resources(name, data)
  }
  return { chain, data }
}
