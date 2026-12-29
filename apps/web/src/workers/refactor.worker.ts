import { previewRefactor, type Refactor } from '../../../../packages/compose-core/src/index'
import type { Project } from '../features/workspace/project'

export type Request = {
  project: Project; environmentId: string; names: string[]; selected: string[]; action: Refactor
}
export type Plan = NonNullable<ReturnType<typeof previewRefactor>>
export type Reply = { safe: string[]; plan?: Plan }

self.onmessage = ({ data }: MessageEvent<Request>) => {
  const { project, environmentId, names, selected, action } = data
  const input = { ...project, environmentId }
  const safe = action.kind === 'batch' ? names.filter(n => previewRefactor(input, [n], action)) : names
  const plan = previewRefactor(input, selected, action)
  self.postMessage({ safe, plan })
  self.close()
}
