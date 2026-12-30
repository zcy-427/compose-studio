import type { VariableScope, SourceFile, ScalarEdit, ServiceEdit, RelationEdit } from '../../../../../packages/compose-core/src/index'
import base from '../../../../../docs/examples/compose.yaml?raw'
import dev from '../../../../../docs/examples/compose.dev.yaml?raw'
import prod from '../../../../../docs/examples/compose.prod.yaml?raw'
import type { Copy } from '../../app/strings'
import type { Settings } from './bundle'
import type { Session } from './sessionValues'

export type Environment = { variables?: VariableScope; id: string; name: string; fileIds: string[] }
export type Mount = { id: string; rootId: string; relativePath: string; mode: 'RO' | 'RW'; rootName: string; candidates?: string[] }
export type Project = {
  mount?: Mount
  baseFiles?: { path: string; diskRevision: string | null }[]
  common?: VariableScope; name: string; files: SourceFile[]; environments: Environment[]
  restored?: Settings & { session: Session }
}

export type PreviewRequest = {
  project: Project; environmentId: string; edit: ScalarEdit | ServiceEdit | RelationEdit; overlay?: Pick<SourceFile, 'id' | 'path'>
}

export type ImportError = {
  reason: 'mountError' | 'invalidBundle' | 'bundleVersion' | 'fileCount' | 'fileSize' | 'totalSize' | 'format' | 'duplicate' | 'encoding' | 'readFailed'
    | 'YAML_ALIAS_LIMIT' | 'YAML_DEPTH_LIMIT' | 'YAML_MULTIPLE_DOCUMENTS' | 'YAML_SIZE_LIMIT'
  path?: string
}
export type YamlResult = { files: SourceFile[] } | ImportError
export type ImportResult = YamlResult | { bundle: Project }
export const projectWorker = () => new Worker(new URL('../../workers/project.worker.ts', import.meta.url), { type: 'module' })

export function sample(t: Copy): Project {
  return {
    name: t.exampleName,
    files: [
      { id: 'base', path: 'compose.yaml', text: base },
      { id: 'dev', path: 'compose.dev.yaml', text: dev },
      { id: 'prod', path: 'compose.prod.yaml', text: prod }
    ],
    environments: [
      { id: 'dev', name: t.development, fileIds: ['base', 'dev'] },
      { id: 'prod', name: t.production, fileIds: ['base', 'prod'] }
    ]
  }
}

export function blank(t: Copy): Project {
  return {
    name: t.untitled,
    files: [{ id: 'base', path: 'compose.yaml', text: 'services: {}\n' }],
    environments: [{ id: 'default', name: t.defaultEnv, fileIds: ['base'] }]
  }
}

export function propose(files: SourceFile[], t: Copy): Project {
  if (files.length === 1) {
    return { files, name: files[0].path,
      environments: [{ id: 'default', name: t.defaultEnv, fileIds: [files[0].id] }] }
  }

  // Never pick a base or a competing overlay by upload order.
  const bases = files.filter(f => /^(docker-)?compose\.ya?ml$/i.test(f.path))
  const shared = bases.length === 1 ? [bases[0].id] : []
  const environments: Environment[] = []
  if (shared.length) {
    const prefix = bases[0].path.toLowerCase().split('.')[0]
    for (const [id, name, pattern] of [
      ['dev', t.development, /^(dev|development)$/],
      ['prod', t.production, /^(prod|production)$/],
      ['override', t.defaultEnv, /^override$/]
    ] as const) {
      const matches = files.filter(f => {
        const parts = f.path.toLowerCase().split('.')
        return parts.length === 3 && parts[0] === prefix && pattern.test(parts[1])
      })
      if (matches.length === 1) environments.push({ id, name, fileIds: [...shared, matches[0].id] })
    }
  }
  if (!environments.length) environments.push({ id: 'default', name: t.defaultEnv, fileIds: shared })
  return { files, name: t.imported, environments }
}

export function unassigned({ files, environments }: Project) {
  return files.filter(f => !environments.some(e => e.fileIds.includes(f.id)))
}
