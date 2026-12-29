import type { XYPosition } from '@xyflow/react'
import type { Candidate, Item, Range } from './analysis'
import type { Project } from './project'

export type Layout = Record<string, XYPosition & { locked?: boolean }>
export type LayoutAction = 'moveNode' | 'arrange' | 'lockNodes' | 'unlockNodes'
type Snapshot = { project: Project; positions: Layout }
type Step = {
  kind: 'variables' | 'discardChanges' | 'refactor' | 'editRelation' | 'createService' | 'typeCode' | LayoutAction | 'editProperty' | 'createLayer'
  name: string; env: string; affected: string[]
  before: Range; after: Range; state: Snapshot; time?: number
}
export type Timeline = { initial: Snapshot; steps: Step[]; index: number }

export function start(project: Project): Timeline {
  return { initial: { project, positions: project.restored?.layout ?? {} }, steps: [], index: 0 }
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
  let positions = state.positions
  if (node) {
    const layout = { ...positions }
    const old = 'service:' + node.previous
    const point = node.previous ? layout[old] : node.position
    if (point) {
      if (node.previous) delete layout[old]
      layout['service:' + node.name] = point
      positions = layout
    }
  }
  const add = node && !node.previous
  return append(history, { kind: relation ? 'editRelation' : add ? 'createService' : create ? 'createLayer' : 'editProperty',
    name: add ? node.name + ' · ' + file.path : file.path, env, before, after, affected,
    state: { positions, project: { ...project, files, environments } } })
}

export function changeLayout(history: Timeline, env: string, kind: LayoutAction, items: Item[], patch: Layout) {
  const state = snapshot(history)
  const point = items[0].origins.at(-1)!.key
  const positions = { ...state.positions, ...patch }
  const name = items.map(n => n.name).join(', ')
  return append(history, { kind, name, env, affected: [env], before: point, after: point,
    state: { ...state, positions } })
}

export function replaceFiles(history: Timeline, env: string, files: Project['files'], name: string, renamed?: [string, string], kind: 'variables' | 'discardChanges' | 'refactor' = 'refactor') {
  const { project, positions } = snapshot(history)
  const changed = files.filter((f, i) => f.text !== project.files[i]?.text)
  if (!changed.length) return history
  const affected = project.environments.filter(e => changed.some(f => e.fileIds.includes(f.id))).map(e => e.id)
  const point = { fileId: changed[0].id, start: 0, end: 0 }
  const next = { ...positions }
  if (renamed && next['service:' + renamed[0]]) {
    next['service:' + renamed[1]] = next['service:' + renamed[0]]
    delete next['service:' + renamed[0]]
  }
  return append(history, { env, name, affected, kind, before: point, after: point,
    state: { project: { ...project, files }, positions: next } })
}
