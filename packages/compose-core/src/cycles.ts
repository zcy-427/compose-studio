import type { Dependency, TopologyIssue } from './topology.ts'

// Iterative DFS: a dependency on an ancestor closes the current path.
// A shared prerequisite already visited on another branch does not.
export function dependencyCycles(edges: Dependency[]): TopologyIssue[] {
  const outgoing = new Map<string, Dependency[]>()
  for (const edge of edges) {
    const list = outgoing.get(edge.service)
    if (list) list.push(edge)
    else outgoing.set(edge.service, [edge])
  }
  const issues: TopologyIssue[] = []
  const done = new Set<string>()
  const visiting = new Map<string, number>()
  const stack: { name: string; next: number; incoming?: Dependency }[] = []

  for (const start of outgoing.keys()) {
    if (done.has(start)) continue
    visiting.set(start, 0)
    stack.push({ name: start, next: 0 })
    while (stack.length) {
      const frame = stack.at(-1)!
      const edge = outgoing.get(frame.name)?.[frame.next++]
      if (!edge) {
        done.add(frame.name)
        visiting.delete(frame.name)
        stack.pop()
        continue
      }
      if (done.has(edge.target)) continue
      const from = visiting.get(edge.target)
      if (from === undefined) {
        visiting.set(edge.target, stack.length)
        stack.push({ name: edge.target, next: 0, incoming: edge })
      } else {
        const path = stack.slice(from)
        issues.push({
          code: 'DEPENDENCY_CYCLE', severity: 'error', service: edge.service, target: edge.target,
          cycle: [...path.map(s => s.name), edge.target],
          ref: edge.ref, related: path.slice(1).map(s => s.incoming!.ref)
        })
      }
    }
  }
  return issues
}
