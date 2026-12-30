import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import type { Copy } from '../../app/strings'
import { request, type Root, type Session } from '../../storage/api'
import { propose, type Mount, type Project } from './project'

type Entry = Omit<Mount, 'rootName'> & {
  name: string; available: boolean; candidates: string[]; modifiedAt: string
}
type Page = { items: Entry[]; nextCursor: number | null }

const base = /^(docker-)?compose\.ya?ml$/i

function plan(entry: Entry, rootName: string, t: Copy): Project {
  const { id, rootId, relativePath, mode, name, candidates } = entry
  // File names only. A lone non-standard candidate must not become an implicit base.
  const files = candidates.map((path, i) => ({ id: 'f' + i, path, text: '' }))
  const project = propose(files, t)
  if (!candidates.some(path => base.test(path))) project.environments[0].fileIds = []
  return { ...project, name, mount: { id, rootId, relativePath, mode, rootName, candidates } }
}

export async function readMount(project: Project, session: Session): Promise<Project> {
  const mount = project.mount!
  const { id, rootId, relativePath } = mount
  const assigned = new Set(project.environments.flatMap(e => e.fileIds))
  const files = project.files.filter(f => assigned.has(f.id))
  const opened = await request<{ mode: Mount['mode']; files: { path: string; text: string; diskRevision: string }[] }>(
    'projects/' + id + '/open', 'POST', session, { rootId, relativePath, files: files.map(f => f.path) })
  return { ...project, mount: { ...mount, mode: opened.mode },
    baseFiles: opened.files.map(({ path, diskRevision }) => ({ path, diskRevision })),
    files: opened.files.map(({ path, text }, i) => ({ path, text, id: files[i].id })) }
}

export function MountedProjects({ roots, session, t, revision, busy, choose }: {
  roots: Root[]; session: Session; t: Copy; revision: number; busy: boolean; choose: (draft: Project) => void
}) {
  const [query, setQuery] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [scanning, setScanning] = useState(true)
  const [partial, setPartial] = useState(false)
  // The instance heartbeat also fetches roots. Only scan on entry, mount changes or manual refresh.
  const mounts = JSON.stringify(roots)
  useEffect(() => {
    let active = true
    async function discover() {
      setScanning(true)
      setPartial(false)
      const results = await Promise.all(roots.filter(r => r.available).map(root =>
        request<{ incomplete: boolean }>('roots/' + root.id + '/scans', 'POST', session)
          .catch(() => ({ incomplete: true }))))
      if (!active) return
      const items: Entry[] = []
      let cursor: number | null = 0
      do {
        const page: Page = await request('projects?limit=100&cursor=' + cursor)
        if (!active) return
        items.push(...page.items)
        cursor = page.nextCursor
      } while (cursor !== null)
      setEntries(items)
      setPartial(results.some(r => r.incomplete))
    }
    discover().catch(() => {
      if (active) { setEntries([]); setPartial(true) }
    }).finally(() => { if (active) setScanning(false) })
    return () => { active = false }
  }, [mounts, revision])

  const term = query.trim().toLowerCase()
  const rows = roots.flatMap(root => entries.filter(e => e.rootId === root.id &&
    [root.name, e.relativePath, e.name].some(s => s.toLowerCase().includes(term))).map(entry => ({ root, entry })))
  return <section className="mounted">
    <div className="row">
      <h2>{t.mounted}</h2>
      <label><Search size={16}/><input type="search" aria-label={t.findProject} placeholder={t.findProject}
        value={query} onChange={e => setQuery(e.target.value)}/></label>
    </div>
    {partial && <p role="alert" className="warning">{t.scanFailure}</p>}
    {scanning ? <p role="status">{t.scan}</p> : !rows.length && !partial ? <p>{t.noProjects}</p> :
      rows.map(({ root, entry }) => {
        const { name, relativePath, candidates, modifiedAt } = entry
        const active = entry.available && root.available
        const standard = candidates.some(path => base.test(path))
        const action = standard ? t.inspectProject : t.assignFiles
        const location = [root.name, relativePath].filter(Boolean).join(' / ')
        return <div className="mount-entry" key={root.id + ':' + relativePath}>
          <div>
            <bdi>{name}</bdi>
            <p>{relativePath && <><bdi>{location}</bdi> · </>}{active ? t[entry.mode] : t.offlineRoot}</p>
          </div>
          <div className="mount-files">
            <bdi title={candidates.join(', ')}>{candidates.join(', ')}</bdi>
            <time dateTime={modifiedAt}>{new Date(modifiedAt).toLocaleString(document.documentElement.lang,
              { dateStyle: 'medium', timeStyle: 'short' })}</time>
          </div>
          {active && <button disabled={busy} aria-label={action + ' · ' + location}
            onClick={() => choose(plan(entry, root.name, t))}>{action}</button>}
        </div>
      })}
  </section>
}
