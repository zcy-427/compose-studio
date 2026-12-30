import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, FilePlus2, Files, FolderOpen } from 'lucide-react'
import type { Copy } from '../../app/strings'
import { blank, propose, sample, projectWorker, type Project, type ImportError, type ImportResult } from './project'
import { Directories } from './Directories'
import { MountedProjects, readMount } from './MountedProjects'
import type { Root, Session } from '../../storage/api'
import { ImportDialog } from './ImportDialog'
import './workspace.css'

const ProjectView = lazy(() => import('./ProjectView'))

export function Workspace({ t, roots, session, refresh, busy, preferences, paused, dark, home, setInside }: {
  t: Copy; roots: Root[]; session: Session; refresh: () => void; busy: boolean; preferences: ReactNode; paused: boolean
  dark: boolean; home: boolean; setInside: (value: boolean) => void
}) {
  const [project, setProject] = useState<Project>()
  const [dirty, setDirty] = useState(false)
  const [draft, setDraft] = useState<Project>()
  const [error, setError] = useState<ImportError>()
  const [selection, setSelection] = useState<File[] | Project>()
  const [revision, setRevision] = useState(0)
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
    let mounted: Project | undefined
    job.onmessage = ({ data }: MessageEvent<ImportResult>) => {
      setSelection(undefined)
      if ('reason' in data) return setError(data)
      if ('bundle' in data) return open(data.bundle)
      if (mounted) {
        const files = data.files.map((file, i) => ({ ...file, id: mounted!.files[i].id }))
        return open({ ...mounted, files })
      }
      const next = propose(data.files, t)
      if (next.files.length === 1) open(next)
      else setDraft(next)
    }
    job.onerror = () => {
      setSelection(undefined)
      setError({ reason: 'readFailed' })
    }
    let active = true
    if (Array.isArray(selection)) job.postMessage({ selected: selection })
    else readMount(selection, session).then(result => {
      if (!active) return
      mounted = result
      job.postMessage({ selected: result.files.map(f => new File([f.text], f.path)) })
    }).catch(() => {
      if (active) {
        setError({ reason: 'mountError' })
        setSelection(undefined)
      }
    })
    return () => { active = false; job.terminate() }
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
    {draft && !paused && <ImportDialog draft={draft} t={t} open={next => {
      if (!next.mount) return open(next)
      setDraft(undefined)
      setSelection(next)
    }} cancel={() => setDraft(undefined)}/>}
    {home && <div className="layout">
      <div className="workspace-main">
        {project && <button disabled={!!selection} className="resume" onClick={() => { setInside(true); setError(undefined) }}>
          {t.resume} {project.name}<ArrowRight size={16}/>
        </button>}
        {!!roots.length && <MountedProjects roots={roots} session={session} revision={revision}
          t={t} busy={!!selection} choose={next => {
            setError(undefined)
            if (next.files.length === 1 && next.environments[0].fileIds.length) setSelection(next)
            else setDraft(next)
          }}/>}
        <Directories roots={roots} t={t} busy={busy || !!selection}
          refresh={() => { refresh(); setRevision(n => n + 1) }}/>
      </div>
      {preferences}
    </div>}
    {project && <div className="project-host" hidden={home}>
      <Suspense fallback={<p role="status">{t.reading}</p>}>
        <ProjectView key={generation} project={project} access={session} active={!paused && !home} isDirty={dirty} dark={dark} t={t} dirty={setDirty} importer={!home && importer}
          heading={editing => <>
            <button aria-label={t.workspace} title={t.workspace} onClick={() => {
              if (editing && dirty && !window.confirm(t.releaseLocal)) return
              setInside(false)
              setError(undefined)
            }}>
              <ArrowLeft size={18}/>
            </button>
            <h1 tabIndex={-1} ref={title} title={project.name}>{project.name}</h1>
          </>}/>
      </Suspense>
      {!home && preferences}
    </div>}
  </div>
}
