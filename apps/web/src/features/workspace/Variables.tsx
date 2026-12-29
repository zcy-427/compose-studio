import { useEffect, useRef, useState } from 'react'
import { credentialText, sensitiveName, type Binding, type Credential } from '../../../../../packages/compose-core/src/index'
import type { Inventory } from '../../workers/variables.worker'
import type { Copy } from '../../app/strings'
import type { Project } from './project'
import type { Range } from './analysis'
import { changes, download, readVariables, validKey, type Session } from './sessionValues'
import { Panel } from './Panel'

type Import = ReturnType<typeof changes> & { id: string; source: string; file: Record<string, string> }
export function Variables({ t, env, project, session, update, close, locate, edit }: {
  t: Copy; env: string; project: Project; session: Session; update: (s: Session) => void; close: () => void
  locate: (r: Range) => void; edit: (files: Project['files']) => void
}) {
  const [scope, setScope] = useState(env)
  const [search, setSearch] = useState('')
  const [missing, setMissing] = useState(false)
  const [name, setName] = useState('')
  const [message, setMessage] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<Import>()
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [proposal, setProposal] = useState<Credential | Binding>()
  const [target, setTarget] = useState('')
  const [inventory, setInventory] = useState<{ project: Project; data: Inventory }>()
  const ready = inventory?.project === project
  const bindings = inventory?.data.bindings ?? []
  const credentials = inventory?.data.credentials ?? []
  const affected: Inventory['affected'] = inventory?.data.affected ?? {}
  useEffect(() => {
    const job = new Worker(new URL('../../workers/variables.worker.ts', import.meta.url), { type: 'module' })
    job.onmessage = e => setInventory({ project, data: e.data })
    job.onerror = () => setMessage(t.failed)
    job.postMessage(project)
    return () => job.terminate()
  }, [project])
  useEffect(() => {
    if (!pending && !proposal) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [pending, proposal])
  const columns = [{ id: 'common', name: t.common }, ...project.environments]
  const keys = [...new Set([...bindings.map(b => b.name), ...Object.values(session).flatMap(s =>
    [...(s.keys ?? []), ...Object.keys(s.file ?? {}), ...Object.keys(s.manual ?? {})])])].sort()
  const secret = (key: string) => !validKey(key) || sensitiveName(key) || bindings.some(b => b.name === key && b.sensitive) ||
    Object.values(session).some(s => credentialText(s.manual?.[key] ?? '') || credentialText(s.file?.[key] ?? ''))
  const get = (id: string, key: string) => {
    const scope = session[id]
    return scope?.manual && Object.hasOwn(scope.manual, key) ? scope.manual[key] ?? undefined : scope?.file?.[key]
  }
  const rows = keys.filter(k => k.toLowerCase().includes(search.toLowerCase()) &&
    (!missing || project.environments.some(e => (get(e.id, k) ?? get('common', k)) === undefined)))
  function set(id: string, key: string, value?: string | null) {
    const manual = { ...session[id]?.manual }
    if (value === undefined) delete manual[key]
    else manual[key] = value
    update({ ...session, [id]: { ...session[id], manual } })
    setMessage('')
  }
  async function load(file: File) {
    try {
      if (file.size > 1024 * 1024) throw Error()
      const data = readVariables(new TextDecoder('utf8', { fatal: true }).decode(await file.arrayBuffer()))
      if (!data) throw Error()
      if (scope === 'common' && Object.keys(data).some(k => secret(k) || credentialText(data[k]))) return setMessage(t.envOnly)
      setMessage('')
      setChoices({})
      setPending({ ...changes(session[scope] ?? {}, data), id: scope, file: data, source: file.name })
    } catch { setMessage(t.envInvalid) }
  }
  function commit(incoming: Import) {
    const { id, source, file } = incoming
    const manual = { ...incoming.manual }
    for (const key of incoming.conflicts) if (choices[key] === 'new') delete manual[key]
    update({ ...session, [id]: { file, manual, source } })
    setPending(undefined)
  }
  const path = (ref: Range) => project.files.find(f => f.id === ref.fileId)!.path
  const converting = proposal && 'prefix' in proposal
  const replacement = converting ? JSON.stringify(proposal.prefix + '${' + target + '}') : target
  function apply(change: Credential | Binding) {
    const { ref } = change
    if ('value' in change) set(env, target, change.value)
    edit(project.files.map(f => f.id !== ref.fileId ? f :
      { ...f, text: f.text.slice(0, ref.start) + replacement + f.text.slice(ref.end) }))
    setProposal(undefined)
  }
  const display = (key: string, v?: string) => v === undefined ? '—' :
    secret(key) || credentialText(v) ? '••••' : v || t.emptyValue
  if (pending) return <Panel title={t.chooseSource} t={t} close={() => { if (!pending.conflicts.length || confirm(t.loseInputs)) setPending(undefined) }} actions={
    <button className="primary" disabled={pending.conflicts.some(k => !choices[k])}
      onClick={() => commit(pending)}>{t.resolveImport}</button>}>
    <p>{pending.source} → {columns.find(e => e.id === pending.id)!.name}</p>
    {!pending.conflicts.length && <p>{Object.keys(pending.file).join(', ')}</p>}
    {pending.conflicts.map(k => <div key={k} className="entries">
      <b>{k}</b>
      <div className="panel-row">
        <span>{t.originalValue} · {display(k, session[pending.id]?.file?.[k])}</span>
        <span>{t.currentValue} · {display(k, get(pending.id, k))}</span>
        <span>{t.incoming} · {display(k, pending.file[k])}</span>
      </div>
      <div className="panel-row">
        <button aria-pressed={choices[k] === 'keep'} onClick={() => setChoices({ ...choices, [k]: 'keep' })}>{t.keepCurrent}</button>
        <button aria-pressed={choices[k] === 'new'} onClick={() => setChoices({ ...choices, [k]: 'new' })}>{t.takeNew}</button>
      </div>
    </div>)}
  </Panel>
  if (proposal) return <Panel title={converting ? t.conversion : t.rebind} close={() => setProposal(undefined)} t={t}
    actions={<button className="primary" disabled={!validKey(target) || !ready ||
      (converting ? keys.includes(target) : target === proposal.name || !keys.includes(target) ||
        proposal.sensitive && !secret(target))} onClick={() => apply(proposal)}>{t.apply}</button>}>
    <p>{path(proposal.ref)}:{proposal.ref.line} · {proposal.name}</p>
    {converting ? <input aria-label={t.newKey} value={target} onChange={e => setTarget(e.target.value)}/> :
      <select aria-label={t.rebind} value={target} onChange={e => setTarget(e.target.value)}>
        {keys.map(k => <option key={k}>{k}</option>)}
      </select>}
    <pre>{(converting ? '••••' : proposal.name) + ' → ' + replacement}</pre>
  </Panel>
  return <Panel title={t.variables} close={close} t={t} dismiss={t.done}>
    <div className="panel-row">
      <select aria-label={t.destination} value={scope} onChange={e => setScope(e.target.value)}>
        {columns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <input ref={picker} hidden type="file" onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void load(file)
      }}/>
      <button disabled={!ready} onClick={() => picker.current?.click()}>{t.chooseEnv}</button>
      <bdi>{session[scope]?.source}</bdi>
    </div>
    <div className="panel-row">
      <input type="search" aria-label={t.variable} placeholder={t.variable} value={search} onChange={e => setSearch(e.target.value)}/>
      <label><input type="checkbox" checked={missing} onChange={e => setMissing(e.target.checked)}/>{t.missingOnly}</label>
    </div>
    <div className="var-table">
      <table><thead><tr><th>{t.variable}</th>{columns.map(c => <th key={c.id}>{c.name}</th>)}</tr></thead>
        <tbody>{rows.map(k => <tr key={k}>
          <th>{k}{secret(k) && <small>{t.sensitive}</small>}
            {Object.hasOwn(affected, k) && affected[k].length > 0 && <small>{t.commonImpact} · {affected[k].join(', ')}</small>}
          </th>
          {columns.map(({ id, name }) => {
            const v = get(id, k)
            const blocked = id === 'common' && secret(k)
            const from = v === undefined ? id !== 'common' && get('common', k) !== undefined ? t.inherit : t.missingValue :
              v === '' ? t.emptyValue : session[id]?.manual?.[k] != null ? t.manual : session[id]?.source
            return <td key={id}>{blocked ? '—' : <>
              <input type={secret(k) ? 'password' : 'text'} autoComplete="off" spellCheck={false}
                aria-label={name + ' ' + k} value={v ?? ''} placeholder={from} onChange={e => set(id, k, e.target.value)}/>
              <small>{from}</small>
              <div className="panel-row">
                {v !== undefined && <button onClick={() => set(id, k, null)}>{id === 'common' ? t.remove : t.inherit}</button>}
                {v === undefined && <button onClick={() => set(id, k, '')}>{t.emptyValue}</button>}
                {session[id]?.file && Object.hasOwn(session[id].file!, k) && session[id]?.manual?.[k] !== undefined &&
                  <button onClick={() => set(id, k)}>{t.resetValue}</button>}
              </div>
            </>}</td>
          })}
        </tr>)}</tbody>
      </table>
    </div>
    <div className="panel-row">
      <input aria-label={t.newKey} placeholder="KEY" value={name} onChange={e => setName(e.target.value)}/>
      <button disabled={!validKey(name) || keys.includes(name)} onClick={() => {
        set(scope === 'common' && sensitiveName(name) ? env : scope, name, '')
        setName(''); setSearch(''); setMissing(false)
      }}>{t.newKey}</button>
    </div>
    <div className="panel-row">
      <button disabled={!ready} onClick={async () => {
        const text = Object.entries(session[scope]?.manual ?? {}).filter(([k, v]) =>
          v != null && !secret(k) && !/[\r\n]/.test(v)).map(([k, v]) => k + '=' + v).join('\n')
        try { await navigator.clipboard.writeText(text); setMessage(t.copied) } catch { setMessage(t.failed) }
      }}>{t.copyChanges}</button>
      <button disabled={!ready} onClick={() => download('.env.example', new Blob([keys.map(k => k + '=\n').join('')]))}>.env.example</button>
    </div>
    {message && <p role="status">{message}</p>}
    {!!bindings.length && <h3>{t.bindings}</h3>}
    {bindings.map((b, i) => <div className="panel-row" key={i}>
      <button onClick={() => locate(b.ref)}>{b.name} · {path(b.ref)}:{b.ref.line}</button>
      <button disabled={!b.editable || !ready} onClick={() => { setProposal(b); setTarget(b.name) }}>{t.rebind}</button>
    </div>)}
    {credentials.filter(c => project.environments.find(e => e.id === env)!.fileIds.includes(c.ref.fileId)).map((c, i) => <div key={i} className="panel-row">
      <button onClick={() => locate(c.ref)}>{path(c.ref)}:{c.ref.line} · {c.name}</button>
      <button disabled={!c.editable || !ready} onClick={() => {
        setProposal(c); setTarget(validKey(c.name) ? c.name.toUpperCase() : 'SECRET')
      }}>{t.convert}</button>
    </div>)}
  </Panel>
}
