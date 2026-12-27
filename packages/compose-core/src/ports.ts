import type { Evaluation, EvaluationIssue, Origin, Value } from './model.ts'
import type { SourceRef } from './source.ts'
import { selectProfiles } from './topology.ts'

type PortLocation = SourceRef & { service: string }
type Endpoint = { hostIp: string; published: number; protocol: 'tcp' | 'udp' }

export interface PortConflict {
  code: 'PORT_CONFLICT'
  severity: 'error'
  facts: Endpoint & { services: string[] }
  ref: PortLocation
  related: PortLocation[]
  sessionOnly: boolean
}

export interface UnverifiedPort {
  code: 'PORT_UNVERIFIED'
  severity: 'unverified'
  reason: 'address' | 'published' | 'target' | 'protocol' | 'variable' | 'profiles' | 'structure'
  ref: PortLocation
}

export interface PortAnalysis {
  environmentId: string
  localRevision: number
  variableGeneration: number
  profiles: string[]
  status: 'clear' | 'conflict' | 'unverified'
  issues: (PortConflict | UnverifiedPort | EvaluationIssue)[]
}

function explicitAddress(host: Value | undefined): string | undefined {
  if (typeof host !== 'string') return
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    const parts = host.split('.')
    if (parts.every(n => Number(n) <= 255 && String(Number(n)) === n) && host !== '0.0.0.0') return host
    return
  }
  // URL parses IPv6 locally, without DNS or socket access.
  const ip = host.replace(/^\[([^\]]+)\]$/, '$1')
  if (!ip.includes(':') || !/^[a-fA-F0-9:.]+$/.test(ip)) return
  try {
    const normalized = new URL('http://[' + ip + ']/').hostname
    if (normalized !== '[::]') return normalized.slice(1, -1)
  } catch {
    return
  }
}

function portNumber(value: Value): number | undefined {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : undefined
}

interface Group {
  endpoint: Endpoint
  services: Set<string>
  locations: PortLocation[]
  sessionOnly: boolean
}

/** Check the selected configuration, not availability on the running host. */
export function analyzePorts(evaluation: Evaluation, profiles: readonly string[] = []): PortAnalysis {
  const { environmentId, localRevision, variableGeneration, value } = evaluation
  const selected = new Set(profiles)
  const base = { environmentId, localRevision, variableGeneration, profiles: [...selected] }
  if (evaluation.status !== 'evaluated' || !value) {
    return { ...base, status: 'unverified', issues: [...evaluation.issues] }
  }

  const groups = new Map<string, Group>()
  const issues: (PortConflict | UnverifiedPort)[] = []
  const sources = new Map<string, Origin[]>()
  for (const { pathSegments: path, chain } of evaluation.sources) {
    if (path[0] === 'services' && (path[2] === 'ports' || path[2] === 'profiles' || path[2] === 'network_mode')) {
      sources.set(JSON.stringify(path), chain)
    }
  }

  const definitions = (value.services ?? {}) as Record<string, Record<string, Value>>
  for (const [service, spec] of Object.entries(definitions)) {
    if (spec.ports == null) continue
    const source = (...path: (string | number)[]) => sources.get(JSON.stringify(['services', service, ...path]))
    function uncertain(reason: UnverifiedPort['reason'], ref: SourceRef) {
      issues.push({ code: 'PORT_UNVERIFIED', severity: 'unverified', reason, ref: { ...ref, service } })
    }
    const selection = selectProfiles(spec.profiles, selected)
    if (!selection) {
      uncertain('profiles', source('profiles')!.at(-1)!.ref)
      continue
    }
    // A missing substitution can appear to match a selected profile, or hide one.
    let sessionDependent = false
    if (!selected.has('*')) {
      let missing: SourceRef | undefined
      let matched = false
      for (const [i, profile] of selection.profiles.entries()) {
        const bindings = source('profiles', i)!.flatMap(o => o.bindings)
        const unresolved = bindings.find(b => b.unresolved)
        if (unresolved) missing ??= unresolved.ref
        else if (selected.has(profile)) {
          matched = true
          sessionDependent = bindings.length > 0
          if (!sessionDependent) break
        }
      }
      if (missing && !matched) {
        uncertain('variable', missing)
        continue
      }
    }
    if (!selection.enabled) continue
    const mode = source('network_mode')?.at(-1)?.bindings ?? []
    const missingMode = mode.find(b => b.unresolved)
    if (missingMode) {
      uncertain('variable', missingMode.ref)
      continue
    }
    if (!Array.isArray(spec.ports) || spec.network_mode === 'host') {
      uncertain('structure', source('ports')!.at(-1)!.ref)
      continue
    }

    for (const [i, entry] of spec.ports.entries()) {
      const item = source('ports', i)!
      const ref = item.at(-1)!.ref
      const field = (key: string) => source('ports', i, key)?.at(-1)?.ref ?? ref
      const bindings = [item, ...['host_ip', 'published', 'protocol', 'target'].map(k => source('ports', i, k))]
        .flatMap(chain => chain?.flatMap(o => o.bindings) ?? [])
      const unresolved = bindings.find(b => b.unresolved)
      if (unresolved) {
        uncertain('variable', unresolved.ref)
        continue
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        uncertain('structure', ref)
        continue
      }
      // A container-only port does not claim a particular host port.
      if (entry.published === undefined) continue
      const published = portNumber(entry.published)
      const hostIp = explicitAddress(entry.host_ip)
      const protocol = entry.protocol
      if (!published) uncertain('published', field('published'))
      else if (!portNumber(entry.target)) uncertain('target', field('target'))
      else if (!hostIp) uncertain('address', field('host_ip'))
      else if (protocol !== 'tcp' && protocol !== 'udp') uncertain('protocol', field('protocol'))
      else {
        const key = JSON.stringify([hostIp, published, protocol])
        let group = groups.get(key)
        if (!group) {
          group = { endpoint: { hostIp, published, protocol }, services: new Set(), locations: [], sessionOnly: false }
          groups.set(key, group)
        }
        group.services.add(service)
        group.locations.push({ ...field('published'), service })
        if (sessionDependent || mode.length || bindings.length) group.sessionOnly = true
      }
    }
  }

  for (const { endpoint, services, locations, sessionOnly } of groups.values()) {
    if (services.size < 2) continue
    const [ref, ...related] = locations
    issues.push({ code: 'PORT_CONFLICT', severity: 'error', ref, related, sessionOnly,
      facts: { ...endpoint, services: [...services].sort() } })
  }
  const status = issues.some(i => i.code === 'PORT_CONFLICT') ? 'conflict' : issues.length ? 'unverified' : 'clear'
  return { ...base, status, issues }
}
