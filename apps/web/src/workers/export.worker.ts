import { exchange } from '../../../../packages/compose-core/src/index'
import { projectManifest, type Settings } from '../features/workspace/bundle'
import type { Project } from '../features/workspace/project'

export type Mode = 'source' | 'effective' | 'bundle'
export type Request = { project: Project; env: string; settings: Settings; mode: Mode }
export type Result = ReturnType<typeof exchange>
self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { project, env, settings, mode } = data
  const environment = project.environments.find(e => e.id === env)!
  const result = exchange({ ...project, environment }, settings.enabled[env] ?? [], mode)
  if (mode !== 'effective' && result.files && !result.warning) {
    result.warning = project.environments.some(e => e !== environment &&
      exchange({ ...project, environment: e }, settings.enabled[e.id] ?? [], 'effective').warning !== false)
  }
  if (mode === 'bundle' && result.files) {
    try {
      result.files.push(projectManifest(project, result.files, settings))
    } catch {
      self.postMessage({ error: 'cannotRedact' })
      self.close()
      return
    }
  }
  self.postMessage(result)
  self.close()
}
