import { useMemo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Braces, Shield, AlertTriangle, Plus, History, Undo2, Redo2, CodeXml, Columns2, FileCode2, PanelLeftClose, PanelLeftOpen, Workflow } from 'lucide-react'
import type { Copy } from '../../app/strings'
import { SourceEditor, type Cursor } from '../source/SourceEditor'
import type { XYPosition } from '@xyflow/react'
import { AddService, privateTarget } from './ServiceForm'
import { Canvas, serviceDrag } from '../topology/Canvas'
import { projectWorker, unassigned, type Environment, type Project } from './project'
import { atSource, type Analysis, type Diagram, type Item, type Range, type Connection, type View } from './analysis'
import { Relations } from './Relations'
import { Properties } from './Properties'
import { start, snapshot, applyProperty, changeLayout, typeCode, type Layout } from './history'
import { ExportPanel } from './ExportPanel'
import { Problems, useProblems } from './Problems'
import { Variables } from './Variables'
import { withSession, type Session } from './sessionValues'
import { defaults, Protection, useProtection } from './Protection'
import { Refactor } from './Refactor'
import { replaceFiles } from './history'
import { useDraft, type Channel } from './drafts'
import { useEditLease } from './EditLease'
import { ConflictPanel } from './ConflictPanel'
import type { Session as Access } from '../../storage/api'
import './editor.css'

type Props = {
  project: Project; dark: boolean; t: Copy; dirty: (value: boolean) => void
  heading: (editing: boolean) => ReactNode; importer: ReactNode
}
const modes = { canvas: Workflow, split: Columns2, code: CodeXml }
type Mode = keyof typeof modes
const narrow = () => window.matchMedia('(max-width: 760px)').matches

const none: string[] = []

function useAnalysis(files: Project['files'], common: Project['common'], environment: Environment, profiles: string[], baseline?: Project) {
  const [state, setState] = useState<{
    files: Project['files']; environment: Environment; profiles: string[]; result: Analysis; previous?: Diagram
  }>()
  useEffect(() => {
    let job: Worker | undefined
    let active = true
    function accept(result: Analysis, fallback?: Diagram) {
      if (!active) return
      setState(old => ({ files, environment, profiles, result, previous: result.diagram ??
        (environment === old?.environment ? old.previous : undefined) ?? fallback }))
    }
    const timer = window.setTimeout(() => {
      job = projectWorker()
      job.onmessage = ({ data }: MessageEvent<Analysis>) => {
        accept(data)
        // After reopening broken text there is no in-memory diagram. Show
        // the disk baseline as a stale reference, never as the edit target.
        if (data.diagram || !baseline || !active) return
        job = projectWorker()
        job.onmessage = e => accept(data, e.data.diagram)
        job.postMessage({ files: baseline.files.filter(f => environment.fileIds.includes(f.id)), environment, profiles })
      }
      job.onerror = () => accept({ failed: true })
      job.postMessage({ common, files: files.filter(f => environment.fileIds.includes(f.id)), environment, profiles })
    }, 120)
    return () => { active = false; window.clearTimeout(timer); job?.terminate() }
  }, [files, common, environment, profiles, baseline])
  if (state?.environment !== environment) return {}
  return { result: state.files === files && state.profiles === profiles ? state.result : undefined, diagram: state.previous }
}

export default function ProjectView({ access, active, isDirty, ...props }: Props & {
  access: Access; active: boolean; isDirty: boolean
}) {
  const lease = useEditLease(props.project, access, active, isDirty, props.t)
  return <Editor key={lease.version} {...props} project={lease.project} readOnly={lease.readOnly} bar={lease.bar} channel={lease.channel}/>
}

function Editor({ project: initialProject, dark, t, dirty, heading, importer, readOnly, bar, channel }: Props & {
  readOnly: boolean; bar: (feedback: ReactNode, save?: ReactNode) => ReactNode; channel?: Channel
}) {
  const [project, setProject] = useState(initialProject)
  const [history, setHistory] = useState(() => start(channel?.working ?? project))
  const [group, setGroup] = useState<{ names: string[]; copy: boolean }>()
  const [adding, setAdding] = useState<{ position?: XYPosition }>()
  const [showHistory, setShowHistory] = useState(false)
  const [anchors, setAnchors] = useState<Layout>(project.restored?.layout ?? {})
  const [enabled, setEnabled] = useState<Record<string, string[]>>(project.restored?.enabled ?? {})
  const [showInactive, setShowInactive] = useState(false)
  const [scopeOpen, setScopeOpen] = useState(false)
  const { project: draft, positions } = snapshot(history)
  const { files } = draft
  const [showProtection, setShowProtection] = useState(false)
  const [session, setSession] = useState<Session>(project.restored?.session ?? {})
  const [showVariables, setShowVariables] = useState(false)
  const scopes = useMemo(() => withSession(draft, session).environments, [draft.environments, session])
  const working = useMemo(() => ({ ...draft, common: session.common, environments: scopes }), [draft, scopes, session])
  const protection = useProtection(project, working)
  const environments = useMemo(() => working.environments.map(e =>
    ({ ...e, name: protection.policies[e.id].name })), [working.environments, protection.policies])
  const named = useMemo(() => ({ ...working, environments }), [working, environments])
  const [envId, setEnvId] = useState(environments[0].id)
  const env = environments.find(e => e.id === envId)!
  const [showExport, setShowExport] = useState(false)
  const [showProblems, setShowProblems] = useState(false)
  const diagnostics = useProblems(named, envId, enabled, protection.policies)
  const errors = diagnostics.problems.filter(p => p.level === 'problemError').length
  const uncertain = diagnostics.problems.some(p => p.level === 'unverified')
  const [active, setActive] = useState(env.fileIds[0])
  const [mode, setMode] = useState<Mode>(() => narrow() ? 'canvas' : 'split')
  const [sidebar, setSidebar] = useState(() => !narrow())
  const [tab, setTab] = useState<'source' | 'properties' | 'merged' | 'relations'>('source')
  const [view, setView] = useState<View>('overview')
  const [relation, setRelation] = useState<Connection>()
  const [cursor, setCursor] = useState<Cursor>()
  const [jump, setJump] = useState<Range>()
  const surface = useRef<HTMLDivElement>(null)
  const [notice, setNotice] = useState(false)
  const [comparing, setComparing] = useState(false)
  const profiles = enabled[envId] ?? none
  const { result, diagram } = useAnalysis(files, working.common, env, profiles,
    channel && channel.working !== project && draft === channel.working ? project : undefined)
  const choices = [...new Set([...(diagram?.graph.services.flatMap(s => s.profiles) ?? []), ...profiles])].sort()
  const inactive = new Set(diagram?.graph.services.filter(s => !s.enabled).map(s => s.name))
  const current = files.find(f => f.id === active)!
  const unused = unassigned(draft)
  const others = files.filter(f => !env.fileIds.includes(f.id) && !unused.includes(f))
  const modified = files.filter((f, i) => f.text !== project.files[i]?.text || project.baseFiles?.[i]?.diskRevision === null)
  const issue = result?.issue
  const path = files.find(f => f.id === issue?.fileId)?.path
  const selected = diagram && cursor?.fileId === active ? atSource(diagram, active, cursor.offset)?.id : undefined
  const stale = !!diagram && !!result && !result.diagram

  const service = result?.diagram?.items.find(item => item.id === selected && item.kind === 'service')
  const destination = privateTarget(draft, env)
  const target = files.find(f => f.id === destination)?.path ?? t.newLayer
  const add = !readOnly && <button className="add-service" aria-label={t.addService} title={t.addService + ' · ' + target}
    disabled={!result?.diagram} draggable={!!result?.diagram} onClick={() => setAdding({})}
    onDragStart={e => {
      e.dataTransfer.setData(serviceDrag, 'service')
      e.dataTransfer.effectAllowed = 'copy'
    }}>
    <Plus size={17}/><span>{t.addService}<small>{target}</small></span>
  </button>
  const settingsChanged = environments.some(({ id }) =>
    JSON.stringify(enabled[id] ?? []) !== JSON.stringify(project.restored?.enabled[id] ?? []) ||
    JSON.stringify(diagnostics.rules[id] ?? {}) !== JSON.stringify(project.restored?.rules[id] ?? {}))
  const saved = useDraft(project, draft, channel, readOnly, t, {
    report: diagnostics.report, policies: protection.policies,
    pending: !protection.pending, failed: protection.failed
  }, setProject)
  useLayoutEffect(() => {
    function save(e: KeyboardEvent) {
      if (!surface.current || surface.current.closest('[hidden]')) return
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      if (e.repeat || document.querySelector('dialog[open]')) return
      if (readOnly) { setNotice(true); return }
      if (project.mount) saved?.save?.()
      else setNotice(true)
    }
    window.addEventListener('keydown', save, true)
    return () => window.removeEventListener('keydown', save, true)
  }, [readOnly, saved?.save, project.mount])
  const sessionOnly = (settingsChanged && !readOnly) || (project.restored ? session !== project.restored.session : !!Object.keys(session).length) ||
    JSON.stringify(protection.policies) !== JSON.stringify(defaults(project)) ||
    positions !== history.initial.positions
  const changed = sessionOnly || (saved ? saved.local : !!modified.length)
  useEffect(() => {
    dirty(changed)
    if (!changed) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, changed])

  function source(id: string, ref?: Range) {
    setActive(id)
    setTab('source')
    setNotice(false)
    if (ref) setJump({ ...ref })
    if (mode === 'canvas') setMode(narrow() ? 'code' : 'split')
    if (narrow()) setSidebar(false)
  }

  function showRelations(change?: Connection) {
    if (!result?.diagram) return
    setRelation(change)
    setTab('relations')
    if (mode === 'canvas') setMode(narrow() ? 'code' : 'split')
    if (narrow()) setSidebar(false)
  }

  function locate(item: Item) {
    if (!result?.diagram) return
    const target = item.origins.find(o => o.key.fileId === active) ?? item.origins.at(-1)!
    source(target.key.fileId, target.key)
  }

  function goToIssue() {
    if (!issue?.fileId) return
    const offset = issue.offset ?? 0
    source(issue.fileId, { fileId: issue.fileId, start: offset, end: offset })
  }

  // On first load there is no safe diagram to navigate. Do not steal the
  // cursor again on every keystroke while the user is repairing the document.
  const initial = useRef<Environment | null>(null)
  function locateSyntax(file: Project['files'][number], line: number, column: number, offset?: number) {
    const next = env.fileIds.includes(file.id) ? env : environments.find(e => e.fileIds.includes(file.id))
    if (next) {
      initial.current = next
      setEnvId(next.id)
    }
    // The instance supplies only one-based coordinates, not source offsets.
    if (offset === undefined) {
      const breaks = /\r\n?|\n/g
      for (let i = 1; i < line; i++) if (!breaks.exec(file.text)) return
      offset = breaks.lastIndex + column - 1
    }
    source(file.id, { fileId: file.id, start: offset, end: offset })
  }

  useEffect(() => {
    if (!result || initial.current === env) return
    initial.current = env
    if (!result.diagram && issue?.fileId) goToIssue()
    else if (!result.diagram) setMode('code')
  }, [result, env])

  function toCanvas() {
    setMode('canvas')
    if (narrow()) setSidebar(false)
    requestAnimationFrame(() => {
      const root = surface.current
      const node = root?.querySelector<HTMLButtonElement>('.resource[aria-pressed=true]:enabled')
        ?? root?.querySelector<HTMLButtonElement>('.resource:enabled')
      if (node) node.focus()
      else root?.focus()
    })
  }

  function list(label: string, rows: Project['files'], ordered = false) {
    return rows.length > 0 && <div className="file-list" role="group" aria-label={label}>
      <h3>{label}</h3>
      {rows.map((file, i) => <button key={file.id} aria-current={tab !== 'merged' && active === file.id}
        onClick={() => source(file.id)}>
        {ordered && <span aria-hidden>{i + 1}</span>}<bdi>{file.path}</bdi>
        {modified.includes(file) && <i title={t.changed} aria-label={t.changed}/>}
      </button>)}
    </div>
  }

  function travel(index: number, locateStep = false) {
    if (readOnly || index < 0 || index > history.steps.length) return
    const undo = index < history.index
    const steps = history.steps.slice(Math.min(index, history.index), Math.max(index, history.index))
    const affected = new Set(steps.flatMap(s => [s.env, ...s.affected]))
    const names = environments.filter(e => affected.has(e.id)).map(e => e.name)
    if ([...affected].some(id => id !== env.id) && !window.confirm(t.across + '\n' + names.join(', '))) return
    const before = undo && (!locateStep || index === 0)
    const step = history.steps[before ? index : index - 1]
    setHistory({ ...history, index })
    if (!step) return
    setEnvId(step.env)
    if (step.state.project === snapshot(history).project && step.env === envId) return
    const ref = before ? step.before : step.after
    source(ref.fileId, ref)
    if (step.kind === 'moveNode') setMode('split')
  }

  const relations = !readOnly && tab === 'relations' && result?.diagram
  const missing = result?.diagram?.warnings.filter(w => w.code === 'INACTIVE_DEPENDENCY' || w.code === 'MISSING_SERVICE')
  const cycle = result?.diagram?.warnings.find(w => w.code === 'DEPENDENCY_CYCLE')
  const visibleMerged = tab === 'merged' && !!result?.rows
  const properties = !readOnly && tab === 'properties' && service
  return <div className="editor" tabIndex={-1} ref={surface}
    onKeyDownCapture={e => {
      if (adding || (e.target as Element).closest('dialog')) return
      if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[zy]$/i.test(e.key)) {
        // Keep native editing inside a not-yet-applied property input.
        if ((e.target as Element).closest('.properties input, .canvas-tools input')) return
        e.preventDefault()
        e.stopPropagation()
        travel(history.index + (e.shiftKey || e.key.toLowerCase() === 'y' ? 1 : -1))
        return
      }
      if (e.key === 'Escape' && scopeOpen) { setScopeOpen(false); return }
      if (e.key === 'Escape' && (e.target as Element).closest('.canvas-tools')) return
      if (e.key === 'Escape' && narrow() && sidebar) { setSidebar(false); return }
      if (e.key === 'F6' || (e.key === 'Escape' && mode !== 'canvas')) {
        e.preventDefault()
        e.stopPropagation()
        if (mode !== 'canvas') toCanvas()
        else if (result?.diagram && selected) locate(result.diagram.items.find(i => i.id === selected)!)
        else setMode('code')
      }
    }}>
    <div className="editor-bar">
      <div className="project-name">{heading(!!project.mount && !readOnly)}</div>
      <button className="toggle-files" aria-expanded={sidebar} title={sidebar ? t.hideFiles : t.showFiles}
        aria-label={sidebar ? t.hideFiles : t.showFiles} onClick={() => setSidebar(!sidebar)}>
        {sidebar ? <PanelLeftClose size={18}/> : <PanelLeftOpen size={18}/>}
      </button>
      <select aria-label={t.environment} value={env.id} onChange={e => {
        const next = environments.find(group => group.id === e.target.value)!
        setScopeOpen(false)
        setView('overview')
        setEnvId(next.id)
        setActive(next.fileIds[0])
        setTab('source')
        if (active !== next.fileIds[0]) setCursor(undefined)
      }}>
        {environments.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
      {!!choices.length && <div className="profile-scope" onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) setScopeOpen(false)
      }}>
        <button aria-label={t.scope} aria-expanded={scopeOpen} onClick={() => setScopeOpen(!scopeOpen)}>
          {t.profiles} · {profiles.length}
        </button>
        {scopeOpen && <div className="tool-menu" role="group" aria-label={t.scope} tabIndex={-1}>
          {choices.map(name => <label key={name}>
            <input type="checkbox" checked={profiles.includes(name)} onChange={e => {
              const next = e.target.checked ? [...profiles, name] : profiles.filter(p => p !== name)
              setEnabled({ ...enabled, [envId]: next })
            }}/><bdi>{name}</bdi>
          </label>)}
          <label><input type="checkbox" checked={showInactive}
            onChange={e => setShowInactive(e.target.checked)}/>{t.showInactive}</label>
        </div>}
      </div>}
      {!readOnly && <div className="history-tools">
        {!sidebar && add}
        <button title={t.protection} aria-label={t.protection} onClick={() => setShowProtection(true)}
          className={protection.pending?.length ? 'warning' : ''}>
          <Shield size={17}/>{!!protection.pending?.length && <span style={{ lineHeight: '17px' }}>{protection.pending.length}</span>}
        </button>
        <button aria-label={t.undo} title={t.undo + ' (Ctrl+Z)'} disabled={!history.index}
          onClick={() => travel(history.index - 1)}><Undo2 size={17}/></button>
        <button aria-label={t.redo} title={t.redo + ' (Ctrl+Y)'} disabled={history.index === history.steps.length}
          onClick={() => travel(history.index + 1)}><Redo2 size={17}/></button>
        <button aria-label={t.history} title={t.history} aria-expanded={showHistory}
          onClick={() => setShowHistory(!showHistory)}><History size={17}/></button>
      </div>}
      <div className="modes">
        {(Object.keys(modes) as Mode[]).map(key => {
          const Icon = modes[key]
          return <button key={key} aria-label={t[key]} aria-pressed={mode === key}
            title={key === 'canvas' ? t.toCanvas + ' (Esc)' : t[key]} onClick={() => setMode(key)}>
            <Icon size={16}/><span>{t[key]}</span>
          </button>
        })}
      </div>
      <div className="editor-import">
        {importer}<button aria-label={t.exportTitle} onClick={() => setShowExport(true)}>{t.exportTitle}</button>
      </div>
    </div>
    {bar(saved && (saved.message || sessionOnly || saved.omitted) ? <>
      <span className={saved.warning ? 'warning' : undefined}>{saved.message}</span>
      {saved.syntax && <span className="syntax-links">{saved.syntax.map(({ fileId, line, column, offset }) => {
        const file = files.find(f => f.id === fileId)
        return file && <button key={fileId} title={t.locateProblem} onClick={() => locateSyntax(file, line, column, offset)}>
          <bdi>{file.path}:{line}:{column}</bdi>
        </button>
      })}</span>}
      {saved.file && <bdi> · {saved.file}</bdi>}
      {saved.compare && <button onClick={() => setComparing(true)}>{t.compareFiles}</button>}
      {saved.retry && <button onClick={saved.retry}>{t.retryDraft}</button>}
      {saved.omitted && <span className="warning"> · {t.draftOmitted} <bdi>{saved.omitted}</bdi></span>}
      {sessionOnly && <span className="warning">{saved.message && ' · '}{t.draftSession}</span>}
    </> : null, <button onClick={saved?.save} disabled={!saved?.save} title="Ctrl + S">{t.saveProject}</button>)}
    {comparing && channel && !readOnly && <ConflictPanel t={t} channel={channel} disk={project} working={draft}
      close={() => setComparing(false)} apply={async (baseline, next, resolution) => {
        if (!saved?.resolve) throw Error(t.compareAgain)
        await saved.resolve(baseline, next, resolution)
        // Old undo entries refer to the pre-comparison disk and may contain deleted files.
        setHistory({ initial: { project: next, positions }, steps: [], index: 0 })
        if (!next.files.some(f => f.id === active)) source(next.environments.find(e => e.id === envId)!.fileIds[0])
        setComparing(false)
      }}/>}
    <div className="panes" data-mode={mode}>
      {sidebar && <nav className="file-tree">
        {add}
        {list(t.layers, env.fileIds.map(id => files.find(f => f.id === id)!), true)}
        {list(t.other, others)}
        {list(t.unassigned, unused)}
      </nav>}
      <div className="canvas-pane" aria-label={t.canvas} role="region" inert={mode === 'code'} aria-hidden={mode === 'code'}>
        {diagram ? <Canvas readOnly={readOnly} refactor={(names, copy) => setGroup({ names, copy })} add={position => setAdding({ position })} diagram={diagram} selected={selected} locate={locate} disabled={!result?.diagram}
          view={relations ? view : 'overview'} connect={showRelations} edge={link =>
            !readOnly && link.edit ? showRelations(link.edit) : source(link.ref.fileId, link.ref)}
          positions={positions} anchors={anchors} remember={setAnchors} showInactive={showInactive}
          move={(kind, items, patch) => {
            setHistory(h => changeLayout(h, env.id, kind, items, patch))
            surface.current?.focus()
          }}
          t={t} visible={mode !== 'code'}/> : <p className="canvas-message">{result ? t.failed : t.evaluating}</p>}
        {stale && <div className="stale"><AlertTriangle size={16}/>{t.stale}</div>}
      </div>
      <div className="code-pane" role="region" aria-label={t.code} inert={mode === 'canvas'} aria-hidden={mode === 'canvas'}>
        <div className="tabs">
          <button aria-pressed={!visibleMerged && !properties && !relations} title={current.path} onClick={() => setTab('source')}>
            <FileCode2 size={16}/><bdi>{current.path}</bdi>
            {modified.includes(current) && <i title={t.changed} aria-label={t.changed}/>}
          </button>
          {!readOnly && <><button aria-pressed={!!properties} disabled={!service} onClick={() => setTab('properties')}>{t.properties}</button>
          <button aria-pressed={!!relations} disabled={!result?.diagram} onClick={() => showRelations()}>{t.relations}</button></>}
          <button aria-pressed={visibleMerged} disabled={!result?.rows} onClick={() => setTab('merged')}>{t.merged}</button>
        </div>
        <div className="code-body" hidden={visibleMerged || !!properties || !!relations}>
          <SourceEditor readOnly={readOnly} file={current} dark={dark} jump={jump} focus={mode === 'code' && !visibleMerged && !properties && !relations}
            select={setCursor} change={(id, text, before, after) => {
              if (readOnly) return
              const time = performance.now()
              setHistory(h => typeCode(h, env.id, id, text, before, after, time))
              setNotice(false)
            }}/>
        </div>
        {relations && <Relations diagram={relations} hiddenServices={showInactive ? undefined : inactive} t={t} project={named} env={env} selected={selected}
          view={view} switchView={setView} initial={relation} edit={setRelation}
          locate={ref => source(ref.fileId, ref)} apply={candidate => {
            const offset = active === cursor?.fileId ? cursor.offset : 0
            const before = relation?.ref ?? { fileId: active, start: offset, end: offset }
            setHistory(h => applyProperty(h, env.id, before, candidate, undefined, true))
            source(candidate.file.id, candidate.range)
          }}/>}
        {properties && <Properties names={result?.services ?? []} key={properties.id} item={properties} project={named} env={env} t={t}
          locate={ref => source(ref.fileId, ref)} apply={(before, candidate, rename) => {
            setHistory(h => applyProperty(h, env.id, before, candidate, rename ? { previous: properties.name, name: rename } : undefined))
            source(candidate.file.id, candidate.range)
          }}/>}
        {visibleMerged && <div className="merged" role="region" aria-label={t.readonly}>
          <p>{t.readonly} · {t.editSource}</p>
          {result.rows!.map(({ key, value, depth, origin }, i) =>
            <button key={i} style={{ paddingLeft: 14 + depth * 16 }}
              title={t.editSource + ' · ' + files.find(f => f.id === origin.fileId)?.path + ':' + origin.line}
              onClick={() => source(origin.fileId, origin)}>
              <span>{key}</span> {value}
            </button>)}
        </div>}
      </div>
    </div>
    {showExport && <ExportPanel t={t} project={named} env={envId} enabled={enabled} blocked={protection.blocked}
      policies={protection.policies} rules={diagnostics.rules} anchors={anchors} positions={positions}
      close={() => setShowExport(false)} review={() => { setShowExport(false); setShowProtection(true) }}/>}
    {showProblems && <Problems readOnly={readOnly} t={t} state={diagnostics} env={envId} project={named}
      close={() => setShowProblems(false)} locate={(id, ref) => {
        setShowProblems(false)
        setEnvId(id)
        source(ref.fileId, ref)
      }} apply={(id, candidate) => {
        setShowProblems(false)
        setEnvId(id)
        setHistory(h => applyProperty(h, id, candidate.range, candidate))
        source(candidate.file.id, candidate.range)
      }}/>}
    {!readOnly && showVariables && <Variables t={t} env={env.id} session={session} update={setSession} project={named}
      locate={ref => { setShowVariables(false); source(ref.fileId, ref) }} close={() => setShowVariables(false)}
      edit={next => setHistory(h => replaceFiles(h, env.id, next, t.variables, undefined, 'variables'))}/>}
    {showProtection && <Protection readOnly={readOnly} state={protection} t={t} close={() => setShowProtection(false)}
      discard={next => setHistory(h => replaceFiles(h, env.id, next, t.discardChanges, undefined, 'discardChanges'))}/>}
    {!readOnly && group && result?.diagram && <Refactor project={named} env={env} initial={group} t={t} diagram={result.diagram}
      close={() => setGroup(undefined)} apply={(plan, renamed) => {
        setHistory(h => replaceFiles(h, env.id, plan.files, t.refactor, renamed))
        setGroup(undefined)
        source(plan.files.find(f => plan.changed.includes(f.path))!.id)
      }}/>}
    {!readOnly && adding && <AddService t={t} env={env} project={named} names={result?.services ?? []}
      cancel={() => setAdding(undefined)} create={(name, candidate) => {
        const before = { fileId: active, start: cursor?.fileId === active ? cursor.offset : 0, end: cursor?.fileId === active ? cursor.offset : 0 }
        setHistory(h => applyProperty(h, env.id, before, candidate, { name, position: adding.position }))
        setAdding(undefined)
        source(candidate.file.id, candidate.range)
        if (adding.position && mode === 'canvas') setMode('canvas')
        else if (!narrow() && !adding.position) setMode('split')
      }}/>}
    {!readOnly && showHistory && <div className="history" role="region" aria-label={t.history}>
      <button aria-current={history.index === 0} onClick={() => travel(0)}>0 · {t.initial}</button>
      {history.steps.map((step, i) => <button key={i} aria-current={history.index === i + 1}
        onClick={() => travel(i + 1, true)}>
        {i + 1} · {t[step.kind]} · {step.name} · {environments.find(e => e.id === step.env)!.name}
      </button>)}
    </div>}
    <div className="editor-status" role="status">
      <button className={errors || uncertain ? 'warning' : ''} aria-label={t.problems} onClick={() => setShowProblems(true)}>
        {t.problems}{errors > 0 && ' · ' + errors}{uncertain && ' · ' + t.unverified}
        {!diagnostics.report || diagnostics.report.pending ? ' …' : diagnostics.report.failed ? ' · ' + t.failed : ''}
      </button>
      {issue ? <button className="warning" title={t.locateProblem} disabled={!path} onClick={goToIssue}>
        <AlertTriangle size={15}/>{path && <bdi>{path}{issue.line && `:${issue.line}:${issue.column}`}</bdi>}{t[issue.code]}
      </button> : <span>{!result ? t.evaluating : result.services ?
        t.services + ' · ' + (result.services.join(', ') || t.noServices) : t.failed}</span>}
      {missing?.map((w, i) => <button key={'dep' + i} className="warning" onClick={() => source(w.ref.fileId, w.ref)}>
        <AlertTriangle size={15}/>{w.code === 'INACTIVE_DEPENDENCY' ? t.inactiveDependency : t.missingDependency} · {w.service} → {w.target}
      </button>)}
      {result?.diagram?.conflicts.map(({ facts, ref }, i) => <button key={'port' + i} className="warning"
        onClick={() => source(ref.fileId, ref)} title={facts.services.join(', ')}>
        <AlertTriangle size={15}/>{t.portConflict} · {facts.published}/{facts.protocol}
      </button>)}
      {cycle && !readOnly && <button className="warning" onClick={() => { setView('overview'); showRelations() }}>
        <AlertTriangle size={15}/>{t.cycle}
      </button>}
      {stale && mode === 'code' && <span className="warning">{t.stale}</span>}
      {cursor?.fileId === active && !visibleMerged && !properties && !relations && <span aria-label={t.location}>{cursor.line}:{cursor.column}</span>}
      {!readOnly && <button aria-label={t.variables} onClick={() => setShowVariables(true)}><Braces size={15}/>{t.variables}</button>}
      {project.mount && readOnly && notice && <span className="warning">
        {project.mount.mode === 'RO' ? t.saveReadOnly : t.leaseUnknown}
      </span>}
      {project.mount ? <span>{[project.mount.rootName, project.mount.relativePath].filter(Boolean).join(' / ')}
        {' · '}{t.mountMode}: {t[project.mount.mode]}</span> : <span>{notice ? t.temporaryEdit : t.temporary}</span>}
    </div>
  </div>
}
