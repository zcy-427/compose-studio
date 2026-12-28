import { useEffect, useMemo, useState } from 'react'
import type { Copy } from '../../app/strings'
import type { Candidate, Item, Property, Range } from './analysis'
import { projectWorker, type Environment, type PreviewRequest, type Project } from './project'

type Props = {
  t: Copy; item: Item; env: Environment; project: Project
  locate: (range: Range) => void; apply: (before: Range, candidate: Candidate) => void
}

function usePreview(request?: PreviewRequest) {
  const [reply, setReply] = useState<{ request: PreviewRequest; candidate: Candidate | null }>()
  useEffect(() => {
    if (!request) return
    let job: Worker | undefined
    const timer = window.setTimeout(() => {
      job = projectWorker()
      job.onmessage = e => setReply({ request, candidate: e.data })
      job.onerror = () => setReply({ request, candidate: null })
      job.postMessage(request)
    }, 150)
    return () => { clearTimeout(timer); job?.terminate() }
  }, [request])
  return reply && reply.request === request ? reply.candidate : undefined
}

function Field({ property, project, env, t, locate, apply }: Props & { property: Property }) {
  const { field, container } = property
  const { files, environments } = project
  const getFile = (id: string) => files.find(f => f.id === id)!
  const shared = (id: string) => environments.some(e => e !== env && e.fileIds.includes(id))
  const multiple = field.chain.length > 1
  const inherited = !multiple && shared(field.chain[0].ref.fileId)
  const [choice, choose] = useState(multiple ? '' : inherited ? 'local' : '0')
  const [value, setValue] = useState(property.value)
  const [name, setName] = useState('compose.' + env.id + '.yaml')
  const ref = field.chain[choice === 'local' ? 0 : Number(choice)].ref
  const file = getFile(ref.fileId)
  const last = env.fileIds.at(-1)!
  const local = choice === 'local'
  const create = local && shared(last)
  const path = name.trim()
  const invalid = !/^[^<>:"/\\|?*\x00-\x1f]+\.ya?ml$/i.test(path) || /^\.env\./i.test(path) ||
    /^(con|prn|aux|nul|com\d|lpt\d)\./i.test(path)
  const duplicate = files.some(f => f.path.normalize().toLowerCase() === path.normalize().toLowerCase())
  const error = local && container ? t.appendPort :
    create && files.length >= 50 ? t.fileCount :
    create && invalid ? t.invalidName :
    create && duplicate ? t.duplicate :
    container && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) ? t.invalidPort : ''
  const changed = !!choice && !!value && value !== property.value
  const request = useMemo<PreviewRequest | undefined>(() => {
    if (!changed || error) return
    return {
      project, environmentId: env.id,
      edit: { field, source: ref, value, expectedText: file.text.slice(ref.start, ref.end),
        scope: !local && shared(ref.fileId) ? 'shared' : 'current' },
      overlay: !local ? undefined : create ? { id: 'local-' + files.length, path } :
        { id: last, path: getFile(last).path }
    }
  }, [project, env, field, file, ref, local, create, last, path, value, changed, error])
  const candidate = usePreview(request)
  const message = error || (candidate === null ? t.unsafe : request && !candidate ? t.checking : '')
  const label = container ? t.published : t.image
  return <form onSubmit={e => {
    e.preventDefault()
    if (candidate) apply(ref, candidate)
  }}>
    <div className="property-value">
      <label>{label}
        <input inputMode={container ? 'numeric' : 'text'} value={value} autoComplete="off" spellCheck={false}
          onChange={e => setValue(e.target.value)}/>
      </label>
      {container && <label>{t.target}<input readOnly value={container}/></label>}
    </div>
    <div className="origins">{t.origin}
      {field.chain.map(({ ref }, i) => <button key={i} type="button" onClick={() => locate(ref)}>
        <bdi>{getFile(ref.fileId).path}:{ref.line}:{ref.column}</bdi>
      </button>)}
    </div>
    <label>{t.destination}
      <select value={choice} onChange={e => choose(e.target.value)}>
        {multiple && <option disabled value="">{t.chooseTarget}</option>}
        {inherited && <option value="local">{t.only} · {create ? t.newLayer : getFile(last).path}</option>}
        {field.chain.map(({ ref }, i) => <option key={i} value={i}>
          {shared(ref.fileId) ? t.sharedFile : t.only} · {getFile(ref.fileId).path}{multiple && ':' + ref.line}
        </option>)}
      </select>
    </label>
    {create && !container && <label>{t.overlayName}
      <input value={name} onChange={e => setName(e.target.value)} autoComplete="off"/>
    </label>}
    <div className="property-feedback" role="status">
      {message ? <span className={error || candidate === null ? 'warning' : ''}>{message}</span> :
        candidate && <>{t.impact} · {environments.filter(e => candidate.affected.includes(e.id)).map(e => e.name).join(', ')}</>}
    </div>
    {candidate === null || (local && container) ?
      <button type="button" onClick={() => locate(ref)}>{t.editSource}</button> :
      <button type="submit" className="primary" disabled={!candidate}>{create ? t.createApply : t.apply}</button>}
  </form>
}

export function Properties(props: Props) {
  const { t, item } = props
  const fields = item.properties!
  const [index, setIndex] = useState(0)
  return <div className="properties" role="region" aria-label={t.properties}>
    <h2>{item.name}</h2>
    {fields.length > 1 && <div className="field-options">
      {fields.map((field, i) => <button key={i} aria-pressed={index === i} onClick={() => setIndex(i)}>
        {field.container ? t.published + (fields.filter(f => f.container).length > 1 ? ' · ' + field.value : '') : t.image}
      </button>)}
    </div>}
    <Field key={index} {...props} property={fields[index]}/>
  </div>
}
