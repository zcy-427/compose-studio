import { useEffect, useMemo, useState } from 'react'
import type { Review, ReviewRequest } from '../../workers/protection.worker'
import type { Copy } from '../../app/strings'
import type { Project } from './project'
import { Panel } from './Panel'

export type Policy = { name: string; protected: boolean; preset: 'development' | 'testPreset' | 'production' }
export type Policies = Record<string, Policy>
const production = (s: string) => /生产|正式|(?:^|[\s._-])(?:prod(?:uction)?|live)(?:$|[\s._-])/i.test(s)
export function defaults(project: Project): Policies {
  if (project.restored) return project.restored.policies
  return Object.fromEntries(project.environments.map(e => [e.id, {
    name: e.name, protected: false, preset: production(e.name) ? 'production' : 'development'
  }]))
}

export function useProtection(initial: Project, project: Project) {
  const [policies, setPolicies] = useState(() => defaults(initial))
  const [accepted, setAccepted] = useState<Record<string, Project>>({})
  const [reply, setReply] = useState<{ request: ReviewRequest; pending: Review[]; failed?: boolean }>()
  const request = useMemo(() => {
    const ids = Object.keys(policies).filter(id => policies[id].protected)
    const baselines = Object.fromEntries(ids.map(id => [id, accepted[id] ?? initial]))
    return ids.length ? { project, baselines } : undefined
  }, [project, policies, accepted, initial])
  useEffect(() => {
    if (!request) return
    let job: Worker | undefined
    const timer = setTimeout(() => {
      job = new Worker(new URL('../../workers/protection.worker.ts', import.meta.url), { type: 'module' })
      job.onmessage = e => setReply({ request, pending: e.data })
      job.onerror = () => setReply({ request, pending: [], failed: true })
      job.postMessage(request)
    }, 140)
    return () => { clearTimeout(timer); job?.terminate() }
  }, [request])
  const pending = !request ? [] : reply?.request === request && !reply.failed ? reply.pending : undefined
  function accept(id: string) {
    if (pending?.some(r => r.id === id)) setAccepted({ ...accepted, [id]: project })
  }
  function update(id: string, policy: Policy) {
    setPolicies({ ...policies, [id]: policy })
    if (!policy.protected) setAccepted(Object.fromEntries(Object.entries(accepted).filter(([k]) => k !== id)))
  }
  return { pending, policies, update, accept, blocked: !pending || !!pending.length,
    failed: !!request && reply?.request === request && reply.failed }
}

function EnvironmentRow({ id, state, t }: { id: string; state: ReturnType<typeof useProtection>; t: Copy }) {
  const policy = state.policies[id]
  const [name, setName] = useState(policy.name)
  const valid = !!name.trim() && !Object.entries(state.policies).some(([k, p]) =>
    k !== id && p.name.toLowerCase() === name.trim().toLowerCase())
  const patch = (change: Partial<Policy>) => state.update(id, { ...policy, ...change })
  return <div className="entries" role="group" aria-label={policy.name}>
    <div className="panel-row">
      <input value={name} aria-label={t.envName} onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && valid) patch({ name: name.trim() }) }}/>
      {name !== policy.name && <button disabled={!valid} onClick={() => patch({ name: name.trim() })}>{t.renameEnv}</button>}
      <label>{t.checkPolicy}
        <select value={policy.preset} onChange={e => patch({ preset: e.target.value as Policy['preset'] })}>
          {(['development', 'testPreset', 'production'] as const).map(k => <option key={k} value={k}>{t[k]}</option>)}
        </select>
      </label>
      <label><input type="checkbox" checked={policy.protected} onChange={e => {
        if (e.target.checked || confirm(t.unprotect + ' · ' + policy.name)) patch({ protected: e.target.checked })
      }}/>{t.protect}</label>
    </div>
    {!valid && <p className="warning">{name.trim() ? t.sameName : t.needName}</p>}
    {!policy.protected && production(policy.name) && <p>{t.recommendProtection}</p>}
  </div>
}

export function Protection({ readOnly, state, t, close, discard }: {
  readOnly: boolean; state: ReturnType<typeof useProtection>; t: Copy; close: () => void; discard: (files: Project['files']) => void
}) {
  const { policies, pending, failed } = state
  return <Panel t={t} title={t.protection} close={close} dismiss={t.done}>
    {!readOnly && Object.keys(policies).map(id => <EnvironmentRow key={id} id={id} state={state} t={t}/>)}
    {!pending ? <p>{failed ? t.failed : t.checking}</p> : !pending.length && <p>{t.noPending}</p>}
    {pending?.map(({ id, changes, unknown, restore }) => <div className="entries" key={id}>
      <h3>{t.pendingReview} · {policies[id].name}</h3>
      {unknown && <p className="warning">{t.unknownImpact}</p>}
      {changes.map(({ path, before, after }, i) => <div key={i} className="entries">
        <bdi>{path}</bdi>
        <pre>{'− ' + (before ?? '∅') + '\n+ ' + (after ?? '∅')}</pre>
      </div>)}
      {!restore && <p className="warning">{t.linkedChanges}</p>}
      <div className="panel-row">
        <button className="primary" onClick={() => state.accept(id)}>{t.acceptChanges}</button>
        <button disabled={readOnly || !restore} onClick={() => {
          if (restore && confirm(t.discardConfirm)) { discard(restore); close() }
        }}>{t.discardChanges}</button>
      </div>
    </div>)}
  </Panel>
}
