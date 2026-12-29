import { useEffect, useMemo, useState } from 'react'
import { zipSync } from 'fflate'
import type { Output } from '../../../../../packages/compose-core/src/index'
import type { Mode, Request, Result } from '../../workers/export.worker'
import type { Copy } from '../../app/strings'
import { Panel } from './Panel'
import { download } from './sessionValues'
import type { Settings } from './bundle'
import type { Layout } from './history'
import type { Project } from './project'

export function archive(files: Output[]) {
  const data = Object.fromEntries(files.map(f => [f.path, new TextEncoder().encode(f.text)]))
  const bytes = zipSync(data, { level: 0 })
  return new Blob([new Uint8Array(bytes)], { type: 'application/zip' })
}

export function ExportPanel({ t, project, env, enabled, policies, rules, positions, anchors, blocked, close, review }: Omit<Settings, 'layout'> & {
  t: Copy; project: Project; env: string; positions: Layout; anchors: Layout; blocked: boolean
  close: () => void; review: () => void
}) {
  const [mode, setMode] = useState<Mode>('source')
  const [target, setTarget] = useState(env)
  const [answer, setAnswer] = useState<{ request: Request; result: Result }>()
  const request = useMemo(() => ({ mode, project, env: target,
    settings: { enabled, policies, rules, layout: { ...anchors, ...positions } }
  }), [mode, project, target, enabled, policies, rules, anchors, positions])
  useEffect(() => {
    if (blocked) return
    const job = new Worker(new URL('../../workers/export.worker.ts', import.meta.url), { type: 'module' })
    job.onmessage = e => setAnswer({ request, result: e.data })
    job.onerror = () => setAnswer({ request, result: { error: 'cannotRedact' } })
    job.postMessage(request)
    return () => job.terminate()
  }, [blocked, request])
  const result = answer?.request === request && !blocked ? answer.result : undefined
  const files = result?.files
  function save() {
    if (!files || blocked) return
    if (files.length === 1) download(files[0].path, new Blob([files[0].text], { type: 'application/yaml' }))
    else download(mode === 'bundle' ? 'compose-studio.zip' : 'compose-sources.zip', archive(files))
    close()
  }
  return <Panel title={t.exportTitle} close={close} t={t} actions={blocked ?
    <button onClick={review}>{t.protection}</button> :
    <button className="primary" disabled={!files} onClick={save}>{result?.warning ? t.downloadWarning : t.download}</button>}>
    <div className="panel-row">
      <button aria-pressed={mode === 'source'} onClick={() => setMode('source')}>{t.sources}</button>
      <button aria-pressed={mode === 'effective'} onClick={() => setMode('effective')}>{t.effective}</button>
      <button aria-pressed={mode === 'bundle'} onClick={() => setMode('bundle')}>{t.bundle}</button>
      {mode === 'effective' && <select aria-label={t.environment} value={target} onChange={e => setTarget(e.target.value)}>
        {project.environments.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>}
    </div>
    {blocked ? <p className="warning">{t.exportBlocked}</p> : !result ? <p>{t.checking}</p> :
      result.error ? <p className="warning">{t[result.error]}</p> : <>
        {result.warning && <p className="warning">{t.exportWarning}</p>}
        {files?.some(f => f.redacted) && <p>{t.redactionNotice}</p>}
        {mode === 'bundle' && <p>{t.bundleNotice}</p>}
        {files?.map(f => <div key={f.path} className="entries">
          <h3>{f.path}{f.redacted && ' · ' + t.redacted}</h3>
          <pre>{f.text}</pre>
        </div>)}
      </>}
  </Panel>
}
