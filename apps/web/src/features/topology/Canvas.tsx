import { useEffect, useMemo, useRef, useState } from 'react'
import { Background, Handle, MarkerType, Position, ReactFlow, type Node, type NodeProps,
  type ReactFlowInstance, type XYPosition } from '@xyflow/react'
import { Box, Database, Maximize, Minus, Network, Plus } from 'lucide-react'
import type { Copy } from '../../app/strings'
import type { Layout } from '../workspace/history'
import type { Diagram, Item } from '../workspace/analysis'
import '@xyflow/react/dist/style.css'

type Props = {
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
    <button className="resource" disabled={disabled} aria-pressed={selected}
      aria-label={t[item.kind] + ' ' + item.name} onClick={() => locate(item)}>
      <Icon size={20}/>
      <span><b title={item.name}>{item.name}</b>
        {item.kind === 'service' ?
          <small title={item.image}>{item.image ?? t.service}</small> : <small>{t[item.kind]}</small>}
        {!!item.ports?.length && <small>{item.ports.join(', ')}</small>}
      </span>
    </button>
    <Handle type="source" position={Position.Bottom}/>
  </>
}
const types = { resource: Resource }
const fit = { maxZoom: 1.12, padding: 0.18 }

export function Canvas({ diagram, t, selected, locate, disabled, visible, positions, move }: Props) {
  const [flow, setFlow] = useState<ReactFlowInstance<Card>>()
  const [drag, setDrag] = useState<{ id: string; position: XYPosition }>()
  const [zoom, setZoom] = useState(100)
  const container = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<{ shape: string; points: XYPosition[] | null }>()
  const shape = useMemo(() => JSON.stringify({
    id: 'root', children: diagram.items.map(item => ({
      id: item.id, width: 214, height: item.kind === 'service' ? 96 : 68
    })),
    edges: diagram.links.map((link, i) => ({ id: 'e' + i, sources: [link.from], targets: [link.to] }))
  }), [diagram])

  useEffect(() => {
    const job = new Worker(new URL('../../workers/layout.worker.ts', import.meta.url), { type: 'module' })
    job.onmessage = ({ data }) => setLayout({ shape, points: data })
    job.onerror = () => setLayout({ shape, points: null })
    job.postMessage(JSON.parse(shape))
    return () => job.terminate()
  }, [shape])

  const points = layout?.shape === shape ? layout.points : undefined
  const index = diagram.items.findIndex(n => n.id === selected)
  useEffect(() => {
    if (!flow || !points || !visible || !container.current || index < 0) return
    const { clientWidth, clientHeight } = container.current
    const { x, y, zoom } = flow.getViewport()
    const p = positions?.[diagram.items[index].id] ?? points[index]
    if (p.x * zoom + x < 0 || p.y * zoom + y < 0 ||
        (p.x + 214) * zoom + x > clientWidth || (p.y + 96) * zoom + y > clientHeight) {
      void flow.setCenter(p.x + 107, p.y + 48, { zoom })
    }
  }, [flow, points, visible, index, positions])

  if (!diagram.items.length) return <p className="canvas-message">{t.emptyGraph}</p>
  if (!points) return <p className="canvas-message">{points === null ? t.layoutFailed : t.drawing}</p>

  const nodes: Card[] = diagram.items.map((item, i) => ({
    id: item.id, position: drag?.id === item.id ? drag.position : positions?.[item.id] ?? points[i],
    type: 'resource', selected: selected === item.id,
    width: 214, height: item.kind === 'service' ? 96 : 68, data: { item, t, disabled, locate }
  }))
  const edges = diagram.links.map((link, i) => ({
    id: 'e' + i, source: link.from, target: link.to,
    style: { stroke: 'var(--secondary)', strokeWidth: 1.5, strokeDasharray: link.kind === 'dependency' ? undefined : '5 4' },
    markerEnd: link.kind === 'dependency' ? { type: MarkerType.ArrowClosed, color: 'var(--secondary)' } : undefined
  }))
  return <div className="diagram" ref={container}>
    <ReactFlow<Card> nodes={nodes} edges={edges} nodeTypes={types} nodesDraggable={!disabled} nodesConnectable={false}
      onNodeDrag={(_, node) => setDrag({ id: node.id, position: node.position })}
      onNodeDragStop={(_, { id, position, data }) => {
        setDrag(undefined)
        const from = positions?.[id] ?? points[diagram.items.findIndex(i => i.id === id)]
        if (!disabled && from && (from.x !== position.x || from.y !== position.y)) move(data.item, position)
      }}
      nodesFocusable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null}
      fitView fitViewOptions={fit} minZoom={0.1} onInit={setFlow} onMove={(_, v) => setZoom(Math.round(v.zoom * 100))}>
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
