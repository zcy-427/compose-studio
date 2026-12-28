import type { EvaluationIssue, SourceRef, FieldSource, SourceFile, ServiceField } from '../../../../../packages/compose-core/src/index'

export type Location = Pick<SourceRef, 'fileId' | 'line' | 'column' | 'start' | 'end'>
export type Range = Pick<Location, 'fileId' | 'start' | 'end'>
export type Property = { field: FieldSource; value: string; container?: string }
export type Setting = {
  key: Exclude<ServiceField, 'create'>
  value: string
  origins: Location[]
  codeOnly: boolean
}
export type Candidate = { file: SourceFile; range: Range; affected: string[] }
export type Item = {
  id: string; kind: 'service' | 'network' | 'volume'; name: string
  image?: string; ports?: string[]; properties?: Property[]; settings?: Setting[]; inactive?: boolean
  // Keep all layers, including a base definition shadowed by an overlay.
  origins: { key: Location; end: number }[]
}
export type Diagram = {
  items: Item[]
  links: { from: string; to: string; kind: 'dependency' | 'network' | 'mount' }[]
}
export type FieldRow = { depth: number; key: string; value: string; origin: Location }
export type Analysis = {
  services?: string[]
  diagram?: Diagram
  rows?: FieldRow[]
  issue?: EvaluationIssue
  failed?: boolean
}

export function atSource(diagram: Diagram, fileId: string, offset: number) {
  return diagram.items.find(item => item.origins.some(({ key, end }) =>
    key.fileId === fileId && key.start <= offset && offset < end))
}
