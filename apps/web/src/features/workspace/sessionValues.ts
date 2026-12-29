import type { VariableScope } from '../../../../../packages/compose-core/src/index'
import type { Project } from './project'

export type Scope = VariableScope & { source?: string; keys?: string[] }
export type Session = Record<string, Scope>
export const validKey = (key: string) => /^[A-Za-z_]\w*$/.test(key) && !Object.hasOwn(Object.prototype, key)
export function withSession(project: Project, session: Session): Project {
  return { ...project, common: session.common, environments: project.environments.map(e => ({
    ...e, variables: session[e.id]
  })) }
}

export function readVariables(text: string) {
  const result: Record<string, string> = Object.create(null)
  for (const line of text.split(/\r\n?|\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue
    const entry = /^\s*(?:export\s+)?([a-zA-Z_]\w*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!entry || !validKey(entry[1]) || Object.hasOwn(result, entry[1]) || line.includes('\0')) return
    const [, key, raw] = entry
    const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(raw)
    if (!quoted && /^['"]/.test(raw)) return
    result[key] = quoted ? quoted[2] : raw.replace(/\s+#.*$/, '')
  }
  return result
}

export function changes(scope: Scope, file: Record<string, string>) {
  const previous = scope.file ?? {}
  const manual = { ...scope.manual }
  const conflicts: string[] = []
  for (const key of new Set([...Object.keys(previous), ...Object.keys(file), ...Object.keys(manual)])) {
    if (!Object.hasOwn(manual, key)) continue
    if (manual[key] === previous[key] || manual[key] === file[key]) delete manual[key]
    else if (previous[key] !== file[key]) conflicts.push(key)
  }
  return { manual, conflicts }
}

export function download(name: string, body: Blob) {
  const url = URL.createObjectURL(body)
  const link = document.createElement('a')
  link.download = name
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
