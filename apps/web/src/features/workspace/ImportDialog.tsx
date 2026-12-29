import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2, X } from 'lucide-react'
import type { Copy } from '../../app/strings'
import { unassigned, type Project, type Environment } from './project'

export function ImportDialog({ draft, t, cancel, open }: {
  draft: Project; t: Copy; cancel: () => void; open: (project: Project) => void
}) {
  const [groups, setGroups] = useState(draft.environments)
  const dialog = useRef<HTMLDialogElement>(null)
  const next = useRef(1)
  const drag = useRef<{ group: string; from: number } | null>(null)
  const [target, setTarget] = useState<string>()
  useEffect(() => { dialog.current!.showModal() }, [])

  const names = groups.map(e => e.name.trim().toLowerCase())
  const error = names.includes('') ? t.needName : new Set(names).size !== names.length ? t.sameName :
    groups.some(e => !e.fileIds.length) ? t.needFile : null
  const unused = unassigned({ ...draft, environments: groups })

  function update(group: Environment, change: Partial<Environment>) {
    setGroups(groups.map(e => e === group ? { ...e, ...change } : e))
  }
  function move(group: Environment, from: number, to: number) {
    const ids = group.fileIds.slice()
    const [id] = ids.splice(from, 1)
    ids.splice(to, 0, id)
    update(group, { fileIds: ids })
  }

  return <dialog ref={dialog} aria-labelledby="order-title" onCancel={cancel}>
    <div className="import-body">
      <h2 id="order-title">{t.configure}</h2>
      {draft.mount && <bdi>{[draft.mount.rootName, draft.mount.relativePath].filter(Boolean).join(' / ')}</bdi>}
      <p>{draft.mount ? t.mountHint : t.order}</p>
      {groups.map((group, index) => {
        const { id, name, fileIds } = group
        const available = draft.files.filter(f => !fileIds.includes(f.id))
        return <div className="group" role="group" aria-label={name || t.newEnv} key={id}>
          <div className="group-tools">
            <input aria-label={t.envName + ' ' + (index + 1)} value={name} placeholder={t.envName}
              autoComplete="off" onChange={e => update(group, { name: e.target.value })}/>
            <select value="" aria-label={t.addFile} disabled={!available.length}
              onChange={e => update(group, { fileIds: [...fileIds, e.target.value] })}>
              <option value="" disabled>{t.addFile}</option>
              {available.map(f => <option key={f.id} value={f.id}>{f.path}</option>)}
            </select>
            {groups.length > 1 && <button title={t.removeEnv} aria-label={t.removeEnv}
              onClick={() => setGroups(groups.filter(e => e !== group))}><Trash2 size={16}/></button>}
          </div>
          {fileIds.map((key, i) => {
            const path = draft.files.find(f => f.id === key)!.path
            return <div key={key} className="layer" data-target={target === id + ':' + key} draggable onDragStart={e => {
              drag.current = { group: id, from: i }
              e.dataTransfer.effectAllowed = 'move'
            }} onDragEnd={() => { drag.current = null; setTarget(undefined) }} onDragOver={e => {
              if (drag.current?.group !== id || drag.current.from === i) return
              e.preventDefault()
              setTarget(id + ':' + key)
            }} onDragLeave={() => setTarget(undefined)} onDrop={e => {
              e.preventDefault()
              if (drag.current?.group === id) move(group, drag.current.from, i)
              drag.current = null
              setTarget(undefined)
            }}>
              <GripVertical size={15}/><span>{i + 1}</span><bdi>{path}</bdi>
              <button aria-label={t.moveUp + ' ' + path} title={t.moveUp} disabled={!i}
                onClick={() => move(group, i, i - 1)}><ArrowUp size={16}/></button>
              <button aria-label={t.moveDown + ' ' + path} title={t.moveDown} disabled={i === fileIds.length - 1}
                onClick={() => move(group, i, i + 1)}><ArrowDown size={16}/></button>
              <button aria-label={t.remove + ' ' + path} title={t.remove}
                onClick={() => update(group, { fileIds: fileIds.filter(f => f !== key) })}><X size={16}/></button>
            </div>
          })}
        </div>
      })}
      <button className="add-env" onClick={() => {
        setGroups([...groups, { id: 'env-' + next.current++, name: '', fileIds: [] }])
        requestAnimationFrame(() => dialog.current?.querySelectorAll('input')[groups.length]?.focus())
      }}><Plus size={16}/>{t.newEnv}</button>
      {!!unused.length && <p className="unused">{t.unassigned} · {unused.map(f => f.path).join(', ')}</p>}
    </div>
    <footer>
      {error && <p role="status" className="warning">{error}</p>}
      <button onClick={cancel}>{t.cancel}</button>
      <button className="primary" disabled={!!error} onClick={() => open({
        ...draft, environments: groups.map(e => ({ ...e, name: e.name.trim() }))
      })}>{draft.mount ? t.inspectProject : t.confirm}</button>
    </footer>
  </dialog>
}
