import type { Evaluation, EvaluationIssue, Value } from './model.ts'
import type { SourceRef } from './source.ts'
import { dependencyCycles } from './cycles.ts'

type Mapping = { [key: string]: Value }
type State = 'active' | 'source-inactive' | 'target-inactive' | 'missing'
type Relation = { service: string; state: State; ref: SourceRef }

export interface Dependency extends Relation {
  target: string
  kind: 'depends_on' | 'links' | 'volumes_from' | 'network_mode'
  condition: string
  required: boolean
  restart: boolean
}

export interface Topology {
  services: { name: string; enabled: boolean; profiles: string[]; ref: SourceRef }[]
  networks: { name: string; implicit: boolean; ref?: SourceRef }[]
  volumes: { name: string; ref: SourceRef }[]
  dependencies: Dependency[]
  memberships: (Relation & { network: string; implicit: boolean })[]
  mounts: (Relation & { volume: string; target: string; readOnly: boolean })[]
}

export interface TopologyIssue {
  code: 'MISSING_SERVICE' | 'INACTIVE_DEPENDENCY' | 'MISSING_NETWORK' | 'MISSING_VOLUME'
    | 'DEPENDENCY_CYCLE' | 'NO_SHARED_NETWORK' | 'UNSUPPORTED_RELATION'
  severity: 'error' | 'warning' | 'unverified'
  service: string
  target?: string
  ref: SourceRef
  related: SourceRef[]
  cycle?: string[]
}

export interface TopologyAnalysis {
  environmentId: string
  localRevision: number
  variableGeneration: number
  profiles: string[]
  status: 'analyzed' | 'error' | 'unverified' | 'rejected'
  graph: Topology | null
  issues: (EvaluationIssue | TopologyIssue)[]
}

function mapping(value: Value | undefined): value is Mapping {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function strings(value: Value | undefined): value is string[] {
  return Array.isArray(value) && value.every(v => typeof v === 'string')
}

export function selectProfiles(value: Value | undefined, selected: ReadonlySet<string>) {
  const profiles = value ?? []
  if (!strings(profiles)) return
  const enabled = !profiles.length || selected.has('*') || profiles.some(p => selected.has(p))
  return { enabled, profiles: [...profiles] }
}

/** Reselect profiles without mutating the evaluated environment or its source files. */
export function analyzeTopology(evaluation: Evaluation, profiles: readonly string[] = []): TopologyAnalysis {
  const { environmentId, localRevision, variableGeneration, value } = evaluation
  const selected = new Set(profiles)
  const issues: TopologyAnalysis['issues'] = [...evaluation.issues]
  const base = { environmentId, localRevision, variableGeneration, profiles: [...selected], issues }
  if (evaluation.status !== 'evaluated' || !value) {
    const status = evaluation.status === 'evaluated' ? 'unverified' : evaluation.status
    return { ...base, graph: null, status }
  }

  const index = new Map(evaluation.sources.map(s => [JSON.stringify(s.pathSegments), s.chain.at(-1)!]))
  function locate(path: (string | number)[], key = false): SourceRef {
    const origin = index.get(JSON.stringify(path))!
    return key && origin.keyRef ? origin.keyRef : origin.ref
  }

  const graph: Topology = { services: [], networks: [], volumes: [], dependencies: [], memberships: [], mounts: [] }
  const services = new Map<string, Topology['services'][number]>()
  const networks = new Set<string>()
  const volumes = new Set<string>()
  const joined = new Map<string, Map<string, SourceRef>>()
  const unknownNetworks = new Set<string>()

  function unsupported(service: string, ref: SourceRef) {
    issues.push({ code: 'UNSUPPORTED_RELATION', severity: 'unverified', service, ref, related: [] })
  }

  for (const kind of ['networks', 'volumes'] as const) {
    const declarations = value[kind]
    if (declarations == null) continue
    if (!mapping(declarations)) {
      unsupported('', locate([kind]))
      continue
    }
    for (const name of Object.keys(declarations)) {
      const ref = locate([kind, name], true)
      if (kind === 'networks') {
        networks.add(name)
        graph.networks.push({ name, ref, implicit: false })
      } else {
        volumes.add(name)
        graph.volumes.push({ name, ref })
      }
    }
  }

  // evaluateEnvironment has checked the service map. Resolve all nodes before
  // processing edges so a forward reference isn't mistaken for a missing service.
  const definitions = (value.services ?? {}) as Record<string, Mapping>
  for (const [name, service] of Object.entries(definitions)) {
    const selection = selectProfiles(service.profiles, selected)
    if (!selection) unsupported(name, locate(['services', name, 'profiles']))
    const node = { name, ...(selection ?? { enabled: false, profiles: [] }), ref: locate(['services', name], true) }
    graph.services.push(node)
    services.set(name, node)
    joined.set(name, new Map())
  }

  for (const { name: service, enabled } of graph.services) {
    const spec = definitions[service]
    const at = (field: string, ...rest: (string | number)[]) => locate(['services', service, field, ...rest])
    function stateOf(exists: boolean): State {
      return !enabled ? 'source-inactive' : exists ? 'active' : 'missing'
    }
    function entries(field: 'depends_on' | 'networks', add: (name: string, options: Value, ref: SourceRef) => void) {
      const data = spec[field]
      if (strings(data)) {
        data.forEach((name, i) => add(name, null, at(field, i)))
      } else if (mapping(data)) {
        for (const [name, options] of Object.entries(data)) {
          add(name, options, locate(['services', service, field, name], true))
        }
      } else if (data != null && enabled) unsupported(service, at(field))
    }
    function depend(target: string, options: Value, ref: SourceRef, kind: Dependency['kind'] = 'depends_on') {
      const to = services.get(target)
      const state = enabled && to && !to.enabled ? 'target-inactive' : stateOf(!!to)
      const settings = mapping(options) ? options : {}
      const condition = settings.condition ?? 'service_started'
      if (enabled && ((options !== null && !mapping(options)) ||
          typeof condition !== 'string' || !['service_started', 'service_healthy', 'service_completed_successfully'].includes(condition) ||
          typeof (settings.required ?? true) !== 'boolean' || typeof (settings.restart ?? false) !== 'boolean')) {
        unsupported(service, ref)
      }
      const required = settings.required !== false
      graph.dependencies.push({ service, target, kind, required, restart: settings.restart === true,
        condition: typeof condition === 'string' ? condition : 'unknown', ref, state })
      if (required && (state === 'missing' || state === 'target-inactive')) {
        const related = to ? [locate(['services', target, 'profiles'])] : []
        issues.push({ code: to ? 'INACTIVE_DEPENDENCY' : 'MISSING_SERVICE',
          severity: 'error', service, target, ref, related })
      }
    }
    entries('depends_on', depend)
    for (const field of ['links', 'volumes_from'] as const) {
      const list = spec[field]
      if (strings(list)) {
        list.forEach((entry, i) => {
          if (field === 'volumes_from' && entry.startsWith('container:')) return
          depend(entry.split(':')[0], null, at(field, i), field)
        })
      } else if (list != null && enabled) unsupported(service, at(field))
    }

    function join(network: string, ref: SourceRef, implicit: boolean) {
      if (network === 'default' && !networks.has(network)) {
        networks.add(network)
        graph.networks.push({ name: network, implicit: true })
      }
      const state = stateOf(networks.has(network))
      graph.memberships.push({ service, network, state, implicit, ref })
      if (state === 'active') joined.get(service)!.set(network, ref)
      if (state === 'missing') {
        unknownNetworks.add(service)
        issues.push({ code: 'MISSING_NETWORK', severity: 'error', service, target: network, ref, related: [] })
      }
    }
    const mode = spec.network_mode
    if (mode != null) {
      if (typeof mode === 'string' && mode.startsWith('service:')) {
        depend(mode.slice(8), null, at('network_mode'), 'network_mode')
      }
      if (mode !== 'none') unknownNetworks.add(service)
      if (spec.networks != null && enabled) unsupported(service, at('network_mode'))
    } else if (spec.networks == null || (typeof spec.networks === 'object' && !Object.keys(spec.networks).length)) {
      join('default', locate(['services', service], true), true)
    } else {
      if (!mapping(spec.networks) && !strings(spec.networks)) unknownNetworks.add(service)
      entries('networks', (network, _, ref) => join(network, ref, false))
    }

    if (Array.isArray(spec.volumes)) {
      spec.volumes.forEach((mount, i) => {
        if (!mapping(mount) || mount.type !== 'volume' || mount.source == null) return
        const ref = at('volumes', i, 'source')
        if (typeof mount.source !== 'string' || typeof mount.target !== 'string') {
          if (enabled) unsupported(service, ref)
          return
        }
        const state = stateOf(volumes.has(mount.source))
        graph.mounts.push({ service, volume: mount.source, target: mount.target,
          readOnly: mount.read_only === true, ref, state })
        if (state === 'missing') {
          issues.push({ code: 'MISSING_VOLUME', severity: 'error', service, target: mount.source, ref, related: [] })
        }
      })
    } else if (spec.volumes != null && enabled) unsupported(service, at('volumes'))
  }

  const active = graph.dependencies.filter(edge => edge.state === 'active')
  for (const { service, target, kind, ref } of active) {
    if (kind !== 'depends_on' && kind !== 'links') continue
    if (service === target || unknownNetworks.has(service) || unknownNetworks.has(target)) continue
    const left = joined.get(service)!
    const right = joined.get(target)!
    if (![...left.keys()].some(name => right.has(name))) {
      issues.push({ code: 'NO_SHARED_NETWORK', severity: 'warning', service, target, ref,
        related: [...left.values(), ...right.values()] })
    }
  }
  issues.push(...dependencyCycles(active))
  const status = issues.some(i => i.severity === 'error') ? 'error' :
    issues.some(i => i.severity === 'unverified') ? 'unverified' : 'analyzed'
  return { ...base, graph, status }
}
