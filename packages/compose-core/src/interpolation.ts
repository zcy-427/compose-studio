import { issueAt, type EnvironmentInput, type EvaluationIssue, type Origin, type VariableBinding } from './model.ts'

// Absence falls through to the file in the same scope. A manual null explicitly
// inherits from the next scope, even if a local file contains the name.
export function resolveVariable(input: EnvironmentInput, name: string) {
  for (const scope of ['environment', 'common'] as const) {
    const values = scope === 'environment' ? input.environment.variables : input.common
    if (values?.manual && Object.hasOwn(values.manual, name)) {
      const value = values.manual[name]
      if (value === null) continue
      return { value, scope, input: 'manual' } as const
    }
    if (values?.file && Object.hasOwn(values.file, name)) {
      return { value: values.file[name], scope, input: 'file' } as const
    }
  }
  return { value: undefined, scope: 'missing', input: 'none' } as const
}

export interface InterpolationContext {
  remaining: number
  reads?: Set<string>
}

export function interpolate(value: string, raw: string, origin: Origin, input: EnvironmentInput,
                            issues: EvaluationIssue[], context: InterpolationContext): string {
  const { ref } = origin
  // Scan decoded values, but report dollar signs against the original quoted or
  // multiline YAML. A variable supplied by the caller is never scanned again.
  let pos = 0
  let rawPos = 0
  let { line, column } = ref
  const token = /\$(\$|(\{)?([_a-zA-Z][_a-zA-Z0-9]*))/y
  const operator = /:?[-+?]/y

  function position(length: number) {
    const at = raw.indexOf('$', rawPos)
    if (at < 0) return { ...ref }
    const lines = raw.slice(rawPos, at).split(/\r\n?|\n/)
    line += lines.length - 1
    column = (lines.length === 1 ? column : 1) + lines.at(-1)!.length
    rawPos = at
    const start = ref.start + at
    return { ...ref, start, end: Math.min(start + length, ref.end), line, column }
  }

  function read(depth: number, active: boolean): string {
    let out = ''
    while (pos < value.length) {
      if (depth && value[pos] === '}') break
      if (value[pos] !== '$') {
        if (active) out += value[pos]
        pos++
        continue
      }
      token.lastIndex = pos
      const match = token.exec(value)
      const start = pos
      pos = match ? token.lastIndex : pos + 1
      const location = position(pos - start)
      rawPos += pos - start
      column += pos - start
      if (!match || match[1] === '$') {
        if (!match && value[pos] === '{') throw issueAt(location, 'INVALID_INTERPOLATION', 'error')
        if (active) out += '$'
        continue
      }
      const [, , braced, name] = match
      operator.lastIndex = pos
      const op = braced ? operator.exec(value)?.[0] ?? '' : ''
      pos += op.length
      const resolved = resolveVariable(input, name)
      const missing = resolved.value === undefined
      const unset = missing || (op.startsWith(':') && resolved.value === '')
      const useWord = (op.endsWith('-') && unset) || (op.endsWith('+') && !unset)
      const binding: VariableBinding = {
        name, ref: location, scope: resolved.scope, input: resolved.input,
        state: missing ? 'missing' : resolved.value === '' ? 'empty' : 'set'
      }
      if (active) {
        // Record before merging: even an overridden expression can produce a diagnostic.
        context.reads?.add(name)
        origin.bindings.push(binding)
      }
      let word = ''
      if (braced) {
        if (depth >= 64) throw issueAt(location, 'INPUT_LIMIT', 'rejected')
        if (op) word = read(depth + 1, active && useWord)
        if (value[pos++] !== '}') throw issueAt(location, 'INVALID_INTERPOLATION', 'error')
        location.end = Math.min(location.start + pos - start, ref.end)
      }
      if (!active) continue
      if (useWord) out += word
      else if (op.endsWith('+')) continue
      else if (op.endsWith('?') && unset) {
        issues.push(issueAt(location, 'REQUIRED_VARIABLE_MISSING', 'error', name))
      } else if (missing) {
        binding.unresolved = true
        issues.push(issueAt(location, 'VARIABLE_UNSET', 'warning', name))
      } else {
        context.remaining -= resolved.value.length
        if (context.remaining < 0) throw issueAt(location, 'INPUT_LIMIT', 'rejected')
        out += resolved.value
      }
    }
    return out
  }
  return read(0, true)
}
