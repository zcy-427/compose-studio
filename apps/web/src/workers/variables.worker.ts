import { inspectVariables, evaluateEnvironment, resolveVariable, runDiagnosticJob, type Binding, type Credential }
  from '../../../../packages/compose-core/src/index'
import type { Project } from '../features/workspace/project'

export type Inventory = { bindings: Binding[]; credentials: Credential[]; affected: Record<string, string[]> }
self.onmessage = ({ data: project }: MessageEvent<Project>) => {
  const scans = project.files.map(inspectVariables)
  const bindings = scans.flatMap(s => s.bindings)
  const credentials = scans.flatMap(s => s.credentials)
  const affected: Inventory['affected'] = Object.create(null)
  for (const environment of project.environments) {
    const input = { ...project, environment, localRevision: 0, variableGeneration: 0, runId: 1 }
    const result = evaluateEnvironment(input)
    for (const name of runDiagnosticJob(input).reads) {
      if (Object.hasOwn(Object.prototype, name) || resolveVariable(input, name).scope === 'environment') continue
      if (result.value && !result.sources.some(s => s.chain.at(-1)?.bindings.some(b => b.name === name))) continue
      ;(affected[name] ??= []).push(environment.name)
    }
  }
  self.postMessage({ bindings, credentials, affected })
  self.close()
}
