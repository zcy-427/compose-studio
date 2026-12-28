import { analyzeSource, sourceLimits, type EnvironmentInput, type SourceFile }
  from '../../../../packages/compose-core/src/index'
import type { ImportResult } from '../features/workspace/project'
import { analyze } from './analyze'

async function read(selected: File[]): Promise<ImportResult> {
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

self.onmessage = async ({ data }: MessageEvent<{ selected: File[] } | EnvironmentInput>) => {
  try {
    self.postMessage('selected' in data ? await read(data.selected) : analyze(data))
  } catch {
    self.postMessage('selected' in data ? { reason: 'readFailed' } : { failed: true })
  }
  self.close()
}
