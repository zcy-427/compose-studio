import { useEffect, useMemo, useState } from 'react'
import type { Batch, Refactor as Action } from '../../../../../packages/compose-core/src/index'
import type { Copy } from '../../app/strings'
import type { Plan, Reply, Request } from '../../workers/refactor.worker'
import type { Diagram } from './analysis'
import type { Environment, Project } from './project'
import { Panel } from './Panel'

const modes = { rename: 'renameGroup', copy: 'duplicateGroup', delete: 'deleteGroup', batch: 'batch' } as const
const fields = ['restart', 'cpus', 'mem_limit', 'profiles', 'network', 'environment', 'labels'] as const

export function Refactor({ t, project, env, diagram, initial, close, apply }: {
  t: Copy; project: Project; env: Environment; diagram: Diagram; initial: { names: string[]; copy: boolean }
  close: () => void; apply: (plan: Plan, renamed?: [string, string]) => void
}) {
  const [kind, setKind] = useState<Action['kind']>(initial.copy ? 'copy' : initial.names.length > 1 ? 'batch' : 'rename')
  const [names, setNames] = useState(initial.names)
  const [skip, setSkip] = useState<string[]>([])
  const [value, setValue] = useState('')
  const [key, setKey] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [field, setField] = useState<Batch['field']>('restart')
  const [volumes, setVolumes] = useState<'independent' | 'reuse' | 'omit'>('independent')
  const [reply, setReply] = useState<{ request: Request; result: Reply }>()
  const [review, setReview] = useState<Request>()
  const items = diagram.items.filter(i => i.kind === 'service' && names.includes(i.name))
  const values = new Set(items.map(i => i.settings?.find(s => s.key === field)?.value || '—'))
  const networks = diagram.graph.networks.filter(n => !n.implicit)
  const memberships = diagram.graph.memberships.filter(m => names.includes(m.service))
  const keyed = field === 'environment' || field === 'labels'
  const request = useMemo<Request>(() => ({
    project, environmentId: env.id, names, selected: names.filter(n => !skip.includes(n)),
    action: kind === 'batch' ? { kind, field, value, key, overwrite } : kind === 'copy' ? { kind, volumes } :
      kind === 'rename' ? { kind, value } : { kind }
  }), [project, env, names, skip, kind, field, value, key, overwrite, volumes])
  useEffect(() => {
    let job: Worker | undefined
    const timer = setTimeout(() => {
      job = new Worker(new URL('../../workers/refactor.worker.ts', import.meta.url), { type: 'module' })
      job.onmessage = e => setReply({ request, result: e.data })
      job.onerror = () => setReply({ request, result: { safe: [] } })
      job.postMessage(request)
    }, 130)
    return () => { clearTimeout(timer); job?.terminate() }
  }, [request])
  const result = reply?.request === request ? reply.result : undefined
  const plan = result?.plan
  const needValue = kind === 'rename' || kind === 'batch' && field !== 'profiles'
  const ready = plan && (!plan.suspects.length || review === request)
  const resources = [...diagram.graph.volumes, ...networks].map(r => r.name)
  return <Panel title={t.refactor} close={close} t={t} actions={
    <button className="primary" disabled={!ready} onClick={() => plan &&
      apply(plan, kind === 'rename' ? [names[0], value] : undefined)}>{t.apply}</button>}>
    <div className="panel-row">
      {(Object.keys(modes) as Action['kind'][]).map(k => <button key={k} aria-pressed={kind === k}
        onClick={() => { setKind(k); setSkip([]); setValue('') }}>{t[modes[k]]}</button>)}
    </div>
    <details>
      <summary>{t.selectedNodes} {names.length} · {names.join(', ')}</summary>
      <div className="panel-row">
        {diagram.graph.services.map(({ name }) => <label key={name}>
          <input type="checkbox" checked={names.includes(name)} onChange={e => {
            setNames(e.target.checked ? [...names, name] : names.filter(n => n !== name))
            setSkip([])
          }}/>{name}
        </label>)}
      </div>
    </details>
    {kind === 'copy' && <label>{t.writable}<select value={volumes}
      onChange={e => setVolumes(e.target.value as typeof volumes)}>
      {(['independent', 'reuse', 'omit'] as const).map(v => <option key={v} value={v}>{t[v]}</option>)}
    </select></label>}
    {kind === 'delete' && <p>{t.kept} · {resources.join(', ') || '—'}</p>}
    {kind === 'batch' && <>
      <div className="panel-row">{t.field}
        <select aria-label={t.field} value={field} onChange={e => {
          setField(e.target.value as Batch['field']); setValue(''); setSkip([])
        }}>
          {fields.map(f => <option key={f} value={f}>{f === 'environment' ? t.variable : t[f]}</option>)}
        </select>
        {!keyed && field !== 'network' && <span>{values.size > 1 ? t.mixed : [...values][0]}</span>}
      </div>
      {!!networks.length && <p>{t.network} · {networks.map(n =>
        n.name + ' ' + memberships.filter(m => m.network === n.name).length + '/' + names.length).join(', ')}</p>}
      {keyed && <div className="panel-row">
        <input aria-label="Key" placeholder="Key" value={key} onChange={e => setKey(e.target.value)}/>
        <label><input type="checkbox" checked={overwrite} onChange={e => setOverwrite(e.target.checked)}/>{t.overwrite}</label>
      </div>}
    </>}
    {(kind === 'batch' || kind === 'rename') && <label className="panel-row">{t.newValue}
      {kind === 'batch' && field === 'network' ?
        <select value={value} onChange={e => setValue(e.target.value)}>
          <option value="">—</option>{networks.map(n => <option key={n.name}>{n.name}</option>)}
        </select> :
        <input value={value} placeholder={kind === 'batch' && field === 'restart' ? 'unless-stopped' : ''}
          onChange={e => setValue(e.target.value)}/>}
    </label>}
    {kind === 'batch' && result && !!value && <div className="entries">
      {names.map(n => <label key={n}>
        <input type="checkbox" checked={!skip.includes(n)} onChange={e =>
          setSkip(e.target.checked ? skip.filter(x => x !== n) : [...skip, n])}/>
        {n} · {result.safe.includes(n) ? t.apply : t.codeOnly}
      </label>)}
      {result.safe.length > 0 && result.safe.length < names.length &&
        <button onClick={() => setSkip(names.filter(n => !result.safe.includes(n)))}>{t.safeOnly} · {result.safe.length}</button>}
    </div>}
    {plan ? <>
      <h3>{t.preview} · {project.environments.filter(e => plan.affected.includes(e.id)).map(e => e.name).join(', ')}</h3>
      <div className="entries"><p>{plan.changed.join(', ')}</p>
        {plan.notes.map((s, i) => <div key={i}>{s}</div>)}
      </div>
      {!!plan.suspects.length && <label><input type="checkbox" checked={review === request}
        onChange={e => setReview(e.target.checked ? request : undefined)}/>{t.suspects} · {plan.suspects.join(', ')}</label>}
    </> : !(needValue && !value) && <p className="warning">{!result ? t.checking :
      kind === 'rename' && diagram.graph.services.some(s => s.name === value) ? t.duplicateService : t.unsafe}</p>}
  </Panel>
}
