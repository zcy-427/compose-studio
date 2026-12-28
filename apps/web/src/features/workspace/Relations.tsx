import { useEffect, useMemo, useRef, useState } from 'react'
import { Database, Network, Plus } from 'lucide-react'
import { connectionError } from '../../../../../packages/compose-core/src/relationRules'
import type { Copy } from '../../app/strings'
import type { Candidate, Connection, Diagram, Location, View } from './analysis'
import type { Environment, PreviewRequest, Project } from './project'
import { privateTarget } from './ServiceForm'
import { checkName, usePreview } from './preview'

type Props = {
  hiddenServices?: Set<string>
  diagram: Diagram; project: Project; env: Environment; t: Copy; selected?: string
  view: View; switchView: (view: View) => void
  initial?: Connection; edit: (connection?: Connection) => void
  locate: (ref: Location) => void; apply: (candidate: Candidate) => void
}

function Editor({ initial, diagram, project, env, t, locate, edit, apply }: Props & { initial: Connection }) {
  const { graph, mounts } = diagram
  const [draft, setDraft] = useState(initial)
  const { action, kind, service, name, type = 'volume', ref } = draft
  const declare = action === 'declare', remove = action === 'remove'
  const shared = (id: string) => project.environments.some(e => e !== env && e.fileIds.includes(id))
  const fallback = privateTarget(project, env)
  const [id, setId] = useState(ref && !shared(ref.fileId) ? ref.fileId : fallback)
  const [filename, setFilename] = useState('compose.' + env.id + '.yaml')
  const file = (key: string) => project.files.find(f => f.id === key)!
  const create = id === 'new'
  const change = (patch: Partial<Connection>) => setDraft({ ...draft, ...patch })
  const targets = kind === 'network' ? graph.networks.filter(n => !n.implicit) :
    kind === 'mount' ? graph.volumes : graph.services
  const invalid = connectionError(graph, mounts, draft)
  const path = filename.trim()
  const error = invalid ? t[invalid] : create ? checkName(project, path, t) : ''
  const needsName = declare || kind !== 'mount' || type === 'volume' || type === 'bind'
  const complete = (declare || service) && (!needsName || name) && (declare || kind !== 'mount' || draft.path)
  const request = useMemo<PreviewRequest | undefined>(() => {
    if (!complete || error || (draft === initial && action === 'update')) return
    return { project, environmentId: env.id, edit: { ...draft, shared: shared(id),
      file: create ? { id: 'local-' + project.files.length, path } : { id, path: file(id).path } } }
  }, [draft, project, env, id, path, error, complete, initial])
  const candidate = usePreview(request)
  const automatic = initial === draft && initial.quick && !create && !shared(id) && id === fallback
  const sent = useRef(false)
  useEffect(() => {
    if (!automatic || !candidate || sent.current) return
    sent.current = true
    apply(candidate)
  }, [automatic, candidate, apply])

  return <form onSubmit={e => {
    e.preventDefault()
    if (candidate && !sent.current) { sent.current = true; apply(candidate) }
  }}>
    <h2>{declare ? (kind === 'network' ? t.newNetwork : t.newVolume) : t[kind]}</h2>
    {declare ? <label>{t.resourceName}
      <input autoFocus value={name} autoComplete="off" onChange={e => change({ name: e.target.value })}/>
    </label> : <>
      <label>{t.service}
        <select value={service} disabled={action !== 'add'} onChange={e => change({ service: e.target.value })}>
          {graph.services.map(s => <option key={s.name}>{s.name}</option>)}
        </select>
      </label>
      {kind === 'mount' && <label>{t.mountType}
        <select value={type} disabled={action !== 'add'} onChange={e => change({
          type: e.target.value as Connection['type'], name: '', readOnly: false
        })}>
          {(['volume', 'bind', 'anonymous', 'tmpfs'] as const).map(k => <option key={k} value={k}>{t[k]}</option>)}
        </select>
      </label>}
      {kind === 'mount' && type === 'bind' ? <label>{t.bindSource}
        <input value={name} readOnly={action !== 'add'} onChange={e => change({ name: e.target.value })}/>
      </label> : needsName && <label>{kind === 'dependency' ? t.linkTarget : kind === 'network' ? t.network : t.volume}
        <select value={name} disabled={action !== 'add'} onChange={e => change({ name: e.target.value })}>
          <option value="" disabled>—</option>
          {targets.map(n => <option key={n.name}>{n.name}</option>)}
        </select>
      </label>}
      {kind === 'dependency' && !remove && <>
        <label>{t.condition}
          <select value={draft.condition ?? 'service_started'} onChange={e => change({ condition: e.target.value })}>
            {['service_started', 'service_healthy', 'service_completed_successfully'].map(c => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={draft.restart ?? false}
          onChange={e => change({ restart: e.target.checked })}/>{t.restartLink} (restart)</label>
        <label className="check"><input type="checkbox" checked={draft.required ?? true}
          onChange={e => change({ required: e.target.checked })}/>{t.requiredLink} (required)</label>
      </>}
      {kind === 'mount' && <>
        <label>{t.containerPath}
          <input value={draft.path ?? ''} placeholder="/data" readOnly={remove}
            onChange={e => change({ path: e.target.value })}/>
        </label>
        {!remove && <label className="check"><input type="checkbox" checked={draft.readOnly ?? false}
          onChange={e => change({ readOnly: e.target.checked })}/>{t.readOnlyMount}</label>}
      </>}
    </>}
    {ref && <div className="origins">{t.origin}
      <button type="button" onClick={() => locate(ref)}>{file(ref.fileId).path}:{ref.line}:{ref.column}</button>
    </div>}
    <label>{t.destination}
      <select value={id} onChange={e => { change({ quick: false }); setId(e.target.value) }}>
        {[...new Set([fallback, ...env.fileIds])].map(k => <option key={k} value={k}>
          {k === 'new' ? t.newLayer : (shared(k) ? t.sharedFile : t.only) + ' · ' + file(k).path}
        </option>)}
      </select>
    </label>
    {create && <label>{t.overlayName}<input value={filename} onChange={e => setFilename(e.target.value)}/></label>}
    {remove && <p>{t.keepData}</p>}
    <div role="status" className="property-feedback">
      {error ? <span className="warning">{error}</span> : candidate === null ?
        <span className="warning">{t.codeOnly} · {t.unsafe}</span> : request && !candidate ? t.checking :
        candidate && t.impact + ' · ' + envNames(candidate)}
    </div>
    <div className="service-actions">
      {action === 'update' && <button className="warning" type="button" onClick={() => change({ action: 'remove' })}>{t.disconnect}</button>}
      <button type="button" onClick={() => edit()}>{t.cancel}</button>
      <button className="primary" disabled={!candidate} type="submit">
        {remove ? t.disconnect : create ? t.createApply : declare ? t.declare : action === 'add' ? t.connect : t.apply}
      </button>
    </div>
  </form>

  function envNames(result: Candidate) {
    return project.environments.filter(e => result.affected.includes(e.id)).map(e => e.name).join(', ')
  }
}

export function Relations(props: Props) {
  const { diagram: { graph, links, warnings, mounts }, view, selected, initial, edit, t, locate } = props
  const visible = graph.services.filter(s => !props.hiddenServices?.has(s.name))
  const current = visible.find(s => 'service:' + s.name === selected) ?? visible[0]
  const declare = (kind: 'network' | 'mount') => edit({ kind, action: 'declare', name: '', service: '' })
  const add = (kind: Connection['kind']) => edit({ kind, action: 'add', name: '', service: current.name })
  const risks = warnings.filter(w => w.code === 'DEPENDENCY_CYCLE' || w.code === 'NO_SHARED_NETWORK')
  const deps = links.filter(l => l.kind === 'dependency')
  return <div className="properties relations" role="region" aria-label={t.relations}>
    {initial ? <Editor {...props} initial={initial}/> : <>
      <div className="field-options">
        {(['overview', 'networkView', 'mountView'] as const).map(k =>
          <button key={k} aria-pressed={view === k} onClick={() => props.switchView(k)}>{t[k]}</button>)}
      </div>
      <div className="resource-tools">
        <button onClick={() => declare('network')}><Network size={16}/>{t.newNetwork}</button>
        <button onClick={() => declare('mount')}><Database size={16}/>{t.newVolume}</button>
      </div>
      {view !== 'mountView' && risks.map((w, i) => <button key={i} className="warning risk" onClick={() => locate(w.ref)}>
        {w.cycle ? t.cycle + ' · ' + w.cycle.join(' → ') : t.noShared + ' · ' + w.service + ' → ' + w.target}
      </button>)}
      {view === 'overview' && <>
        <h3>{t.dependency}<button disabled={!current} onClick={() => add('dependency')}><Plus size={15}/>{t.connect}</button></h3>
        {!deps.length && <p>{t.noLinks}</p>}
        {deps.map((link, i) => <button key={i} className="relation-row" onClick={() => link.edit ? edit(link.edit) : locate(link.ref)}>
          <bdi>{link.from.slice(8)} → {link.to.slice(8)}</bdi><small>{link.label}</small>
        </button>)}
      </>}
      {view !== 'mountView' && <>
        <h3>{t.network}<button disabled={!current || !graph.networks.some(n => !n.implicit)}
          onClick={() => add('network')}><Plus size={15}/>{t.join}</button></h3>
        {graph.networks.map(n => <div key={n.name} className="members">
          <bdi>{n.name}{n.implicit && ' · ' + t.implicit}</bdi>
          <div>{graph.memberships.filter(m => m.network === n.name && !props.hiddenServices?.has(m.service)).map((m, i) =>
            <button key={i} className={m.state === 'source-inactive' ? 'inactive' : ''} onClick={() => m.implicit ? locate(m.ref) :
              edit({ kind: 'network', action: 'remove', service: m.service, name: m.network, ref: m.ref })}>
              {m.service}
            </button>)}</div>
        </div>)}
      </>}
      {view !== 'networkView' && <>
        <h3>{t.mount}<button disabled={!current} onClick={() => add('mount')}><Plus size={15}/>{t.mount}</button></h3>
        {mounts.filter(m => !props.hiddenServices?.has(m.service) && (view === 'mountView' || m.type === 'volume')).map((m, i) =>
          <button key={i} className={graph.services.some(s => s.name === m.service && !s.enabled) ? 'relation-row inactive' : 'relation-row'} onClick={() => m.standalone || m.duplicate ? locate(m.ref) :
            edit({ kind: 'mount', action: 'update', service: m.service, name: m.name, type: m.type,
              ref: m.ref, path: m.path, previous: m.path, readOnly: m.readOnly })}>
            <span>{m.service} · {t[m.type]} {m.name} → {m.path}
              {m.duplicate && <span className="warning"> · {t.duplicateTarget}</span>}</span>
            <small>{m.readOnly ? 'RO' : 'RW'}</small>
          </button>)}
      </>}
    </>}
  </div>
}
