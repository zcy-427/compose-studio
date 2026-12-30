import { useEffect, useRef, useState } from 'react'
import type { Copy } from '../../app/strings'
import type { Project } from './project'

type Line = string | number | null
type Change = { path: string; overlayFor: string | null; lines: Line[] }
type Snapshot = { baseFiles: NonNullable<Project['baseFiles']>; files: Change[] }
export type StoredDraft = { revision: number; snapshot: Snapshot | null }
export type Receipt = { revision: number; omissions: string[] }
export type Channel = {
  working: Project
  conflict: boolean
  omissions: string[]
  save: (snapshot: Snapshot) => Promise<Receipt>
}

// A draft is a patch, not an export. Unedited lines never leave the browser
// as text. Parse-independent allowlist: an unfinished port is still safe.
// Keep in sync with ProjectDrafts.check; the server does not trust this filter.
const privateText = /pass|secret|token|key|credential|auth|pwd|bearer|basic |gh[pousr]_|github_pat_|sk-|:\/\/|-----/i
const literal = /^ *(?:[\w.-]+: *(?:\{\})?|(?:image|restart|container_name|cpus|mem_limit|retries|interval|timeout|ports|expose|profiles|target|published|protocol|host_ip|mode|condition|replicas): *[\w.:/"' ,\[\]-]*|- *[\w.:/"'\[\]-]*|[\w.-]+: *["']?\$\{\w+\}["']?)?\r?$/
const list = /^ *(?:ports|profiles|expose|depends_on|networks|volumes): *\r?$/
const block = /(?:environment|env_file|args|labels|command|entrypoint|secrets|configs|content|test)["']? *:|: *[|>]/i
const omitted = '# <omitted>'

function projectLines(original: string | undefined, text: string): Line[] {
  const index = new Map(original?.split('\n').map((s, i) => [s, i]))
  let excluded = Infinity, sequence = Infinity, insideKey = false
  return text.split('\n').map(line => {
    const trimmed = line.trimStart()
    const indent = line.length - trimmed.length
    const ref = index.get(line)
    if (!trimmed) return ref ?? (/^ *\r?$/.test(line) ? line : null)
    if (trimmed.startsWith('#')) return ref ?? null
    if (indent <= excluded && !trimmed.startsWith('-')) excluded = Infinity
    if (indent <= sequence && !trimmed.startsWith('-')) sequence = Infinity
    if (/-----BEGIN/i.test(line)) insideKey = true
    const safe = !insideKey && line.length <= 4096 && indent < excluded &&
      (!trimmed.startsWith('-') || indent >= sequence) && !privateText.test(line) && literal.test(line)
    if (block.test(line) || privateText.test(line) || /:\s*["'][^"']*$/.test(line)) excluded = Math.min(excluded, indent)
    if (list.test(line)) sequence = indent
    else if (!trimmed.startsWith('-')) sequence = Infinity
    if (/-----END/i.test(line)) insideKey = false
    return ref ?? (safe ? line : null)
  })
}

function projectSnapshot(disk: Project, working: Project): Snapshot {
  const files: Change[] = []
  for (const { id, path, text } of working.files) {
    const base = disk.files.find(f => f.path === path)
    if (base?.text === text) continue
    const overlayFor = base ? null : working.environments.find(e => e.fileIds.includes(id))!.id
    if (!base && (privateText.test(path) || !/^[a-z0-9][a-z0-9_.-]{0,240}\.ya?ml$/i.test(path))) throw Error()
    files.push({ path, overlayFor, lines: projectLines(base?.text, text) })
  }
  return { baseFiles: disk.baseFiles!, files }
}

export function recover(disk: Project, snapshot: Snapshot | null) {
  const fallback = { working: disk, conflict: !!snapshot, omissions: [] as string[] }
  if (!snapshot) return fallback
  if (snapshot.baseFiles.length !== disk.files.length || snapshot.baseFiles.some((base, i) =>
    base.path !== disk.baseFiles?.[i].path || base.diskRevision !== disk.baseFiles[i].diskRevision)) return fallback
  const files = [...disk.files], omissions: string[] = []
  let environments = disk.environments
  for (const { path, lines, overlayFor } of snapshot.files) {
    const i = files.findIndex(f => f.path === path)
    const original = files[i]?.text.split('\n')
    const text = lines.map(line => typeof line === 'number' ? original[line] : line ?? omitted).join('\n')
    if (lines.includes(null)) omissions.push(path)
    if (overlayFor) {
      if (i !== -1 || disk.mount?.candidates?.some(name => name.toLowerCase() === path.toLowerCase()) ||
          !environments.some(e => e.id === overlayFor)) return fallback
      const id = 'local-' + files.length
      files.push({ id, path, text })
      environments = environments.map(e => e.id === overlayFor ? { ...e, fileIds: [...e.fileIds, id] } : e)
    } else files[i] = { ...files[i], text }
  }
  return { working: { ...disk, files, environments }, conflict: false, omissions }
}

type Ack = { project: Project; omissions: string[]; failure?: 'draftFailed' | 'draftOutdated' | 'diskChanged' }

export function useDraft(disk: Project, working: Project, channel: Channel | undefined, readOnly: boolean, t: Copy) {
  const [ack, setAck] = useState<Ack>(() => ({
    project: channel?.working ?? disk, omissions: channel?.omissions ?? []
  }))
  const [attempt, retry] = useState(0)
  const last = useRef<Project | undefined>(ack.project)
  const [sending, setSending] = useState(false)
  const queue = useRef(Promise.resolve())

  useEffect(() => {
    if (!channel || channel.conflict || readOnly) return
    let current = true
    const timer = window.setTimeout(() => {
      queue.current = queue.current.then(async () => {
        if (!current || last.current === working) return
        last.current = undefined
        setSending(true)
        try {
          const { omissions } = await channel.save(projectSnapshot(disk, working))
          last.current = working
          setAck({ project: working, omissions })
        } catch (error) {
          const failure = error === 'BASE_CHANGED' ? 'diskChanged' :
            error === 'REVISION_CONFLICT' ? 'draftOutdated' : 'draftFailed'
          setAck({ project: working, omissions: [], failure })
        } finally {
          setSending(false)
        }
      })
    }, 1000)
    return () => { current = false; clearTimeout(timer) }
  }, [channel, disk, working, readOnly, attempt])

  if (!channel) return
  if (channel.conflict) return { message: t.draftConflict, warning: true, local: working !== disk }
  if (sending || ack.project !== working) return { message: readOnly ? t.draftFailed : t.draftWaiting, local: true, warning: readOnly }
  if (ack.failure) return { message: t[ack.failure], local: true, warning: true,
    retry: ack.failure === 'draftFailed' ? () => retry(n => n + 1) : undefined }
  const excluded = ack.omissions.length > 0
  const changed = working.files.some((f, i) => f.text !== disk.files[i]?.text)
  const message = !changed ? '' : working === channel.working ? t.draftRestored : t.draftSaved
  return { message, omitted: ack.omissions.join(', '), local: excluded && working !== channel.working, warning: excluded }
}
