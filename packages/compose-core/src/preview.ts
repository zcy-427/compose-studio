import { isAlias } from 'yaml'
import { evaluateEnvironment } from './evaluate.ts'
import type { EnvironmentInput, Evaluation, FieldSource, Origin, Value } from './model.ts'
import { parseSource, type SourceFile, type SourceRef } from './source.ts'

type Path = SourceRef['pathSegments']

export interface PreviewInput extends Omit<EnvironmentInput, 'environment'> {
  environments: readonly EnvironmentInput['environment'][]
  environmentId: string
}

export interface ScalarEdit {
  field: FieldSource
  expectedText: string
  value: string | number | boolean
  source?: SourceRef
  scope?: 'current' | 'shared'
}

export interface EnvironmentImpact {
  environmentId: string
  fileChanged: boolean
  changedPaths: Path[]
}

type Refusal =
  | { action: 'refresh'; reason: 'stale-source' | 'stale-text' }
  | { action: 'choose-source'; reason: 'multiple-sources'; sources: SourceRef[] }
  | { action: 'choose-source'; reason: 'shared-file'; environmentIds: string[] }
  | { action: 'edit-code'; reason: 'alias' | 'indirect-value' | 'unsupported-value' |
        'unverified' | 'unexpected-impact'; environmentId: string }

export type EditPreview =
  | ({ status: 'blocked' } & Refusal)
  | {
      status: 'ready'
      baseLocalRevision: number
      variableGeneration: number
      file: SourceFile
      edit: { ref: SourceRef; expectedText: string; newText: string }
      impacts: EnvironmentImpact[]
    }

function samePath(a: Path, b: Path) {
  return a.length === b.length && a.every((part, i) => part === b[i])
}

function sameRef(a: SourceRef, b: SourceRef) {
  return a.fileId === b.fileId && a.localRevision === b.localRevision &&
    a.start === b.start && a.end === b.end && a.kind === b.kind && samePath(a.pathSegments, b.pathSegments)
}

// The definition itself can be shared, even if the selected use has no "via"
// and an overlay hides the other use from the effective configuration.
function sharedAnchor(file: SourceFile, target: SourceRef) {
  if (!file.text.includes('&') || !file.text.includes('*')) return false
  const { refs } = parseSource(file, target.localRevision)
  const enclosing = new Set<string>()
  for (const [node, ref] of refs) {
    if (isAlias(node)) {
      if (enclosing.has(node.source)) return true
    } else if (node.anchor && ref.start <= target.start && target.end <= ref.end) {
      enclosing.add(node.anchor)
    }
  }
  return false
}

function at(root: Value, path: Path): Value {
  let value = root
  for (const key of path) value = (value as Record<string, Value>)[key]
  return value
}

function isPublished(path: Path) {
  return path.length === 5 && path[0] === 'services' && path[2] === 'ports' && path[4] === 'published'
}

// Unresolved identities are deliberately kept out of keyed port merging.
// A matching list length cannot prove that a replacement is safe in that case.
function unknownPort(evaluation: Evaluation, path: Path) {
  if (!isPublished(path)) return false
  const prefix = path.slice(0, 3)
  return evaluation.sources.some(s => prefix.every((key, i) => s.pathSegments[i] === key) &&
    s.chain.some(o => o.bindings.some(b => b.unresolved)))
}

// Replace a literal, never serialize a document or substitute a session value.
function replacement(path: Path, ref: SourceRef, raw: string, value: ScalarEdit['value']) {
  const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : ''
  const literal = quote ? raw.slice(1, -1) : raw
  if (!literal || /[\r\n$]/.test(raw) || /[\r\n$]/.test(String(value))) return
  if (isPublished(path)) {
    if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > 65535) return
    const published = String(Number(value))
    let text = published
    if (ref.pathSegments.length === 4) {
      // Take the two ports from the right; IPv6 hosts can also contain colons.
      const match = /^([^\\]*:)?(\d+)(:\d+(?:\/(?:tcp|udp))?)$/.exec(literal)
      if (!match) return
      text = (match[1] ?? '') + published + match[3]
    } else if (!/^\d+$/.test(literal)) return
    return { newText: quote + text + quote, expectedValue: published }
  }
  if (!samePath(path, ref.pathSegments)) return
  if (typeof value === 'number' && !Number.isFinite(value)) return
  const text = String(value)
  if (quote === '"') return { newText: JSON.stringify(text), expectedValue: value }
  if (quote === "'") return { newText: "'" + text.replaceAll("'", "''") + "'", expectedValue: value }
  if (/^[a-zA-Z0-9_./][a-zA-Z0-9_./:@+-]*$/.test(text)) return { newText: text, expectedValue: value }
}

// Ranges after the edit may shift. Compare source identities and bindings,
// not display offsets or positions within a serialized mapping.
function provenance(chain: Origin[]) {
  const identity = (ref: SourceRef) => [ref.fileId, ref.kind, ref.pathSegments]
  return JSON.stringify(chain.map(o => [
    identity(o.ref), o.via?.map(identity),
    o.bindings.map(b => [b.name, b.scope, b.input, b.state, b.unresolved])
  ]))
}

function changes(before: Evaluation, after: Evaluation, ref: SourceRef, expected: ScalarEdit['value']) {
  if (!before.value || !after.value || before.sources.length !== after.sources.length) return
  const next = new Map(after.sources.map(s => [JSON.stringify(s.pathSegments), s.chain]))
  const paths: Path[] = []
  for (const { pathSegments: path, chain } of before.sources) {
    const updated = next.get(JSON.stringify(path))
    if (!updated || provenance(chain) !== provenance(updated)) return
    const oldValue = at(before.value, path)
    const newValue = at(after.value, path)
    if (oldValue === newValue) continue
    if (oldValue && typeof oldValue === 'object' && newValue && typeof newValue === 'object' &&
        Array.isArray(oldValue) === Array.isArray(newValue)) continue
    if (!sameRef(chain.at(-1)!.ref, ref) || newValue !== expected || paths.length) return
    paths.push(path)
  }
  return paths
}

/** Preview one local edit against the complete project snapshot, without mutating it. */
export function previewEdit(input: PreviewInput, edit: ScalarEdit): EditPreview {
  const { environmentId, environments, files, localRevision = 0, variableGeneration = 0 } = input
  const { field, expectedText, value } = edit
  const blocked = (failure: Refusal): EditPreview => ({ status: 'blocked', ...failure })
  const stale = () => blocked({ action: 'refresh', reason: 'stale-source' })
  const current = environments.find(e => e.id === environmentId)
  if (!current || new Set(environments.map(e => e.id)).size !== environments.length) return stale()
  const before = evaluateEnvironment({ ...input, environment: current })
  if (!before.value) return blocked({ action: 'edit-code', reason: 'unverified', environmentId })
  const live = before.sources.find(s => samePath(s.pathSegments, field.pathSegments))
  if (!live || live.chain.length !== field.chain.length ||
      live.chain.some((o, i) => !sameRef(o.ref, field.chain[i].ref))) return stale()
  if (live.chain.some(o => o.via?.length || o.ref.kind === 'alias')) {
    return blocked({ action: 'edit-code', reason: 'alias', environmentId })
  }
  if (live.chain.length > 1 && !edit.source) {
    return blocked({ action: 'choose-source', reason: 'multiple-sources', sources: live.chain.map(o => o.ref) })
  }
  const selected = edit.source
  const origin = selected ? live.chain.find(o => sameRef(o.ref, selected)) : live.chain[0]
  if (!origin) return stale()
  const { ref } = origin
  const file = files.find(f => f.id === ref.fileId)!
  if (ref.kind !== 'scalar' || origin.bindings.length) {
    return blocked({ action: 'edit-code', reason: 'indirect-value', environmentId })
  }
  if (file.text.slice(ref.start, ref.end) !== expectedText) {
    return blocked({ action: 'refresh', reason: 'stale-text' })
  }
  if (sharedAnchor(file, ref)) return blocked({ action: 'edit-code', reason: 'alias', environmentId })
  const change = replacement(live.pathSegments, ref, expectedText, value)
  if (!change || change.newText === expectedText) {
    return blocked({ action: 'edit-code', reason: 'unsupported-value', environmentId })
  }

  const { newText, expectedValue } = change
  const candidate = { ...file, text: file.text.slice(0, ref.start) + newText + file.text.slice(ref.end) }
  const updated = files.map(f => f === file ? candidate : f)
  const impacts: EnvironmentImpact[] = []
  for (const environment of environments) {
    const id = environment.id
    if (!environment.fileIds.includes(file.id)) {
      impacts.push({ environmentId: id, fileChanged: false, changedPaths: [] })
      continue
    }
    const original = environment === current ? before : evaluateEnvironment({ ...input, environment })
    const after = evaluateEnvironment({ ...input, files: updated, environment })
    if (!original.value || !after.value || unknownPort(original, live.pathSegments)) {
      return blocked({ action: 'edit-code', reason: 'unverified', environmentId: id })
    }
    const paths = changes(original, after, ref, expectedValue)
    if (!paths || (environment === current && (!paths.length || !samePath(paths[0], live.pathSegments)))) {
      return blocked({ action: 'edit-code', reason: 'unexpected-impact', environmentId: id })
    }
    impacts.push({ environmentId: id, fileChanged: true, changedPaths: paths })
  }
  const shared = impacts.filter(i => i.fileChanged && i.environmentId !== environmentId)
  if (shared.length && edit.scope !== 'shared') {
    return blocked({ action: 'choose-source', reason: 'shared-file', environmentIds: shared.map(i => i.environmentId) })
  }
  return { status: 'ready', baseLocalRevision: localRevision, variableGeneration, file: candidate,
    edit: { ref, expectedText, newText }, impacts }
}

/** Insert a missing image in a private last layer. Never append a port: its
 * published number participates in the merge key, so that would add a mapping. */
export function previewImageOverride(input: PreviewInput, edit: ScalarEdit, target: Pick<SourceFile, 'id' | 'path'>) {
  const { files, environmentId, environments, localRevision = 0 } = input
  const current = environments.find(e => e.id === environmentId)
  const layer = files.find(f => f.id === target.id)
  if (!current || environments.some(e => e !== current && e.fileIds.includes(target.id))) return
  if (layer ? current.fileIds.at(-1) !== target.id : current.fileIds.includes(target.id)) return

  const { field, value } = edit
  const path = field.pathSegments
  const name = path[1]
  if (typeof name !== 'string' || !samePath(path, ['services', name, 'image']) ||
      typeof value !== 'string' || !value || /[$\r\n]/.test(value)) return
  const before = evaluateEnvironment({ ...input, environment: current })
  const chain = before.sources.find(s => samePath(s.pathSegments, path))?.chain
  if (!before.value || chain?.length !== 1 || field.chain.length !== 1) return
  const { ref, bindings, via } = chain[0]
  const base = files.find(f => f.id === ref.fileId)!
  if (ref.kind !== 'scalar' || ref.fileId === target.id || via?.length || bindings.length ||
      !sameRef(ref, field.chain[0].ref) || !samePath(path, ref.pathSegments) ||
      edit.expectedText.includes('$') || base.text.slice(ref.start, ref.end) !== edit.expectedText ||
      sharedAnchor(base, ref)) return

  const image = 'image: ' + JSON.stringify(value)
  const service = JSON.stringify(name)
  let text = 'services:\n  ' + service + ':\n    ' + image + '\n'
  if (layer) {
    // Insert before the first key, preserving all existing bytes and indentation.
    const { references } = parseSource(layer, localRevision).analysis
    const parent = references.find(r => samePath(r.pathSegments, ['services', name])) ??
      references.find(r => samePath(r.pathSegments, ['services'])) ??
      references.find(r => !r.pathSegments.length)
    if (parent?.kind !== 'map' || sharedAnchor(layer, parent)) return
    const raw = layer.text
    const flow = raw[parent.start] === '{'
    const offset = parent.start + (flow ? 1 : 0)
    const indent = ' '.repeat(parent.column - 1)
    const newline = raw.match(/\r\n?|\n/)?.[0] ?? '\n'
    let entry = image
    if (parent.pathSegments.length < 2) entry = service + ': { ' + entry + ' }'
    if (!parent.pathSegments.length) entry = 'services: { ' + entry + ' }'
    if (flow) entry += raw.slice(offset, parent.end - 1).trim() ? ', ' : ''
    else entry += newline + indent
    text = raw.slice(0, offset) + entry + raw.slice(offset)
  }
  const file = { ...(layer ?? target), text }
  const after = evaluateEnvironment({ ...input,
    files: layer ? files.map(f => f === layer ? file : f) : [...files, file],
    environment: layer ? current : { ...current, fileIds: [...current.fileIds, file.id] }
  })
  const origin = after.sources.find(s => samePath(s.pathSegments, path))?.chain.at(-1)
  if (!after.value || origin?.ref.fileId !== file.id || origin.bindings.length || origin.via?.length) return
  // Compare the entire effective tree, not just the displayed node.
  const serviceValue = at(before.value, path.slice(0, 2)) as Record<string, Value>
  if (typeof serviceValue.image !== 'string' || serviceValue.image === value) return
  serviceValue.image = value
  if (JSON.stringify(before.value) !== JSON.stringify(after.value)) return
  return { file, ref: origin.ref }
}
