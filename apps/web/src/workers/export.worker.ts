import { exchange } from '../../../../packages/compose-core/src/index'
import type { Project } from '../features/workspace/project'

export type Mode = 'source' | 'effective'
export type Request = { project: Project; env: string; profiles: string[]; mode: Mode }
export type Result = ReturnType<typeof exchange>
self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { project, env, profiles, mode } = data
  const environment = project.environments.find(e => e.id === env)!
  const result = exchange({ ...project, environment }, profiles, mode)
  if (mode === 'source' && result.files && !result.warning) {
    result.warning = project.environments.some(e => e !== environment &&
      exchange({ ...project, environment: e }, [], 'effective').warning !== false)
  }
  self.postMessage(result)
  self.close()
}
