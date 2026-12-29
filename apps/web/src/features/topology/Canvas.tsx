import { useEffect, useRef, useState } from 'react'
import { Background, Handle, MarkerType, Position, ReactFlow, type Node, type NodeProps,
  type ReactFlowInstance, type XYPosition } from '@xyflow/react'
import { Box, Database, Lock, Maximize, Minus, Network, Plus } from 'lucide-react'
import type { Copy } from '../../app/strings'
import { arrange, place, type Arrangement } from './layout'
import { CanvasTools } from './CanvasTools'
import type { Layout, LayoutAction } from '../workspace/history'
import type { Diagram, Item, Link, Connection, View } from '../workspace/analysis'
import '@xyflow/react/dist/style.css'

export const serviceDrag = 'application/x-compose-studio-service'
type Props = {
  readOnly: boolean; view: View; connect: (change: Connection) => void; edge: (link: Link) => void
  refactor: (names: string[], copy: boolean) => void
  add: (position: XYPosition) => void
  diagram: Diagram; t: Copy; selected?: string; disabled: boolean
  anchors: Layout; remember: (layout: Layout) => void; positions: Layout; showInactive: boolean
  move: (action: LayoutAction, items: Item[], patch: Layout) => void
  locate: (item: Item) => void; visible: boolean
}
type Card = Node<{ item: Item; locate: Props['locate']; t: Copy; disabled: boolean; locked: boolean }, 'resource'>
const icons = { service: Box, network: Network, volume: Database }
function Resource({ data: { item, t, locate, disabled, locked }, selected }: NodeProps<Card>) {
  const Icon = icons[item.kind]
  return <>
    <Handle type="target" position={Position.Top} isConnectableStart={false}
      aria-label={t.linkTarget + ' ' + item.name}/>
    <button className={item.inactive ? 'resource inactive' : 'resource'} disabled={disabled} aria-pressed={selected}
      aria-label={t[item.kind] + ' ' + item.name} onClick={e => { if (!e.ctrlKey && !e.metaKey) locate(item) }}>
      <Icon size={20}/>
      <span><b title={item.name}>{item.name}</b>
        {item.kind === 'service' ?
          <small title={item.image}>{item.inactive ? t.inactive : item.image ?? t.service}</small> : <small>{t[item.kind]}</small>}
        {!!item.ports?.length && <small>{item.ports.join(', ')}</small>}
      </span>
      {locked && <Lock size={15} aria-label={t.lockedNode}/>}
    </button>
    {item.kind === 'service' && <Handle type="source" position={Position.Bottom} isConnectableEnd={false}
      aria-label={t.connect + ' ' + item.name}/>}
    {item.kind === 'service' &&
      <Handle id="out" type="source" position={Position.Right} isConnectable={false} className="route"/>}
    <Handle id="in" type="target" position={Position.Left} isConnectable={false} className="route"/>
  </>
}
const types = { resource: Resource }
const fit = { maxZoom: 1.12, padding: { x: 24, y: 68 } }

// Keep the initial ELK layout. New nodes occupy a free cell next to the
// existing diagram; explicit drag positions always take precedence.
function extend(items: Item[], previous: Layout, positions?: Layout) {
  const layout: Layout = {}
  // In an initially empty project the viewport stays at its origin.
  const top = 70
  const blocked = new Set<number>()
  for (const { id } of items) {
    const p = positions?.[id] ?? previous[id]
    if (!p) continue
    layout[id] = p
    // Only the nearest two rows and columns can overlap this card.
    const row = Math.floor((p.y - top) / 136)
    for (const y of [row, row + 1]) {
      for (let x = 0; x < 3; x++) {
        if (Math.abs(p.x - 18 - x * 246) < 230 && Math.abs(p.y - top - y * 136) < 112) blocked.add(3 * y + x)
      }
    }
  }
  // Place new resources in a column beside the services, not above them.
  let right = 12
  for (const { id, kind } of items) if (kind === 'service' && layout[id]) right = Math.max(right, layout[id].x)
  const resources = new Set<number>()
  for (const p of Object.values(layout)) {
    if (Math.abs(p.x - right - 340) >= 230) continue
    const row = Math.floor((p.y - top) / 162)
    for (const y of [row, row + 1]) if (Math.abs(p.y - top - y * 162) < 112) resources.add(y)
  }
  let slot = 0, row = 0
  for (const { id, kind } of items) {
    if (layout[id]) continue
    if (kind !== 'service') {
      while (resources.has(row)) row++
      layout[id] = { x: right + 340, y: top + row++ * 162 }
      continue
    }
    while (blocked.has(slot)) slot++
    layout[id] = { x: 18 + slot % 3 * 246, y: top + Math.floor(slot / 3) * 136 }
    slot++
  }
  return layout
}

export function Canvas({ readOnly, refactor, view, connect, edge, add, diagram, t, selected, locate, disabled, visible,
  positions, move, anchors, remember, showInactive }: Props) {
  const [flow, setFlow] = useState<ReactFlowInstance<Card>>()
  const copied = useRef<string[]>([])
  const [drag, setDrag] = useState<Layout>({})
  const [zoom, setZoom] = useState(100)
  const container = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const [box, setBox] = useState(false)
  const [selection, setSelection] = useState<string[]>()
  const [request, setRequest] = useState<{ mode: Arrangement; items: Item[]; partial: boolean }>()
  const fitFirst = useRef(!!diagram.items.length)
  const initial = fitFirst.current && diagram.items.length > 0 && !Object.keys(anchors).length
  const ready = diagram.items.every(n => anchors[n.id])

  useEffect(() => {
    if (ready) return
    setFailed(false)
    if (initial) return arrange(diagram, diagram.items, 'vertical', data => {
      if (data) remember(data)
      else setFailed(true)
    })
    // Never overwrite an automatic anchor: undo of the first drag needs it.
    const next = extend(diagram.items, anchors, positions)
    const added: Layout = {}
    for (const { id } of diagram.items) if (!anchors[id]) added[id] = next[id]
    remember({ ...anchors, ...added })
  }, [diagram, initial, ready, anchors, positions, remember])

  const points = ready || initial ? anchors : extend(diagram.items, anchors, positions)
  const items = diagram.items.filter(item => (showInactive || !item.inactive) &&
    !(view === 'networkView' && item.kind === 'volume') && !(view === 'mountView' && item.kind === 'network'))
  const chosen = items.filter(n => selection ? selection.includes(n.id) : n.id === selected)
  const locked = !!chosen.length && chosen.every(n => positions[n.id]?.locked)
  const current = (id: string) => positions[id] ?? points[id]

  useEffect(() => {
    setSelection(undefined)
    setBox(false)
    setRequest(undefined)
  }, [selected, view, diagram, showInactive])

  // A history jump may have changed the lock set while ELK was running.
  useEffect(() => { setRequest(undefined) }, [positions])

  useEffect(() => {
    if (!request || disabled || !ready) return
    const previous = Object.fromEntries(diagram.items.map(n => [n.id, current(n.id)]))
    return arrange(diagram, request.items, request.mode, data => {
      setRequest(undefined)
      setFailed(!data)
      if (!data) return
      const patch = place(data, previous)
      if (Object.keys(patch).some(id => patch[id].x !== previous[id].x || patch[id].y !== previous[id].y)) {
        move('arrange', request.items, patch)
        if (!request.partial) requestAnimationFrame(() => flow?.fitView(fit))
      }
    })
  }, [request, disabled, ready, diagram, positions])

  const focused = items.find(n => n.id === selected)
  useEffect(() => {
    if (!flow || !ready || !visible || !container.current || !focused) return
    const { clientWidth, clientHeight } = container.current
    const { x, y, zoom } = flow.getViewport()
    const p = current(focused.id)
    if (p.x * zoom + x < 0 || p.y * zoom + y < 0 ||
        (p.x + 214) * zoom + x > clientWidth || (p.y + 96) * zoom + y > clientHeight) {
      void flow.setCenter(p.x + 107, p.y + 48, { zoom })
    }
  }, [flow, ready, visible, focused?.id])

  if (initial) return <p className="canvas-message">{failed ? t.layoutFailed : t.drawing}</p>
  const busy = disabled || !!request || readOnly
  const selectedIds = new Set(chosen.map(n => n.id))
  // Fixed card dimensions also belong to the controlled measurement. Omitting
  // them on a diagnostic refresh clears React Flow's handle bounds mid-gesture.
  const nodes: Card[] = items.map(item => {
    const measured = { width: 214, height: item.kind === 'service' ? 96 : 68 }
    return {
      id: item.id, position: drag[item.id] ?? current(item.id),
      type: 'resource', selected: selectedIds.has(item.id), draggable: !busy && !positions[item.id]?.locked,
      ...measured, measured,
      data: { item, t, disabled: disabled || !!request, locate, locked: !!positions[item.id]?.locked }
    }
  })

  function moving(nodes: Card[]) {
    return Object.fromEntries(nodes.filter(n => !positions[n.id]?.locked).map(n => [n.id, n.position]))
  }

  function drop(nodes: Card[]) {
    setDrag({})
    if (busy) return
    const patch = moving(nodes)
    const changed = items.filter(({ id }) => patch[id] &&
      (patch[id].x !== current(id).x || patch[id].y !== current(id).y))
    if (changed.length) move('moveNode', changed, patch)
  }

  const coordinates = new Map(nodes.map(n => [n.id, n.position]))
  const edges = diagram.links.map((link, i) => {
    const risk = link.kind === 'dependency' && diagram.warnings.some(w =>
      w.code === 'NO_SHARED_NETWORK' && w.service === link.from.slice(8) && w.target === link.to.slice(8))
    const color = risk ? 'var(--warn)' : link.kind === 'network' ? 'var(--accent)' : 'var(--secondary)'
    const lateral = coordinates.has(link.to) && coordinates.get(link.to)!.x - coordinates.get(link.from)!.x > 240
    return {
      id: 'e' + i, selectable: false, source: link.from, target: link.to, ariaLabel: link.from + ' → ' + link.to,
      sourceHandle: lateral ? 'out' : undefined, targetHandle: lateral ? 'in' : undefined,
      hidden: view === 'mountView' ? link.kind !== 'mount' : view === 'networkView' && link.kind !== 'network' && !risk,
      label: risk ? t.noShared : link.kind === 'mount' && view === 'mountView' ||
        link.kind === 'dependency' && link.label !== 'service_started' ? link.label : undefined,
      labelStyle: { fill: color, fontSize: 12 }, labelBgStyle: { fill: 'var(--bg)' },
      style: { stroke: color, strokeWidth: 1.6, strokeDasharray: link.kind === 'mount' ? '5 4' : undefined },
      markerEnd: link.kind === 'dependency' ? { type: MarkerType.ArrowClosed, color } : undefined
    }
  }).filter(e => coordinates.has(e.source) && coordinates.has(e.target))
  const names = chosen.filter(n => n.kind === 'service').map(n => n.name)
  return <div className="diagram" ref={container} onKeyDown={e => {
    if (busy || !(e.ctrlKey || e.metaKey) || (e.target as Element).closest('input')) return
    if (e.key.toLowerCase() === 'c' && names.length) { e.preventDefault(); copied.current = names }
    if (e.key.toLowerCase() === 'v' && copied.current.length) {
      e.preventDefault()
      refactor(copied.current, true)
    }
  }} onDragOver={e => {
    if (busy || !e.dataTransfer.types.includes(serviceDrag)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }} onDrop={e => {
    if (busy || !flow || !e.dataTransfer.types.includes(serviceDrag)) return
    e.preventDefault()
    const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    add({ x: p.x - 107, y: p.y - 48 })
  }}>
    {!nodes.length && <p className="empty-diagram">{t.emptyGraph}</p>}
    <ReactFlow<Card> nodes={nodes} edges={edges} nodeTypes={types} nodesDraggable={!busy} nodesConnectable={!busy}
      selectionOnDrag={box} panOnDrag={!box} onSelectionEnd={() => setBox(false)}
      onNodesChange={changes => {
        const updates = changes.toArray().filter(c => c.type === 'select')
        if (busy || !updates.length) return
        setSelection(old => {
          const ids = new Set(old ?? selectedIds)
          for (const c of updates) c.selected ? ids.add(c.id) : ids.delete(c.id)
          return [...ids]
        })
      }}
      onConnect={({ source, target }) => {
        if (busy) return
        const from = diagram.items.find(n => n.id === source)
        const to = diagram.items.find(n => n.id === target)
        if (!from || !to || from.kind !== 'service') return
        const kind = to.kind === 'service' ? 'dependency' : to.kind === 'volume' ? 'mount' : 'network'
        connect({ kind, service: from.name, name: to.name, action: 'add', quick: kind !== 'mount' })
      }}
      onEdgeClick={(_, e) => { if (!disabled) edge(diagram.links[Number(e.id.slice(1))]) }}
      onNodeDrag={(_, node, all) => setDrag(moving(all.length ? all : [node]))}
      onNodeDragStop={(_, node, all) => drop(all.length ? all : [node])}
      onSelectionDrag={(_, all) => setDrag(moving(all))}
      onSelectionDragStop={(_, all) => drop(all)}
      nodesFocusable={false} edgesFocusable={false} elementsSelectable={!busy} deleteKeyCode={null}
      fitView={fitFirst.current} fitViewOptions={fit} minZoom={0.1} onInit={setFlow} onMove={(_, v) => setZoom(Math.round(v.zoom * 100))}>
      <Background gap={18} size={1.15} color="var(--line)"/>
    </ReactFlow>
    {!busy && !!items.length && <CanvasTools t={t} items={items} box={box} selectBox={() => setBox(!box)}
      refactor={names.length ? () => refactor(names, false) : undefined} count={chosen.length} locked={locked}
      find={item => {
        setSelection([item.id])
        const { x, y } = current(item.id)
        void flow?.setCenter(x + 107, y + 48, { zoom: 1 })
      }}
      toggleLock={() => {
        const patch = Object.fromEntries(chosen.map(n => [n.id, { ...current(n.id), locked: !locked }]))
        move(locked ? 'unlockNodes' : 'lockNodes', chosen, patch)
      }}
      arrange={(mode, partial) => {
        const targets = (partial ? chosen : items).filter(n => !positions[n.id]?.locked)
        if (targets.length) setRequest({ mode, items: targets, partial })
      }}/>}
    {(failed || request) && <div className="stale">{failed ? t.layoutFailed : t.drawing}</div>}
    <div className="zoom-tools">
      <button title={t.zoomOut} aria-label={t.zoomOut} onClick={() => flow?.zoomOut()}><Minus size={16}/></button>
      <span>{zoom}%</span>
      <button title={t.zoomIn} aria-label={t.zoomIn} onClick={() => flow?.zoomIn()}><Plus size={16}/></button>
      <button title={t.fit} aria-label={t.fit} onClick={() => flow?.fitView(fit)}><Maximize size={16}/></button>
    </div>
  </div>
}
