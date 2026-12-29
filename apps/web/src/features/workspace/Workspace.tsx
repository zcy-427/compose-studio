import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, FilePlus2, Files, FolderOpen } from 'lucide-react'
import type { Copy } from '../../app/strings'
import { blank, propose, sample, projectWorker, type Project, type ImportError, type ImportResult } from './project'
import { ImportDialog } from './ImportDialog'
import './workspace.css'

const ProjectView = lazy(() => import('./ProjectView'))

export function Workspace({ t, directories, preferences, paused, dark, home, setInside }: {
  t: Copy; directories: ReactNode; preferences: ReactNode; paused: boolean
  dark: boolean; home: boolean; setInside: (value: boolean) => void
}) {
  const [project, setProject] = useState<Project>()
  const [dirty, setDirty] = useState(false)
  const [draft, setDraft] = useState<Project>()
  const [error, setError] = useState<ImportError>()
  const [selection, setSelection] = useState<File[]>()
  const [dropping, setDropping] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const [generation, setGeneration] = useState(0)

  function open(next: Project) {
    if (dirty && !window.confirm(t.replace)) {
      setDraft(undefined)
      return
    }
    setDirty(false)
    setGeneration(n => n + 1)
    setProject(next)
    setDraft(undefined)
    setError(undefined)
    setInside(true)
    requestAnimationFrame(() => title.current?.focus())
  }

  useEffect(() => {
    if (!selection) return
    setError(undefined)
    const job = projectWorker()
    job.onmessage = ({ data }: MessageEvent<ImportResult>) => {
      setSelection(undefined)
      if ('reason' in data) return setError(data)
      if ('bundle' in data) return open(data.bundle)
      const next = propose(data.files, t)
      if (next.files.length === 1) open(next)
      else setDraft(next)
    }
    job.onerror = () => {
      setSelection(undefined)
      setError({ reason: 'readFailed' })
    }
    job.postMessage({ selected: selection })
    return () => job.terminate()
  }, [selection, t, dirty])

  useEffect(() => {
    const available = !paused && !draft && !selection
    function over(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = available ? 'copy' : 'none'
      setDropping(available)
    }
    function leave(e: DragEvent) { if (!e.relatedTarget) setDropping(false) }
    function drop(e: DragEvent) {
      if (!e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      setDropping(false)
      if (available) setSelection(Array.from(e.dataTransfer.files))
    }
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', leave)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('drop', drop)
    }
  }, [paused, draft, selection])

  const importer = <>
    <button className="primary" disabled={!!selection} onClick={() => picker.current!.click()}>
      <FolderOpen size={17}/>{selection ? t.reading : t.importFiles}
    </button>
    <input hidden type="file" multiple accept=".yaml,.yml,.zip" ref={picker} onChange={e => {
      const picked = Array.from(e.target.files ?? [])
      e.target.value = ''
      if (picked.length) setSelection(picked)
    }}/>
  </>
  return <div hidden={paused} className={home ? undefined : 'session'}>
    {home && <div className="workspace-title">
      <h1>{t.workspace}</h1>
      <div className="workspace-actions">
        <button disabled={!!selection} onClick={() => open(blank(t))}><FilePlus2 size={17}/>{t.create}</button>
        <button disabled={!!selection} onClick={() => open(sample(t))}><Files size={17}/>{t.example}</button>
        {importer}
      </div>
    </div>}
    {error && <p role="alert" className="warning import-error">{error.path && <bdi>{error.path} · </bdi>}{t[error.reason]}</p>}
    {dropping && <div className="drop-target">{t.drop}</div>}
    {draft && !paused && <ImportDialog draft={draft} t={t} open={open} cancel={() => setDraft(undefined)}/>}
    {home && <div className="layout">
      <div className="workspace-main">
        {project && <button className="resume" onClick={() => { setInside(true); setError(undefined) }}>
          {t.resume} {project.name}<ArrowRight size={16}/>
        </button>}
        {directories}
      </div>
      {preferences}
    </div>}
    {project && <div className="project-host" hidden={home}>
      <Suspense fallback={<p role="status">{t.reading}</p>}>
        <ProjectView key={generation} project={project} dark={dark} t={t} dirty={setDirty} importer={!home && importer}
          heading={<>
            <button aria-label={t.workspace} title={t.workspace} onClick={() => { setInside(false); setError(undefined) }}>
              <ArrowLeft size={18}/>
            </button>
            <h1 tabIndex={-1} ref={title} title={project.name}>{project.name}</h1>
          </>}/>
      </Suspense>
      {!home && preferences}
    </div>}
  </div>
}
