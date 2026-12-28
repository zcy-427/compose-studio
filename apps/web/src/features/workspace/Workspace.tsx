import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, FilePlus2, Files, FolderOpen } from 'lucide-react'
import type { Copy } from '../../app/strings'
import { blank, propose, sample, unassigned, type Project, type Environment,
  type ImportError, type ImportResult, type Summary } from './project'
import { ImportDialog } from './ImportDialog'
import './workspace.css'

const worker = () => new Worker(new URL('../../workers/project.worker.ts', import.meta.url), { type: 'module' })

export function Workspace({ t, directories, preferences, paused }: {
  t: Copy; directories: ReactNode; preferences: ReactNode; paused: boolean
}) {
  const [project, setProject] = useState<Project>()
  const [home, setHome] = useState(true)
  const [draft, setDraft] = useState<Project>()
  const [error, setError] = useState<ImportError>()
  const [selection, setSelection] = useState<File[]>()
  const [dropping, setDropping] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const [generation, setGeneration] = useState(0)

  function open(next: Project) {
    setGeneration(n => n + 1)
    setProject(next)
    setDraft(undefined)
    setError(undefined)
    setHome(false)
    requestAnimationFrame(() => title.current?.focus())
  }

  useEffect(() => {
    if (!selection) return
    setError(undefined)
    const job = worker()
    job.onmessage = ({ data }: MessageEvent<ImportResult>) => {
      setSelection(undefined)
      if ('reason' in data) return setError(data)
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
  }, [selection, t])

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

  return <div hidden={paused}>
    <div className="workspace-title">
      <div>
        {!home && <button className="back" onClick={() => { setHome(true); setError(undefined) }}>
          <ArrowLeft size={16}/>{t.workspace}
        </button>}
        <h1 tabIndex={-1} ref={title}>{home ? t.workspace : project?.name}</h1>
      </div>
      <div className="workspace-actions">
        {home && <>
          <button disabled={!!selection} onClick={() => open(blank(t))}><FilePlus2 size={17}/>{t.create}</button>
          <button disabled={!!selection} onClick={() => open(sample(t))}><Files size={17}/>{t.example}</button>
        </>}
        <button className="primary" disabled={!!selection} onClick={() => picker.current!.click()}>
          <FolderOpen size={17}/>{selection ? t.reading : t.importFiles}
        </button>
        <input hidden type="file" multiple accept=".yaml,.yml" ref={picker} onChange={e => {
          const picked = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (picked.length) setSelection(picked)
        }}/>
      </div>
    </div>
    {error && <p role="alert" className="warning import-error">{error.path && <bdi>{error.path} · </bdi>}{t[error.reason]}</p>}
    {dropping && <div className="drop-target">{t.drop}</div>}
    {draft && !paused && <ImportDialog draft={draft} t={t} open={open} cancel={() => setDraft(undefined)}/>}
    <div className="layout">
      <div className="workspace-main">
        {home && <>
          {project && <button className="resume" onClick={() => { setHome(false); setError(undefined) }}>
            {t.resume} {project.name}<ArrowRight size={16}/>
          </button>}
          {directories}
        </>}
        {project && <div hidden={home}><ProjectView key={generation} project={project} t={t}/></div>}
      </div>
      {preferences}
    </div>
  </div>
}

function ProjectView({ project, t }: { project: Project; t: Copy }) {
  const { files, environments } = project
  const [env, setEnv] = useState(environments[0])
  const [active, setActive] = useState(env.fileIds[0])
  const current = files.find(f => f.id === active)!
  const unused = unassigned(project)
  const others = files.filter(f => !env.fileIds.includes(f.id) && !unused.includes(f))

  function list(label: string, ids: string[], ordered = false) {
    return ids.length > 0 && <div className="file-list" role="group" aria-label={label}>
      <h3>{label}</h3>
      {ids.map((id, i) => <button key={id} aria-current={active === id} onClick={() => setActive(id)}>
        {ordered && <span aria-hidden>{i + 1}</span>}<bdi>{files.find(f => f.id === id)!.path}</bdi>
      </button>)}
    </div>
  }

  return <section>
    <div className="row project-tools">
      <select aria-label={t.environment} value={env.id} onChange={e => {
        const next = environments.find(group => group.id === e.target.value)!
        setEnv(next)
        setActive(next.fileIds[0])
      }}>
        {environments.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
      <p>{t.temporary}</p>
    </div>
    <div className="project-files">
      <div>
        {list(t.layers, env.fileIds, true)}
        {list(t.other, others.map(f => f.id))}
        {list(t.unassigned, unused.map(f => f.id))}
      </div>
      <div className="source">
        <h3>{t.source} · <bdi>{current.path}</bdi></h3>
        <pre tabIndex={0} aria-label={t.source}>{current.text}</pre>
      </div>
    </div>
    <ServiceSummary key={env.id} files={files} environment={env} t={t}/>
  </section>
}

function ServiceSummary({ files, environment, t }: { files: Project['files']; environment: Environment; t: Copy }) {
  const [summary, setSummary] = useState<Summary>()
  useEffect(() => {
    const job = worker()
    job.onmessage = ({ data }: MessageEvent<Summary>) => setSummary(data)
    job.onerror = () => setSummary({ failed: true })
    job.postMessage({ files: files.filter(f => environment.fileIds.includes(f.id)), environment })
    return () => job.terminate()
  }, [files, environment])
  const issue = summary?.issue
  const path = files.find(f => f.id === issue?.fileId)?.path
  return <div role="status" className="services">
    {!summary && t.evaluating}
    {summary?.services && <p>{t.services} · {summary.services.join(', ') || t.noServices}</p>}
    {summary && !summary.services && <p className="warning">{t.failed}</p>}
    {issue && <p className="warning">{path && <bdi>{path}{issue.line && `:${issue.line}:${issue.column}`} · </bdi>}{t[issue.code]}</p>}
  </div>
}
