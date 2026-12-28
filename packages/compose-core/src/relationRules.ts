import type { Topology } from './topology.ts'
import type { Mount, RelationEdit } from './relations.ts'

export function connectionError(graph: Topology, mounts: Mount[], edit: Omit<RelationEdit, 'file' | 'shared'>) {
  const { name, service, action, kind } = edit
  if (action === 'declare') {
    const list = kind === 'network' ? graph.networks : graph.volumes
    if (list.some(n => n.name === name)) return 'resourceExists'
    return
  }
  if (action === 'remove') return
  if (kind === 'mount') {
    if (mounts.some(m => m.service === service && m.path === edit.path &&
        !(action === 'update' && m.path === edit.previous && !m.duplicate))) return 'duplicateTarget'
    return
  }
  if (action !== 'add') return
  if (kind === 'network') {
    if (graph.memberships.some(m => m.service === service && m.network === name)) return 'duplicateLink'
    return
  }
  if (service === name) return 'selfLink'
  const outgoing = new Map<string, string[]>()
  for (const d of graph.dependencies) {
    if (d.service === service && d.target === name) return 'duplicateLink'
    const list = outgoing.get(d.service) ?? []
    list.push(d.target)
    outgoing.set(d.service, list)
  }
  // Check reachability, not whether the imported graph was already cyclic.
  const todo = [name], seen = new Set<string>()
  while (todo.length) {
    const next = todo.pop()!
    if (next === service) return 'cycleLink'
    if (seen.has(next)) continue
    seen.add(next)
    for (const target of outgoing.get(next) ?? []) todo.push(target)
  }
}
