import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Policies } from './Protection'
import type { Report } from '../../workers/problems.worker'
import type { Copy } from '../../app/strings'
import { projectWorker, type Project } from './project'
import type { checkSaveSources } from '../../../../../packages/compose-core/src/index'

type Line = string | number | null
type Change = { path: string; overlayFor: string | null; lines: Line[] }
type Scope = { paths: string[]; guarded: boolean }
type Snapshot = { baseFiles: NonNullable<Project['baseFiles']>; files: Change[]; scopes?: Scope[] }
type Target = Snapshot['baseFiles'][number] & { fileId: string }
export type Written = { requestId: string; state: 'SAVED'; revision: number; results: (Target & { state: 'WRITTEN' })[] }
export type StoredDraft = { revision: number; snapshot: Snapshot | null }
export type Receipt = { revision: number; omissions: string[] }
export type Comparison = { comparisonId: string; files: (Snapshot['baseFiles'][number] & { text: string | null })[] }
export type Choice = 'local' | 'disk' | 'merge' | 'restore' | 'delete'
export type Resolution = { comparisonId: string; decisions: { path: string; choice: Choice }[] }
export type Channel = {
  working: Project
  conflict: boolean
  omissions: string[]
  previous: Snapshot | null
  compare: (files: Snapshot['baseFiles']) => Promise<Comparison>
  save: (snapshot: Snapshot, resolution?: Resolution) => Promise<Receipt>
  write: (targets: Target[]) => Promise<Written>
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

export function projectSnapshot(disk: Project, working: Project, policies: Policies): Snapshot {
  const files: Change[] = []
  for (const { id, path, text } of working.files) {
    const base = disk.files.find(f => f.path === path)
    if (base?.text === text && disk.baseFiles?.find(f => f.path === path)?.diskRevision !== null) continue
    const overlayFor = base ? null : working.environments.find(e => e.fileIds.includes(id))!.id
    if (!base && (privateText.test(path) || !/^[a-z0-9][a-z0-9_.-]{0,240}\.ya?ml$/i.test(path))) throw Error()
    files.push({ path, overlayFor, lines: projectLines(base?.text, text) })
  }
  const scopes = files.some(f => f.overlayFor) ? undefined : working.environments.map(e => ({
    paths: e.fileIds.map(id => working.files.find(f => f.id === id)!.path),
    guarded: policies[e.id].protected
  }))
  return { baseFiles: disk.baseFiles!, files, scopes }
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

type Reason = 'diskChanged' | 'draftOutdated' | 'saveReadOnly' | 'saveMount' | 'saveOutside' | 'saveLost' |
  'saveDeleted' | 'saveExists' | 'saveUnsafe' | 'saveConflict'

function problem(error: unknown) {
  const { code, file } = (error ?? {}) as { code?: string; file?: string }
  const reasons: Record<string, Reason> = {
    BASE_CHANGED: 'diskChanged', DISK_CONFLICT: 'saveConflict', FILE_DELETED: 'saveDeleted',
    REVISION_CONFLICT: 'draftOutdated', TARGET_EXISTS: 'saveExists', TARGET_UNAVAILABLE: 'saveOutside',
    OUTSIDE_PROJECT: 'saveOutside', ENTRY_UNAVAILABLE: 'saveMount', READ_ONLY: 'saveReadOnly',
    LEASE_LOST: 'saveLost', UNSAFE_SOURCE: 'saveUnsafe'
  }
  return { code, file, reason: reasons[code ?? ''] }
}

type Ack = {
  project: Project; omissions: string[]; attempt?: number; snapshot?: Snapshot; policies?: Policies
  failure?: 'draftFailed' | Reason; file?: string
}
type Checks = { report?: Report; policies: Policies; pending: boolean; failed?: boolean }
type Location = { fileId: string; line: number; column: number; offset?: number }
type Outcome = { project: Project; file?: string; syntax?: Location[]; message: Reason | 'diskUpdated' | 'saveBlocked' | 'saveProtected' | 'saveSyntax' |
  'saveFailed' | 'saveUnknown' | 'saveConflict' }

// A draft can contain omitted lines. Inspect the actual editor buffers, not
// reconstructed text or a filtered report, and bind the result to this PUT.
function useSaveSyntax(ack: Ack | undefined) {
  type Reply = ReturnType<typeof checkSaveSources>
  const [reply, setReply] = useState<{ snapshot: Snapshot; result: Reply }>()
  useEffect(() => {
    if (!ack?.snapshot) return
    const { snapshot } = ack
    const targets = new Set(snapshot.files.map(f => f.path))
    const job = projectWorker()
    const fail = () => setReply({ snapshot, result: { issues: [], incomplete: true } })
    job.onerror = fail
    job.onmessage = ({ data }: MessageEvent<Reply | { failed: true }>) => {
      if ('failed' in data) fail()
      else setReply({ snapshot, result: data })
    }
    job.postMessage({ saveSources: ack.project.files.filter(f => targets.has(f.path)) })
    return () => job.terminate()
  }, [ack])
  return reply && reply.snapshot === ack?.snapshot ? reply.result : undefined
}

function checkBatch(snapshot: Snapshot, checks: Checks, working: Project): Outcome['message'] | undefined {
  if (!snapshot.scopes || snapshot.files.some(f => f.lines.includes(null))) return 'saveUnsafe'
  const affected = new Set(working.environments.filter((_, i) =>
    snapshot.files.some(f => snapshot.scopes![i].paths.includes(f.path))).map(e => e.id))
  if (snapshot.scopes.some((s, i) => s.guarded && affected.has(working.environments[i].id))) return 'saveProtected'
  if (checks.failed || checks.report?.failed || checks.report?.problems.some(p => affected.has(p.env) &&
      (p.level === 'problemError' || p.level === 'unverified'))) return 'saveBlocked'
}

export function useDraft(disk: Project, working: Project, channel: Channel | undefined, readOnly: boolean,
    t: Copy, checks: Checks, setDisk: (next: Project) => void) {
  const [ack, setAck] = useState<Ack>(() => ({
    project: channel?.working ?? disk, omissions: channel?.omissions ?? []
  }))
  const [attempt, retry] = useState(0)
  const [requested, request] = useState(false)
  const [writing, setWriting] = useState(false)
  const [outcome, setOutcome] = useState<Outcome>()
  const [sending, setSending] = useState(false)
  const last = useRef<Project | undefined>(ack.project)
  const queue = useRef(Promise.resolve())
  const { policies, report, failed, pending } = checks
  const syntax = useSaveSyntax(requested && ack.attempt === attempt && ack.project === working &&
    ack.policies === policies ? ack : undefined)
  const changed = working.files.some((f, i) => f.text !== disk.files[i]?.text || disk.baseFiles?.[i]?.diskRevision === null)

  // A manual save bypasses the idle timer, not the ordered draft channel.
  // Pause autosave in flight: later edits need the *returned* disk baseline.
  useLayoutEffect(() => {
    if (!channel || channel.conflict || readOnly || writing) return
    let current = true
    const timer = window.setTimeout(() => {
      queue.current = queue.current.then(async () => {
        if (!current || !requested && last.current === working) return
        last.current = undefined
        setSending(true)
        try {
          const snapshot = projectSnapshot(disk, working, policies)
          const { omissions } = await channel.save(snapshot)
          last.current = working
          setAck({ project: working, omissions, attempt, snapshot, policies })
        } catch (error) {
          const { reason, file } = problem(error)
          setAck({ project: working, omissions: [], failure: reason ?? 'draftFailed', file })
          if (current) request(false)
        } finally {
          setSending(false)
        }
      })
    }, requested ? 0 : 1000)
    return () => { current = false; clearTimeout(timer) }
  }, [channel, disk, working, readOnly, attempt, requested, writing, policies])

  useEffect(() => {
    if (!requested || writing) return
    if (readOnly || !changed || !channel) { request(false); return }
    if (sending || !syntax || !ack.snapshot) return
    if (syntax.issues.length) {
      request(false)
      setOutcome({ project: working, message: 'saveSyntax', syntax: syntax.issues })
      return
    }
    if (!failed && (!report || report.pending || pending)) return
    const snapshot = ack.snapshot
    const blocked = channel.omissions.length ? 'saveUnsafe' : syntax.incomplete ? 'saveBlocked' : checkBatch(snapshot, checks, working)
    request(false)
    if (blocked) {
      setOutcome({ project: working, message: blocked, file: ack.omissions[0] ?? channel.omissions[0] ??
        snapshot.files.find(f => f.overlayFor)?.path })
      return
    }
    const targets = snapshot.files.map(({ path }) => ({
      ...snapshot.baseFiles.find(b => b.path === path)!, fileId: working.files.find(f => f.path === path)!.id
    }))
    setWriting(true)
    channel.write(targets).then(({ results }) => {
      const baseFiles = snapshot.baseFiles.map(base => {
        const updated = results.find(r => r.path === base.path)
        return updated ? { path: base.path, diskRevision: updated.diskRevision } : base
      })
      setDisk({ ...working, baseFiles })
      setOutcome({ project: working, message: 'diskUpdated' })
    }).catch(error => {
      const { reason, code, file } = problem(error)
      if (code === 'YAML_SYNTAX_ERROR') {
        setOutcome({ project: working, message: 'saveSyntax', syntax: error.issues ?? [error] })
        return
      }
      const message = reason ?? (code === 'PROTECTION_PENDING' ? 'saveProtected' :
        code === 'CHECK_INCOMPLETE' || code === 'RISK_CONFIRMATION_REQUIRED' ? 'saveBlocked' :
        code === 'WRITE_FAILED' || code === 'MODIFICATION_SET_MISMATCH' ? 'saveFailed' : 'saveUnknown')
      setOutcome({ project: working, message, file })
    }).finally(() => setWriting(false))
  }, [requested, writing, readOnly, changed, channel, sending, ack, syntax, working, checks, setDisk])

  if (!channel) return
  const busy = writing || requested
  const save = !busy && !readOnly && changed && !channel.conflict && outcome?.message !== 'saveUnknown'
    ? () => { setOutcome(undefined); retry(n => n + 1); request(true) } : undefined
  const resolve = async (baseline: Project, next: Project, resolution: Resolution) => {
    if (resolution.decisions.some(d => d.choice === 'delete' && working.environments.some(e =>
      policies[e.id].protected && e.fileIds.some(id => working.files.find(f => f.id === id)?.path === d.path))))
      throw Error(t.saveProtected)
    const snapshot = projectSnapshot(baseline, next, policies)
    if (snapshot.files.some(f => f.lines.includes(null) || f.overlayFor) || channel.omissions.length) throw Error(t.saveUnsafe)
    try {
      await channel.save(snapshot, resolution)
    } catch (error) {
      throw Error(t[problem(error).reason ?? 'compareAgain'])
    }
    setDisk(baseline)
    last.current = next
    setAck({ project: next, omissions: [] })
    setOutcome(undefined)
    if (snapshot.files.length) { retry(n => n + 1); request(true) }
  }
  const compare = (reason?: string) => !readOnly && ['diskChanged','saveConflict','saveDeleted'].includes(reason ?? '')
  if (channel.conflict) return { message: t.draftConflict, warning: true, local: working !== disk, compare: true }
  if (busy) return { message: t.savingProject, local: true }
  if (sending || ack.project !== working)
    return { save, message: readOnly ? t.draftFailed : t.draftWaiting, local: true, warning: readOnly }
  if (ack.failure) return { save, message: t[ack.failure], local: true, warning: true, file: ack.file,
    compare: compare(ack.failure), resolve,
    retry: ack.failure === 'draftFailed' ? () => retry(n => n + 1) : undefined }
  const excluded = ack.omissions.length > 0
  const result = outcome?.project === working || outcome?.message === 'saveUnknown' ? outcome.message : undefined
  const message = result ? t[result] : !changed ? '' : working === channel.working ? t.draftRestored : t.draftSaved
  return { save, message, file: result && outcome?.file, syntax: result === 'saveSyntax' ? outcome?.syntax : undefined,
    compare: compare(result), resolve,
    omitted: ack.omissions.join(', '), local: excluded && working !== channel.working,
    warning: excluded || !!result && result !== 'diskUpdated' }
}
