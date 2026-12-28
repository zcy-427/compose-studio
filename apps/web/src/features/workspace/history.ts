import type { XYPosition } from '@xyflow/react'
import type { Candidate, Item, Range } from './analysis'
import type { Project } from './project'

export type Layout = Record<string, XYPosition>
type Snapshot = { project: Project; layouts: Record<string, Layout> }
type Step = {
  kind: 'editRelation' | 'createService' | 'typeCode' | 'moveNode' | 'editProperty' | 'createLayer'
  name: string; env: string; affected: string[]
  before: Range; after: Range; state: Snapshot; time?: number
}
export type Timeline = { initial: Snapshot; steps: Step[]; index: number }

export function start(project: Project): Timeline {
  return { initial: { project, layouts: {} }, steps: [], index: 0 }
}

export function snapshot(history: Timeline, index = history.index) {
  return history.steps[index - 1]?.state ?? history.initial
}

function append(history: Timeline, step: Step, combine = false): Timeline {
  const steps = history.steps.slice(0, history.index)
  const previous = steps.at(-1)
  if (combine && previous && previous.kind === step.kind && previous.env === step.env &&
      previous.after.fileId === step.after.fileId && previous.time && step.time &&
      step.time - previous.time < 800 && history.index === history.steps.length &&
      (previous.after.end === step.before.start || previous.after.end === step.before.end)) {
    steps.pop()
    step.before = previous.before
  }
  steps.push(step)
  return { ...history, steps, index: steps.length }
}

export function typeCode(history: Timeline, env: string, id: string, text: string,
                         before: Range, after: Range, time: number): Timeline {
  const state = snapshot(history)
  const project = state.project
  const file = project.files.find(f => f.id === id)!
  if (file.text === text) return history
  const files = project.files.map(f => f.id === id ? { ...f, text } : f)
  const affected = project.environments.filter(e => e.fileIds.includes(id)).map(e => e.id)
  return append(history, { kind: 'typeCode', name: file.path, env, affected, before, after, time,
    state: { ...state, project: { ...project, files } } }, true)
}

type NodeChange = { name: string; position?: XYPosition; previous?: string }

export function applyProperty(history: Timeline, env: string, before: Range, edit: Candidate, node?: NodeChange, relation = false) {
  const state = snapshot(history)
  const { project } = state
  const { file, affected, range: after } = edit
  const create = !project.files.some(f => f.id === file.id)
  const files = create ? [...project.files, file] : project.files.map(f => f.id === file.id ? file : f)
  const environments = create ? project.environments.map(e => e.id === env ?
    { ...e, fileIds: [...e.fileIds, file.id] } : e) : project.environments
  let layouts = state.layouts
  if (node) {
    const layout = { ...layouts[env] }
    const old = 'service:' + node.previous
    const point = node.previous ? layout[old] : node.position
    if (point) {
      if (node.previous) delete layout[old]
      layout['service:' + node.name] = point
      layouts = { ...layouts, [env]: layout }
    }
  }
  const add = node && !node.previous
  return append(history, { kind: relation ? 'editRelation' : add ? 'createService' : create ? 'createLayer' : 'editProperty',
    name: add ? node.name + ' · ' + file.path : file.path, env, before, after, affected,
    state: { layouts, project: { ...project, files, environments } } })
}

export function moveNode(history: Timeline, env: string, item: Item, position: XYPosition) {
  const state = snapshot(history)
  const point = item.origins.at(-1)!.key
  const layouts = { ...state.layouts, [env]: { ...state.layouts[env], [item.id]: position } }
  return append(history, { kind: 'moveNode', name: item.name, env, affected: [env],
    before: point, after: point, state: { ...state, layouts } })
}
