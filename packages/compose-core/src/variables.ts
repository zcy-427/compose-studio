import { isScalar } from 'yaml'
import { parseSource, type SourceFile, type SourceRef } from './source.ts'
export { resolveVariable } from './interpolation.ts'

export const sensitiveName = (key: string) =>
  /password|passwd|passphrase|secret|token|api[_-]?key|credentials?|private[_-]?key|authorization|(?:^|[_-])(pwd|pass|auth|key)(?:$|[_-])/i.test(key)
export const credentialText = (s: string) =>
  /:\/\/[^/\s:@]+:[^/\s@]+@|-----BEGIN [\w ]*PRIVATE KEY-----|(?:bearer|basic)\s+[\w.+/=-]{6,}|(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,}/i.test(s)

export type Binding = { name: string; ref: SourceRef; editable: boolean; sensitive: boolean }
export type Credential = { name: string; ref: SourceRef; value: string; prefix: string; editable: boolean }
export function inspectVariables(file: SourceFile) {
  const { analysis, refs } = parseSource(file, 0)
  const bindings: Binding[] = []
  const credentials: Credential[] = []
  const values = new Set(analysis.references)
  const anchors = [...refs].filter(([node]) => node.anchor).map(([, ref]) => ref)
  for (const [node, ref] of refs) {
    if (!values.has(ref) || !isScalar(node) || node.value == null) continue
    const raw = file.text.slice(ref.start, ref.end)
    const text = String(node.value)
    const path = ref.pathSegments
    const pair = typeof path.at(-1) === 'number' && /^([A-Za-z_]\w*)=(.*)$/s.exec(text)
    const name = pair ? pair[1] : String(path.at(-1))
    const prefix = pair ? name + '=' : ''
    const value = text.slice(prefix.length)
    const sensitive = sensitiveName(name) || credentialText(value)
    const editable = !node.tag && !/[\r\n]/.test(raw) && !anchors.some(r => r.start <= ref.start && r.end >= ref.end)
    if (sensitive && value && !/^\$(?:\w+|\{\w+(?::?\?[^}]*)?\})$/.test(value)) {
      credentials.push({ ref, name, prefix, value, editable: editable && !value.includes('$') })
    }
    for (const match of raw.matchAll(/\$\$|\$\{?([a-zA-Z_]\w*)/g)) {
      if (!match[1]) continue
      const start = ref.start + match.index + match[0].length - match[1].length
      bindings.push({ name: match[1], sensitive: sensitive || sensitiveName(match[1]),
        editable: editable && !raw.includes('\\'), ref: { ...ref, start, end: start + match[1].length } })
    }
  }
  return { bindings, credentials }
}
