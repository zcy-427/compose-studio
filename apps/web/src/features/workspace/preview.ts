import { useEffect, useState } from 'react'
import type { Copy } from '../../app/strings'
import type { Candidate } from './analysis'
import { projectWorker, type Project, type PreviewRequest } from './project'

export function checkName({ files }: Project, path: string, t: Copy) {
  const invalid = !/^[^<>:"/\\|?*\x00-\x1f]+\.ya?ml$/i.test(path) || /^\.env\./i.test(path) ||
    /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(path)
  const duplicate = files.some(f => f.path.normalize().toLowerCase() === path.normalize().toLowerCase())
  return files.length >= 50 ? t.fileCount : invalid ? t.invalidName : duplicate ? t.duplicate : ''
}

export function usePreview(request?: PreviewRequest) {
  const [reply, setReply] = useState<{ request: PreviewRequest; candidate: Candidate | null }>()
  useEffect(() => {
    if (!request) return
    let job: Worker | undefined
    const timer = window.setTimeout(() => {
      job = projectWorker()
      job.onmessage = e => setReply({ request, candidate: e.data })
      job.onerror = () => setReply({ request, candidate: null })
      job.postMessage(request)
    }, 150)
    return () => { clearTimeout(timer); job?.terminate() }
  }, [request])
  return reply && reply.request === request ? reply.candidate : undefined
}
