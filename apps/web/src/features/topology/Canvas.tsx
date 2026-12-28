import { useEffect, useMemo, useRef, useState } from 'react'
import { Background, Handle, MarkerType, Position, ReactFlow, type Node, type NodeProps,
  type ReactFlowInstance, type XYPosition } from '@xyflow/react'
import { Box, Database, Maximize, Minus, Network, Plus } from 'lucide-react'
import type { Copy } from '../../app/strings'
import type { Layout } from '../workspace/history'
import type { Diagram, Item } from '../workspace/analysis'
import '@xyflow/react/dist/style.css'

export const serviceDrag = 'application/x-compose-studio-service'
type Props = {
  add: (position: XYPosition) => void
  diagram: Diagram; t: Copy; selected?: string; disabled: boolean
  positions?: Layout; move: (item: Item, position: XYPosition) => void
  locate: (item: Item) => void; visible: boolean
}
type Card = Node<{ item: Item; locate: Props['locate']; t: Copy; disabled: boolean }, 'resource'>
const icons = { service: Box, network: Network, volume: Database }
function Resource({ data: { item, t, locate, disabled }, selected }: NodeProps<Card>) {
  const Icon = icons[item.kind]
  return <>
    <Handle type="target" position={Position.Top}/>
    <button className={item.inactive ? 'resource inactive' : 'resource'} disabled={disabled} aria-pressed={selected}
      aria-label={t[item.kind] + ' ' + item.name} onClick={() => locate(item)}>
      <Icon size={20}/>
      <span><b title={item.name}>{item.name}</b>
        {item.kind === 'service' ?
          <small title={item.image}>{item.inactive ? t.inactive : item.image ?? t.service}</small> : <small>{t[item.kind]}</small>}
        {!!item.ports?.length && <small>{item.ports.join(', ')}</small>}
      </span>
    </button>
    <Handle type="source" position={Position.Bottom}/>
  </>
}
const types = { resource: Resource }
const fit = { maxZoom: 1.12, padding: 0.18 }

// Keep the initial ELK layout. New nodes occupy a free cell next to the
// existing diagram; explicit drag positions always take precedence.
function extend(items: Item[], previous: Layout, positions?: Layout) {
  const layout: Layout = {}
  const blocked = new Set<number>()
  for (const { id } of items) {
    const p = positions?.[id] ?? previous[id]
    if (!p) continue
    layout[id] = p
    // Only the nearest two rows and columns can overlap this card.
    const row = Math.floor((p.y - 18) / 136)
    for (const y of [row, row + 1]) {
      for (let x = 0; x < 3; x++) {
        if (Math.abs(p.x - 18 - x * 246) < 230 && Math.abs(p.y - 18 - y * 136) < 112) blocked.add(3 * y + x)
      }
    }
  }
  let slot = 0
  for (const { id } of items) {
    if (layout[id]) continue
    while (blocked.has(slot)) slot++
    layout[id] = { x: 18 + slot % 3 * 246, y: 18 + Math.floor(slot / 3) * 136 }
    slot++
  }
  return layout
}

export function Canvas({ add, diagram, t, selected, locate, disabled, visible, positions, move }: Props) {
  const [flow, setFlow] = useState<ReactFlowInstance<Card>>()
  const [drag, setDrag] = useState<{ id: string; position: XYPosition }>()
  const [zoom, setZoom] = useState(100)
  const container = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<Layout | null | undefined>(() => diagram.items.length ? undefined : {})
  const fitFirst = useRef(!!diagram.items.length)
  const shape = useMemo(() => JSON.stringify({
    id: 'root', children: diagram.items.map(item => ({
      id: item.id, width: 214, height: item.kind === 'service' ? 96 : 68
    })),
    edges: diagram.links.map((link, i) => ({ id: 'e' + i, sources: [link.from], targets: [link.to] }))
  }), [diagram])

  useEffect(() => {
    if (layout !== undefined) return
    const job = new Worker(new URL('../../workers/layout.worker.ts', import.meta.url), { type: 'module' })
    job.onmessage = ({ data }) => setLayout(data && Object.fromEntries(diagram.items.map((item, i) => [item.id, data[i]])))
    job.onerror = () => setLayout(null)
    job.postMessage(JSON.parse(shape))
    return () => job.terminate()
  }, [shape, layout])

  useEffect(() => {
    if (!layout || diagram.items.every(n => layout[n.id])) return
    const next = extend(diagram.items, layout, positions)
    // Store only new automatic anchors. Manual positions belong to history.
    const added: Layout = {}
    for (const { id } of diagram.items) if (!layout[id]) added[id] = next[id]
    setLayout({ ...layout, ...added })
  }, [diagram, layout, positions])
  const points = layout && diagram.items.every(n => layout[n.id]) ? layout : undefined
  const index = diagram.items.findIndex(n => n.id === selected)
  useEffect(() => {
    if (!flow || !points || !visible || !container.current || index < 0) return
    const { clientWidth, clientHeight } = container.current
    const { x, y, zoom } = flow.getViewport()
    const p = positions?.[diagram.items[index].id] ?? points[diagram.items[index].id]
    if (p.x * zoom + x < 0 || p.y * zoom + y < 0 ||
        (p.x + 214) * zoom + x > clientWidth || (p.y + 96) * zoom + y > clientHeight) {
      void flow.setCenter(p.x + 107, p.y + 48, { zoom })
    }
  }, [flow, points, visible, index, positions])

  if (!layout) return <p className="canvas-message">{layout === null ? t.layoutFailed : t.drawing}</p>
  const anchors = points ?? extend(diagram.items, layout, positions)

  const nodes: Card[] = diagram.items.map(item => ({
    id: item.id, position: drag?.id === item.id ? drag.position : positions?.[item.id] ?? anchors[item.id],
    type: 'resource', selected: selected === item.id,
    width: 214, height: item.kind === 'service' ? 96 : 68, data: { item, t, disabled, locate }
  }))
  const edges = diagram.links.map((link, i) => ({
    id: 'e' + i, source: link.from, target: link.to,
    style: { stroke: 'var(--secondary)', strokeWidth: 1.5, strokeDasharray: link.kind === 'dependency' ? undefined : '5 4' },
    markerEnd: link.kind === 'dependency' ? { type: MarkerType.ArrowClosed, color: 'var(--secondary)' } : undefined
  }))
  return <div className="diagram" ref={container} onDragOver={e => {
    if (disabled || !e.dataTransfer.types.includes(serviceDrag)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }} onDrop={e => {
    if (disabled || !flow || !e.dataTransfer.types.includes(serviceDrag)) return
    e.preventDefault()
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    add({ x: p.x - 107, y: p.y - 48 })
  }}>
    {!nodes.length && <p className="empty-diagram">{t.emptyGraph}</p>}
    <ReactFlow<Card> nodes={nodes} edges={edges} nodeTypes={types} nodesDraggable={!disabled} nodesConnectable={false}
      onNodeDrag={(_, node) => setDrag({ id: node.id, position: node.position })}
      onNodeDragStop={(_, { id, position, data }) => {
        setDrag(undefined)
        const from = positions?.[id] ?? anchors[id]
        if (!disabled && from && (from.x !== position.x || from.y !== position.y)) move(data.item, position)
      }}
      nodesFocusable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null}
      fitView={fitFirst.current} fitViewOptions={fit} minZoom={0.1} onInit={setFlow} onMove={(_, v) => setZoom(Math.round(v.zoom * 100))}>
      <Background gap={18} size={1.15} color="var(--line)"/>
    </ReactFlow>
    <div className="zoom-tools">
      <button title={t.zoomOut} aria-label={t.zoomOut} onClick={() => flow?.zoomOut()}><Minus size={16}/></button>
      <span>{zoom}%</span>
      <button title={t.zoomIn} aria-label={t.zoomIn} onClick={() => flow?.zoomIn()}><Plus size={16}/></button>
      <button title={t.fit} aria-label={t.fit} onClick={() => flow?.fitView(fit)}><Maximize size={16}/></button>
    </div>
  </div>
}
