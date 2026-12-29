import { isScalar, stringify } from 'yaml'
import { parseSource, type SourceFile } from './source.ts'
import { credentialText, inspectVariables, sensitiveName } from './variables.ts'
import { evaluateEnvironment } from './evaluate.ts'
import { analyzeTopology } from './topology.ts'
import { analyzePorts } from './ports.ts'
import type { EnvironmentInput, Value } from './model.ts'

export type Output = { path: string; text: string; redacted: boolean }
const placeholder = '<redacted>'
const inline = /(?:password|passwd|secret|token|api[_-]?key|authorization|private[_-]?key|credential|(?:^|[-_])pwd)\s*["']?\s*[:= ]\s*["']?(?!\$\{)[^\s"',}\]]+/i
const suspect = (v: string) => credentialText(v) || inline.test(v)
const secretBlock = /-----BEGIN [\w ]*PRIVATE KEY-----/
const direct = /^\$(?:\w+|\{\w+(?::?\?[^}]*)?\})$/
const hostPath = /(?:^|[\s="',[(]|:-)(?:[a-z]:[/\\]|[/\\])/i

// Redact in a separate copy. With invalid syntax there is no trustworthy
// mapping from an apparent key to its complete (possibly multiline) value.
export function safeSource(file: SourceFile, portable = false): Output | undefined {
  const { refs, analysis } = parseSource(file, 0)
  if (analysis.status !== 'parsed') {
    if (sensitiveName(file.text) || suspect(file.text) || portable && file.text.split(/\r?\n/).some(s => hostPath.test(s))) return
    return { path: file.path, text: file.text, redacted: false }
  }
  const values = new Set(analysis.references)
  const marked = new Set<number>()
  const index = new Map(analysis.references.map(r => [JSON.stringify(r.pathSegments), r]))
  for (const [node, ref] of refs) {
    if (!values.has(ref)) continue
    const path = ref.pathSegments
    if (ref.kind === 'alias' && path.some(k => typeof k === 'string' && k !== 'secrets' && sensitiveName(k))) return
    if (portable && path.some(k => typeof k === 'string' && hostPath.test(k))) return
    const last = path.at(-1)
    if (isScalar(node) && typeof last === 'number' && /^--?(?:password|token|secret|api[-_]key)$/i.test(String(node.value))) {
      const next = index.get(JSON.stringify([...path.slice(0, -1), last + 1]))
      if (!next || next.kind !== 'scalar') return
      marked.add(next.start)
    }
  }
  const { credentials, bindings } = inspectVariables(file)
  const keys = new Map(credentials.map(c => [c.ref.start, c.prefix]))
  const sensitive = new Set(bindings.filter(b => b.sensitive).map(b => b.name))
  const edits: { start: number; end: number; replacement: string }[] = []
  const secrets = new Set<string>()
  for (const [node, ref] of refs) {
    if (!isScalar(node) || !values.has(ref)) continue
    const path = ref.pathSegments
    const text = String(node.value ?? '')
    if (!text) continue
    const body = file.text.slice(ref.start, ref.end)
    const prefix = keys.get(ref.start)
    const hiddenDefault = [...text.matchAll(/\$\{(\w+):?[-+]/g)].some(m => sensitive.has(m[1]) || sensitiveName(m[1]))
    const mount = path[0] === 'services' && path[2] === 'volumes'
    const location = portable && hostPath.test(text) && !(mount && path.at(-1) === 'target') &&
      !(mount && !text.includes(':') && typeof path.at(-1) === 'number')
    const indirect = path.some(k => typeof k === 'string' && sensitiveName(k) && k !== 'secrets')
    if (!marked.has(ref.start) && prefix === undefined && !location && !hiddenDefault && !(indirect && !direct.test(text)) &&
        !(suspect(text) && !direct.test(text.slice(text.indexOf('=') + 1)))) continue
    if (node.tag) return
    const suffix = body.match(/(?:\r\n?|\n)$/)?.[0] ?? ''
    const replacement = location && mount && typeof path.at(-1) === 'number' ?
      text.replace(/^.+:(\/[^:]+(?::r[ow])?)$/, './redacted:$1') : (prefix ?? '') + placeholder
    if (location && replacement === text) return
    if (text.length >= 5 && !text.includes('$')) secrets.add(text.slice(prefix?.length ?? 0))
    edits.push({ start: ref.start, end: ref.end, replacement: JSON.stringify(replacement) + suffix })
  }
  let text = file.text
  for (const { start, end, replacement } of edits.reverse()) text = text.slice(0, start) + replacement + text.slice(end)
  // A comment or a second literal can repeat a credential from a value.
  for (const v of secrets) if (v && v !== placeholder && text.includes(v)) {
    if (v.length < 5) return
    text = text.replaceAll(v, placeholder)
  }
  text = text.replace(/#[^\r\n]*/g, s => suspect(s) || portable && hostPath.test(s.slice(1)) ? '# ' + placeholder : s)
  if (secretBlock.test(text) || credentialText(text) || parseSource({ ...file, text }, 0).analysis.status !== 'parsed') return
  return { path: file.path, text, redacted: text !== file.text }
}

export function exchange(input: EnvironmentInput, profiles: string[], mode: 'source' | 'effective' | 'bundle') {
  const evaluation = evaluateEnvironment(input)
  const { graph, issues } = analyzeTopology(evaluation, profiles)
  const ports = analyzePorts(evaluation, profiles)
  const warning = !evaluation.value || !!evaluation.issues.length || !!issues.length || !!ports.issues.length
  const files: Output[] = []
  if (mode !== 'effective') {
    for (const f of input.files) {
      const copy = safeSource(f, mode === 'bundle')
      if (!copy) return { error: 'cannotRedact' } as const
      files.push(copy)
    }
    return { files, warning: warning || input.files.some(f => parseSource(f, 0).analysis.status !== 'parsed') }
  }
  if (!evaluation.value || !graph || evaluation.issues.some(i => i.code === 'VARIABLE_UNSET')) {
    return { error: 'cannotEvaluate' } as const
  }
  // A short port or mount can expand into several effective values. Mask
  // all derived fields, even when they were coerced to a number.
  const tainted = new Set(evaluation.sources.filter(s => s.chain.some(o => o.bindings.length))
    .map(s => JSON.stringify(s.pathSegments)))
  // List notation can move an interpolated string into a mapping *key*.
  // Mask its parent rather than publishing the key with just a masked value.
  for (const { pathSegments: path, chain } of evaluation.sources) {
    if (path.length !== 4 || path[0] !== 'services' ||
        !['environment', 'labels', 'networks', 'depends_on'].includes(String(path[2]))) continue
    if (chain.some(o => {
      if (!o.bindings.length || typeof o.ref.pathSegments.at(-1) !== 'number') return false
      const raw = input.files.find(f => f.id === o.ref.fileId)!.text.slice(o.ref.start, o.ref.end)
      return !raw.replace(/^['"]/, '').startsWith(String(path[3]) + '=')
    })) tainted.add(JSON.stringify(path.slice(0, -1)))
  }
  const privateLiterals = new Set<string>()
  for (const file of input.files) {
    if (!input.environment.fileIds.includes(file.id)) continue
    const copy = safeSource(file)
    if (!copy) return { error: 'cannotRedact' } as const
    for (const c of inspectVariables(file).credentials) privateLiterals.add(c.value)
  }
  const active = new Set(graph.services.filter(s => s.enabled).map(s => s.name))
  let masked = false
  function safe(value: Value, path: (string | number)[]): Value {
    if (tainted.has(JSON.stringify(path)) || sensitiveName(String(path.at(-1))) && path.at(-1) !== 'secrets' ||
        typeof value === 'string' && (suspect(value) || privateLiterals.has(value))) {
      masked = true
      return placeholder
    }
    if (Array.isArray(value)) return value.map((v, i) => {
      if (/^--?(?:password|token|secret|api[-_]key)$/i.test(String(value[i - 1]))) {
        masked = true
        return placeholder
      }
      return safe(v, [...path, i])
    })
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).filter(([key]) => path.length !== 1 ||
        path[0] !== 'services' || active.has(key)).map(([key, v]) => [key, safe(v, [...path, key])]))
    }
    return value
  }
  const text = stringify(safe(evaluation.value, []), { lineWidth: 0 })
  if (credentialText(text)) return { error: 'cannotRedact' } as const
  files.push({ path: 'compose.effective.yaml', text, redacted: masked })
  return { files, warning }
}
