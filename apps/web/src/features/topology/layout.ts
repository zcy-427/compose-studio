import type { Diagram, Item } from '../workspace/analysis'
import type { Layout } from '../workspace/history'

export type Arrangement = 'vertical' | 'horizontal' | 'byNetwork'

// One card per service. For a multi-network service use the first declared
// membership as its row; the remaining connections stay visible.
function networkRows(items: Item[], diagram: Diagram) {
  const primary = new Map<string, string>()
  for (const m of diagram.graph.memberships) {
    if (!primary.has(m.service)) primary.set(m.service, m.network)
  }
  const rows = new Map<string, Item[]>()
  const points: Layout = {}
  let volume = 0
  for (const item of items) {
    if (item.kind === 'volume') {
      points[item.id] = { x: 680, y: volume++ * 152 }
      continue
    }
    const key = item.kind === 'network' ? item.name : primary.get(item.name) ?? ''
    const group = rows.get(key) ?? []
    group.push(item)
    rows.set(key, group)
  }
  let y = 0
  for (const group of rows.values()) {
    const services = group.filter(n => n.kind === 'service')
    services.forEach((n, i) => { points[n.id] = { x: 0, y: y + i * 148 } })
    const network = group.find(n => n.kind === 'network')
    if (network) points[network.id] = { x: 340, y: y + 14 + Math.max(0, services.length - 1) * 74 }
    y += Math.max(1, services.length) * 148 + 60
  }
  return points
}

export function arrange(diagram: Diagram, items: Item[], mode: Arrangement, done: (layout: Layout | null) => void) {
  if (mode === 'byNetwork') {
    done(networkRows(items, diagram))
    return
  }
  const ids = new Set(items.map(n => n.id))
  const job = new Worker(new URL('../../workers/layout.worker.ts', import.meta.url), { type: 'module' })
  job.onmessage = ({ data }) => done(data)
  job.onerror = () => done(null)
  job.postMessage({
    id: 'root', direction: mode === 'horizontal' ? 'RIGHT' : 'DOWN',
    children: items.map(item => ({ id: item.id, width: 214, height: item.kind === 'service' ? 96 : 68 })),
    edges: diagram.links.filter(l => ids.has(l.from) && ids.has(l.to))
      .map((link, i) => ({ id: 'e' + i, sources: [link.from], targets: [link.to] }))
  })
  return () => job.terminate()
}

// Anchor the moving set at its previous corner and avoid stationary cards.
// Preserve ELK spacing inside the set, including after a local rearrangement.
export function place(layout: Layout, previous: Layout) {
  const ids = Object.keys(layout)
  const offset = (axis: 'x' | 'y') =>
    Math.min(...ids.map(id => previous[id][axis])) - Math.min(...ids.map(id => layout[id][axis]))
  const dx = offset('x')
  let dy = offset('y')
  const obstacles = Object.entries(previous).filter(([id]) => !layout[id]).map(([, p]) => p)
  // Each obstacle forbids a range of vertical translations for nearby columns.
  const avoid: number[] = []
  for (const p of Object.values(layout)) {
    for (const fixed of obstacles) if (Math.abs(fixed.x - p.x - dx) < 238) avoid.push(fixed.y - p.y)
  }
  for (const y of avoid.sort((a, b) => a - b)) if (Math.abs(y - dy) < 120) dy = y + 120
  return Object.fromEntries(ids.map(id => [id, { x: layout[id].x + dx, y: layout[id].y + dy }]))
}
