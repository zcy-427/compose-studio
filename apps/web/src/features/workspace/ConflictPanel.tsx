import { useEffect, useState } from 'react'
import type { Copy } from '../../app/strings'
import type { Channel, Choice, Comparison, Resolution } from './drafts'
import type { Project } from './project'
import { Panel } from './Panel'

type Props = {
  t: Copy; disk: Project; working: Project; channel: Channel
  close: () => void
  apply: (baseline: Project, next: Project, resolution: Resolution) => Promise<void>
}

function difference(base: string, value: string) {
  if (base === value) return value
  let start = 0, end = 0
  while (start < base.length && base[start] === value[start]) start++
  while (end < Math.min(base.length, value.length) - start &&
    base[base.length - end - 1] === value[value.length - end - 1]) end++
  const stop = value.length - end
  return <>{value.slice(0, start)}<mark>{value.slice(start, stop)}</mark>{value.slice(stop)}</>
}

function versions(base: string, local: string, actual: string, t: Copy, partial = false) {
  return <div className="versions">
    <div><span>{t.baseSource}</span><pre>{base}</pre></div>
    <div><span>{partial ? t.oldLines : t.localSource}</span><pre>{partial ? local : difference(base, local)}</pre></div>
    <div><span>{t.diskSource}</span><pre>{partial ? actual : difference(base, actual)}</pre></div>
  </div>
}

export function ConflictPanel({ t, disk, working, channel, close, apply }: Props) {
  const [comparison, setComparison] = useState<Comparison>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [choices, choose] = useState<Record<string, Choice>>({})
  const [merged, edit] = useState<Record<string, string>>({})
  useEffect(() => {
    if (channel.conflict) return
    let active = true
    channel.compare(disk.baseFiles!).then(result => {
      if (active) setComparison(result)
    }).catch(() => { if (active) setError(t.compareAgain) })
    return () => { active = false }
  }, [channel, disk, t])

  // Never expand old line numbers against different bytes, even on a mirror mount.
  if (channel.conflict) return <Panel title={t.compareTitle} t={t} close={close}>
    <span className="warning">{t.noBaseline}</span>
    {channel.previous?.files.map(f => <section className="source-compare" key={f.path}>
      <h3>{f.path}</h3>
      {versions('—', f.lines.map(line => typeof line === 'string' ? line : typeof line === 'number' ?
        '… L' + (line + 1) : '# <omitted>').join('\n'), disk.files.find(d => d.path === f.path)?.text ?? '—', t, true)}
    </section>)}
  </Panel>

  const changes = comparison?.files.filter((f, i) => f.diskRevision !== disk.baseFiles![i].diskRevision) ?? []
  const removed = new Set(disk.files.filter(f => choices[f.path] === 'delete').map(f => f.id))
  const environments = working.environments.map(e => ({ ...e, fileIds: e.fileIds.filter(id => !removed.has(id)) }))
  const empty = environments.some(e => !e.fileIds.length)
  const ready = changes.length > 0 && !empty && changes.every(f => choices[f.path] &&
    (choices[f.path] !== 'merge' || merged[f.path]?.trim()))

  async function accept() {
    if (!comparison || !ready || busy) return
    setBusy(true)
    setError('')
    const files = disk.files.filter(f => !removed.has(f.id)).map(file => {
      const found = comparison.files.find(f => f.path === file.path)!
      return { ...file, text: found.text ?? '' }
    })
    const baseFiles = files.map(({ path }) => ({ path,
      diskRevision: comparison.files.find(f => f.path === path)!.diskRevision }))
    const baseline = { ...disk, files, baseFiles, environments }
    const next = { ...working, environments, files: working.files.filter(f => !removed.has(f.id)).map(file => {
      const choice = choices[file.path]
      if (choice === 'disk') return files.find(f => f.path === file.path)!
      if (choice === 'merge') return { ...file, text: merged[file.path] }
      return file
    }) }
    try {
      await apply(baseline, next, { comparisonId: comparison.comparisonId,
        decisions: changes.map(({ path }) => ({ path, choice: choices[path] })) })
    } catch (e) {
      setBusy(false)
      setError(e instanceof Error ? e.message : t.compareAgain)
    }
  }

  return <Panel title={t.compareTitle} t={t} close={() => { if (!busy) close() }}
    actions={<button className="primary" disabled={!ready || busy} onClick={accept}>{t.resolveSave}</button>}>
    {!comparison && !error && <span>{t.checking}</span>}
    {comparison && !changes.length && <span>{t.noDifferences}</span>}
    {changes.map(({ path, text }) => {
      const original = disk.files.find(f => f.path === path)!.text
      const local = working.files.find(f => f.path === path)!.text
      const options: [Choice, string][] = text === null ? [['restore', t.restoreSource], ['delete', t.keepDeleted]]
        : [['disk', t.useDisk], ['local', t.useLocal], ['merge', t.combineSource]]
      return <section key={path} aria-label={path} className="source-compare">
        <h3>{path}</h3>
        {versions(original, local, text ?? t.deletedSource, t)}
        <div className="panel-row">
          {options.map(([choice, label]) => <button key={choice} disabled={busy}
            aria-pressed={choices[path] === choice} onClick={() => choose({ ...choices, [path]: choice })}>{label}</button>)}
        </div>
        {choices[path] === 'merge' && <textarea aria-label={t.combinedSource} rows={6} spellCheck={false}
          autoComplete="off" disabled={busy} value={merged[path] ?? local}
          onChange={e => edit({ ...merged, [path]: e.target.value })}/>}
      </section>
    })}
    {(empty || error) && <span className="warning" role="alert">{empty ? t.needLayer : error}</span>}
  </Panel>
}
