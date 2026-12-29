import { sensitiveName, credentialText, analyzePorts, analyzeTopology, inspectMounts, evaluateEnvironment, type EnvironmentInput, type Value }
  from '../../../../packages/compose-core/src/index'
import type { Analysis, Diagram, FieldRow, Item, Property, Setting } from '../features/workspace/analysis'

const record = (value: Value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {}

export function analyze(input: EnvironmentInput & { profiles?: string[] }): Analysis {
  const evaluation = evaluateEnvironment(input)
  const { value, issues, sources } = evaluation
  const issue = issues.find(i => i.severity !== 'warning') ?? issues[0]
  if (!value) return { issue }
  if (!value.services) return { issue: { code: 'UNSUPPORTED_STRUCTURE', severity: 'unverified' } }
  const { graph, issues: diagnostics } = analyzeTopology(evaluation, input.profiles)
  if (!graph) return { issue, failed: true }
  const warnings = diagnostics.filter(i => 'service' in i)
  const conflicts = analyzePorts(evaluation, input.profiles).issues.filter(i => i.code === 'PORT_CONFLICT')
  const diagram: Diagram = { items: [], links: [], graph, mounts: inspectMounts(evaluation), warnings, conflicts }
  const services = record(value.services)
  const fields = new Map(sources.map(f => [JSON.stringify(f.pathSegments), f.chain]))
  const networks = new Set<string>()
  function node(kind: Item['kind'], name: string) {
    const path = JSON.stringify([kind + 's', name])
    const origins = fields.get(path)!.map(o => ({ key: o.keyRef ?? o.ref, end: o.ref.end }))
    const id = kind + ':' + name
    const item: Item = { id, kind, name, origins }
    diagram.items.push(item)
    return item
  }
  for (const { name, enabled } of graph.services) {
    const item = node('service', name)
    item.inactive = !enabled
    const spec = record(services[name])
    const { image, ports, build, healthcheck } = spec
    const properties: Property[] = []
    item.properties = properties
    function add(pathSegments: (string | number)[], value: string, container?: string) {
      const chain = fields.get(JSON.stringify(pathSegments))
      if (chain) properties.push({ field: { pathSegments, chain }, value, container })
    }
    if (Array.isArray(ports)) item.ports = ports.map((p, i) => {
      const { published, target, protocol } = record(p)
      if (published != null) add(['services', name, 'ports', i, 'published'], String(published),
        String(target) + '/' + String(protocol ?? 'tcp'))
      return (published ? published + ':' : '') + String(target) + (protocol === 'tcp' ? '' : '/' + protocol)
    })
    if (typeof image === 'string') {
      item.image = image
      add(['services', name, 'image'], image)
    }
    const settings: Setting[] = []
    item.settings = settings
    function setting(key: Setting['key'], path: string[], value?: Value, unsafe = false) {
      const chain = fields.get(JSON.stringify(['services', name, ...path])) ?? []
      const origins = chain.map(o => key === 'rename' ? o.keyRef ?? o.ref : o.ref)
      const codeOnly = unsafe || chain.some(o => o.bindings.length || o.via?.length || o.ref.kind === 'alias') ||
        (key !== 'rename' && (value === null || typeof value === 'object' && !Array.isArray(value)))
      const text = Array.isArray(value) && key === 'profiles' ? value.join(', ') :
        value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '')
      settings.push({ key, value: text, origins, codeOnly })
    }
    setting('rename', [], name, item.origins.length !== 1 ||
      graph.dependencies.some(d => d.target === name))
    if (typeof image !== 'string') setting('image', ['image'], image)
    setting('addPort', ['ports'])
    if (typeof build === 'string') setting('context', ['build'], build)
    else setting('context', ['build', 'context'], record(build).context)
    setting('dockerfile', ['build', 'dockerfile'], record(build).dockerfile, !!record(build).dockerfile_inline)
    setting('restart', ['restart'], spec.restart)
    const health = record(healthcheck)
    setting('healthcheck', ['healthcheck', 'test'], health.test, !!health.disable)
    for (const k of ['interval', 'timeout', 'retries'] as const) setting(k, ['healthcheck', k], health[k])
    for (const k of ['cpus', 'mem_limit', 'profiles'] as const) setting(k, [k], spec[k])
  }
  for (const n of graph.networks) if (!n.implicit) {
    networks.add(n.name)
    node('network', n.name)
  }
  for (const v of graph.volumes) node('volume', v.name)
  for (const { state, service, target, condition, required, restart, kind, ref } of graph.dependencies) {
    if (state !== 'active') continue
    diagram.links.push({ from: 'service:' + service, to: 'service:' + target, kind: 'dependency', ref,
      label: kind === 'depends_on' ? condition : kind,
      edit: kind === 'depends_on' ? { kind: 'dependency', action: 'update', service, name: target,
        condition, required, restart, ref } : undefined })
  }
  for (const { state, service, volume, target, readOnly, ref } of graph.mounts) {
    if (state !== 'active') continue
    diagram.links.push({ from: 'service:' + service, to: 'volume:' + volume, kind: 'mount', ref,
      label: target + (readOnly ? ' · RO' : ' · RW'),
      edit: { kind: 'mount', action: 'update', service, name: volume, type: 'volume', ref, path: target, previous: target, readOnly } })
  }
  for (const { state, service, network, ref, implicit } of graph.memberships) {
    if (state !== 'active' || !networks.has(network)) continue
    diagram.links.push({ from: 'service:' + service, to: 'network:' + network, kind: 'network', ref, label: network,
      edit: implicit ? undefined : { kind: 'network', action: 'remove', service, name: network, ref } })
  }

  // Display the effective tree, never serialize it back into a source model.
  const rows: FieldRow[] = []
  function walk(data: Value, path: (string | number)[]) {
    if (!data || typeof data !== 'object') return
    for (const [key, child] of Object.entries(data)) {
      const next = [...path, Array.isArray(data) ? Number(key) : key]
      const origin = fields.get(JSON.stringify(next))!.at(-1)!
      const branch = child !== null && typeof child === 'object' && Object.keys(child).length > 0
      rows.push({
        depth: path.length, key: Array.isArray(data) ? '-' : key + ':',
        value: branch ? '' : sensitiveName(key) || origin.bindings.some(b => sensitiveName(b.name)) ||
          typeof child === 'string' && credentialText(child) ? '••••' : JSON.stringify(child), origin: branch ? origin.keyRef ?? origin.ref : origin.ref
      })
      walk(child, next)
    }
  }
  walk(value, [])
  return { services: Object.keys(services), diagram, rows, issue }
}
