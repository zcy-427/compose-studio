import { useEffect, useMemo, useRef, useState } from 'react'
import type { Copy } from '../../app/strings'
import type { Candidate, Item, Range, Setting } from './analysis'
import type { Environment, PreviewRequest, Project } from './project'
import { checkName, usePreview } from './preview'

type Common = { project: Project; env: Environment; t: Copy; names: string[] }
type Props = Common & ({
  setting: Setting; item: Item; locate: (ref: Range) => void; apply: (before: Range, result: Candidate, rename?: string) => void
} | {
  setting?: undefined; cancel: () => void; create: (name: string, result: Candidate) => void
})

const presets = {
  PostgreSQL: '["CMD","pg_isready"]',
  Redis: '["CMD","redis-cli","ping"]',
  MySQL: '["CMD","mysqladmin","ping","-h","localhost"]'
}
const examples = {
  context: './app', dockerfile: 'docker/Dockerfile', cpus: '0.5', mem_limit: '512m', profiles: 'dev, tools',
  interval: '30s', timeout: '5s', retries: '3', image: 'nginx:alpine', rename: 'api', restart: 'unless-stopped'
}

export function privateTarget(project: Project, env: Environment) {
  const last = env.fileIds.at(-1)!
  return project.environments.some(e => e.id !== env.id && e.fileIds.includes(last)) ? 'new' : last
}

export function ServiceForm(props: Props) {
  const { env, project, t, setting, names } = props
  const { files, environments } = project
  const file = (id: string) => files.find(f => f.id === id)!
  const used = (id: string) => environments.filter(e => e.fileIds.includes(id))
  const field = setting?.key ?? 'create'
  const origins = setting?.origins ?? []
  const multiple = origins.length > 1
  const direct = origins.at(-1)?.fileId
  const fallback = privateTarget(project, env)
  const initial = direct && used(direct).length === 1 ? direct : fallback
  const [id, setId] = useState(multiple ? '' : initial)
  const [filename, setFilename] = useState('compose.' + env.id + '.yaml')
  const [name, setName] = useState(props.setting ? props.item.name : '')
  const [text, setText] = useState(setting?.value ?? '')
  const [host, setHost] = useState('')
  const [container, setContainer] = useState('')
  const [preset, setPreset] = useState('')
  const value = field === 'addPort' ? host + ':' + container : text.trim()
  const path = filename.trim()
  const create = id === 'new'
  const shared = used(id).length > 1
  const proposed = field === 'rename' ? value : name
  const invalidPort = (v: string) => !/^\d+$/.test(v) || +v < 1 || +v > 65535
  function validate() {
    if (field === 'create' || field === 'rename') {
      if (proposed && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(proposed)) return t.badService
      if ((field === 'create' || proposed !== name) && names.includes(proposed)) return t.duplicateService
    }
    if (field === 'addPort' && ((host && invalidPort(host)) || (container && invalidPort(container)))) return t.invalidPort
    if ((field === 'create' || field === 'image') && /\s/.test(value)) return t.noImage
    if (value && ((field === 'cpus' && !/^\d+(\.\d+)?$/.test(value)) ||
        (field === 'mem_limit' && !/^[1-9]\d*(?:[kmgt]b?|b)?$/i.test(value)) ||
        (field === 'retries' && !/^[1-9]\d*$/.test(value)) ||
        ((field === 'interval' || field === 'timeout') && !/^(\d+(?:\.\d+)?(?:ns|us|ms|s|m|h))+$/.test(value)))) return t.badValue
    return create ? checkName(project, path, t) : ''
  }
  const error = validate()
  const changed = field === 'addPort' ? !!host && !!container :
    (value || field === 'profiles') && value !== setting?.value
  const locked = setting?.codeOnly || (field === 'rename' && !!direct && used(direct).length > 1)
  const request = useMemo<PreviewRequest | undefined>(() => {
    if (!id || !name || !changed || error || locked) return
    const target = create ? { id: 'local-' + files.length, path } : { id, path: file(id).path }
    return { project, environmentId: env.id, edit: { field, name, target, value, shared } }
  }, [project, env, field, name, id, path, shared, value, error, changed, locked])
  const candidate = usePreview(request)
  const ref = props.setting && (origins.find(o => o.fileId === id) ?? origins.at(-1) ?? props.item.origins.at(-1)!.key)
  const targets = setting && origins.length ? [...new Set([...origins.map(o => o.fileId), fallback])]
    : [...new Set([fallback, ...env.fileIds])]
  const label = field === 'create' ? t.image : t[field]
  const input = (title: string, placeholder: string) => <label>{title}
    <input value={text} placeholder={placeholder} disabled={locked} spellCheck={false} autoComplete="off"
      onChange={e => { setText(e.target.value); setPreset('') }}/>
  </label>
  return <form onSubmit={e => {
    e.preventDefault()
    if (!candidate) return
    if (props.setting) props.apply(ref!, candidate, field === 'rename' ? value : undefined)
    else props.create(name, candidate)
  }}>
    {!props.setting && <label>{t.serviceName}
      <input autoFocus placeholder="api" value={name} autoComplete="off" onChange={e => setName(e.target.value)}/>
    </label>}
    {field === 'addPort' ? <div className="property-value">
      <label>{t.published}<input inputMode="numeric" value={host} onChange={e => setHost(e.target.value)}/></label>
      <label>{t.target}<input inputMode="numeric" value={container} onChange={e => setContainer(e.target.value)}/></label>
    </div> : field === 'healthcheck' ? <>
      <label>{t.preset}
        <select value={preset} disabled={locked} onChange={e => {
          const key = e.target.value as keyof typeof presets
          setPreset(key)
          setText(presets[key] ?? setting?.value ?? '')
        }}>
          <option value="">{t.custom}</option>
          {Object.keys(presets).map(k => <option key={k}>{k}</option>)}
        </select>
      </label>
      {input(t.command, 'pg_isready')}
      {value && <pre aria-label={t.preview}>healthcheck:{'\n  test: '}{value.startsWith('[') ? value : JSON.stringify(value)}</pre>}
    </> : field === 'restart' ? <label>{label}
      <select disabled={locked} value={text} onChange={e => setText(e.target.value)}>
        <option disabled value="">—</option>
        {[...new Set(['no', 'on-failure', 'always', 'unless-stopped', ...(setting?.value ? [setting.value] : [])])]
          .map(k => <option key={k}>{k}</option>)}
      </select>
    </label> : input(label, examples[field === 'create' ? 'image' : field])}
    {props.setting && <div className="origins">{t.origin}
      {(origins.length ? origins : [ref!]).map((r, i) =>
        <button key={i} type="button" onClick={() => props.locate(r)}>{file(r.fileId).path}:{r.line}:{r.column}</button>)}
    </div>}
    {!locked && <label>{t.destination}
      <select value={id} onChange={e => setId(e.target.value)}>
        {multiple && <option value="" disabled>{t.chooseTarget}</option>}
        {targets.map(k => <option key={k} value={k}>{k === 'new' ? t.newLayer :
          (used(k).length > 1 ? t.sharedFile : t.only) + ' · ' + file(k).path}</option>)}
      </select>
    </label>}
    {create && !locked && <label>{t.overlayName}
      <input value={filename} autoComplete="off" onChange={e => setFilename(e.target.value)}/>
    </label>}
    <div role="status" className="property-feedback">
      {locked || candidate === null ? <span className="warning">{t.codeOnly} · {t.unsafe}</span> :
        error ? <span className="warning">{error}</span> : request && !candidate ? t.checking :
        candidate && <>{t.impact} · {environments.filter(e => candidate.affected.includes(e.id)).map(e => e.name).join(', ')}</>}
    </div>
    <div className="service-actions">
      {!props.setting && <button type="button" onClick={props.cancel}>{t.cancel}</button>}
      {props.setting && (locked || candidate === null) ?
        <button type="button" onClick={() => props.locate(ref!)}>{t.editSource}</button> :
        <button type="submit" className="primary" disabled={!candidate}>
          {create ? t.createApply : props.setting ? t.apply : t.createService}
        </button>}
    </div>
  </form>
}

export function AddService(props: Common & { cancel: () => void; create: (name: string, result: Candidate) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current!.showModal() }, [])
  return <dialog className="service-dialog" aria-labelledby="add-title" ref={dialog} onCancel={props.cancel}>
    <h2 id="add-title">{props.t.addService}</h2>
    <ServiceForm {...props}/>
  </dialog>
}
