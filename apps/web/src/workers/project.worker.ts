import { analyzeSource, checkSaveSources, sourceLimits, previewRelation, previewService, previewEdit, previewImageOverride, type EnvironmentInput, type SourceFile }
  from '../../../../packages/compose-core/src/index'
import type { Candidate } from '../features/workspace/analysis'
import { readBundle } from '../features/workspace/bundle'
import type { ImportResult, YamlResult, PreviewRequest } from '../features/workspace/project'
import { analyze } from './analyze'

async function read(selected: File[]): Promise<ImportResult> {
  if (selected.length === 1 && /\.zip$/i.test(selected[0].name)) {
    try { return await readBundle(selected[0], readYaml) }
    catch { return { reason: 'invalidBundle' } }
  }
  return readYaml(selected)
}

async function readYaml(selected: File[]): Promise<YamlResult> {
  if (!selected.length || selected.length > 50) return { reason: 'fileCount' }
  const paths = new Set<string>()
  let total = 0
  for (const file of selected) {
    const path = file.name
    if (!/\.ya?ml$/i.test(path) || /^\.env\./i.test(path) || /[\\/:\x00-\x1f]/.test(path)) {
      return { reason: 'format', path }
    }
    const normalized = path.normalize().toLowerCase()
    if (paths.has(normalized)) return { reason: 'duplicate', path }
    paths.add(normalized)
    if (file.size > sourceLimits.bytes) return { reason: 'fileSize', path }
    total += file.size
  }
  if (total > 5 * 1024 * 1024) return { reason: 'totalSize' }

  const files: SourceFile[] = []
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  for (const file of selected) {
    const path = file.name
    const bytes = await file.arrayBuffer()
    let text: string
    try { text = decoder.decode(bytes) } catch { return { reason: 'encoding', path } }
    if (text.includes('\0')) return { reason: 'encoding', path }
    const source = { id: 'f' + files.length, path, text }
    const result = analyzeSource(source)
    const code = result.issues[0]?.code
    if (code === 'YAML_MULTIPLE_DOCUMENTS' || code === 'YAML_DEPTH_LIMIT' ||
        code === 'YAML_ALIAS_LIMIT' || code === 'YAML_SIZE_LIMIT') return { reason: code, path }
    files.push(source)
  }
  return { files }
}

function preview({ project, environmentId, edit, overlay }: PreviewRequest): Candidate | null {
  const input = { ...project, environmentId }
  if ('action' in edit) return previewRelation(input, edit) ?? null
  if ('target' in edit) return previewService(input, edit) ?? null
  if (overlay) {
    const result = previewImageOverride(input, edit, overlay)
    if (!result) return null
    return { file: result.file, range: result.ref, affected: [environmentId] }
  }
  const result = previewEdit(input, edit)
  if (result.status !== 'ready') return null
  const { file, edit: { ref, newText }, impacts } = result
  const affected = impacts.filter(i => i.changedPaths.length).map(i => i.environmentId)
  return { file, range: { ...ref, end: ref.start + newText.length }, affected }
}

type Job = { selected: File[] } | { saveSources: SourceFile[] } | EnvironmentInput | PreviewRequest

self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    self.postMessage('saveSources' in data ? checkSaveSources(data.saveSources) :
      'selected' in data ? await read(data.selected) : 'edit' in data ? preview(data) : analyze(data))
  } catch {
    self.postMessage('selected' in data ? { reason: 'readFailed' } : 'edit' in data ? null : { failed: true })
  }
  self.close()
}
