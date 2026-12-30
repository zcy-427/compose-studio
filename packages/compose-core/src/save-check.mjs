// Private stdin-only entry point for the instance. Never emit source text,
// evaluation values, paths or parser messages.
import { readFileSync } from 'node:fs'
import { analyzeSource, runDiagnosticJob, safeSource } from './index.ts'

function check({ files, originals, scopes }) {
  const changed = new Set(originals.map(f => f.path))
  const targets = files.filter(f => changed.has(f.path))
  for (const file of targets) {
    const source = analyzeSource(file)
    if (source.status === 'syntax-error') {
      const { line, column } = source.issues[0]
      return { code: 'YAML_SYNTAX_ERROR', index: files.indexOf(file), line, column }
    }
    if (source.status !== 'parsed') return { code: 'CHECK_INCOMPLETE' }
  }
  for (const file of [...targets, ...originals.filter(f => f.text !== null)]) {
    if (safeSource(file)?.redacted !== false) return { code: 'UNSAFE_SOURCE' }
  }
  for (const { paths, guarded } of scopes) {
    if (!paths.some(p => changed.has(p))) continue
    if (guarded) return { code: 'PROTECTION_PENDING' }
    const { status } = runDiagnosticJob({
      files: paths.map(path => files.find(f => f.id === path)),
      environment: { id: 'check', fileIds: paths },
      runId: 1, localRevision: 1, variableGeneration: 0
    })
    if (status === 'error') return { code: 'RISK_CONFIRMATION_REQUIRED' }
    if (status !== 'clear' && status !== 'warning') return { code: 'CHECK_INCOMPLETE' }
  }
  return { code: 'OK' }
}

const input = JSON.parse(readFileSync(0, 'utf8'))
process.stdout.write(JSON.stringify(check({
  ...input, files: input.files.map(f => ({ ...f, id: f.path })),
  originals: input.originals.map(f => ({ ...f, id: f.path }))
})))
