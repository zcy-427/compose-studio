import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Copy } from '../../app/strings'
import { request, type Session } from '../../storage/api'
import { recover, type Channel, type Receipt, type StoredDraft, type Written } from './drafts'
import { readMount } from './MountedProjects'
import { projectWorker, type Project, type YamlResult } from './project'

type Status = {
  generation: number; occupied: boolean; device: 'mobile' | 'desktop' | null
  lastActive: string | null; expiresAt: string | null; requested: boolean
}
type Grant = { lease: string | null; status: Status }
type Action = 'acquire' | 'request' | 'release' | 'check'
type View = { status?: Status; editing?: boolean; pending?: boolean; waiting?: boolean; lost?: boolean; failed?: boolean }

// Reapply the import limits to the new baseline before replacing the visible project.
async function reload(project: Project, session: Session) {
  const fresh = await readMount(project, session)
  if (fresh.mount?.mode !== 'RW') throw Error()
  const job = projectWorker()
  try {
    await new Promise<void>((resolve, reject) => {
      job.onmessage = ({ data }: MessageEvent<YamlResult>) => 'files' in data ? resolve() : reject()
      job.onerror = reject
      job.postMessage({ selected: fresh.files.map(f => new File([f.text], f.path)) })
    })
    return fresh
  } finally { job.terminate() }
}

// One lifecycle per open project, independent of the app's settings heartbeat.
// Credentials stay in this closure, never in the project, worker requests or exports.
export function useEditLease(initial: Project, session: Session, active: boolean, dirty: boolean, t: Copy) {
  const [loaded, setLoaded] = useState<{ project: Project; version: number; channel?: Channel }>({ project: initial, version: 0 })
  const [view, setView] = useState<View>({})
  const perform = useRef<(action: Action) => void>(() => {})
  const mount = initial.mount
  useEffect(() => {
    setView({})
    if (!mount || !active) return
    const { rootId, relativePath, id } = mount
    const entry = { rootId, relativePath }
    const tabId = crypto.randomUUID()
    const path = 'projects/' + id + '/lease'
    const query = '?' + new URLSearchParams(entry)
    let held: { lease: string; generation: number } | undefined
    let status: Status | undefined
    let waiting = false
    let lost = false
    let sequence = 0
    let deadline = 0
    let poll: number, expiry: number
    let disposed = false
    let interacted = false
    const activity = () => { interacted = true }

    function release(proof: NonNullable<typeof held>) {
      return request(path, 'DELETE', session, { entry, tabId, generation: proof.generation }, { lease: proof.lease })
    }
    function stop() {
      sequence++
      clearTimeout(poll)
      clearTimeout(expiry)
      deadline = 0
      lost ||= !!held
      held = undefined
      status = undefined
      if (!disposed) setView({ lost })
    }
    function schedule() {
      poll = window.setTimeout(() => run('check'), 4000)
    }
    function checkTime() {
      if (held && deadline && Date.now() >= deadline) {
        stop()
        schedule()
      }
    }
    async function run(action: Action) {
      const background = action === 'check' && !interacted
      interacted = false
      const turn = ++sequence
      const current = () => !disposed && sequence === turn
      clearTimeout(poll)
      if (action !== 'check') setView({ pending: true })
      try {
        if (action === 'release' && held) {
          const proof = held
          held = undefined
          clearTimeout(expiry)
          await release(proof)
          if (!current()) return
        }
        if ((action === 'acquire' || action === 'request') && status) {
          const grant = await request<Grant>(path + 's?takeover=' + (action === 'request'), 'POST', session,
            { entry, tabId, generation: status.generation })
          const proof = grant.lease && { lease: grant.lease, generation: grant.status.generation }
          if (!current()) {
            if (proof) void release(proof).catch(() => {})
            return
          }
          status = grant.status
          waiting = !proof
          if (proof) {
            held = proof
            const fresh = await reload(initial, session)
            if (!current()) return
            const endpoint = 'projects/' + id + '/draft'
            const claim = { entry, tabId, generation: proof.generation }
            const headers = { lease: proof.lease }
            const saved = await request<StoredDraft>(endpoint + '/open', 'POST', session,
              { claim, baseFiles: fresh.baseFiles }, headers)
            if (!current()) return
            const restored = recover(fresh, saved.snapshot)
            let expectedRevision = saved.revision
            const compare: Channel['compare'] = async baseFiles => {
              if (disposed || held !== proof || Date.now() >= deadline) throw Error()
              return request(endpoint + '/comparisons', 'POST', session, { claim, expectedRevision, baseFiles }, headers)
            }
            const save: Channel['save'] = async (snapshot, resolution) => {
              if (disposed || held !== proof || Date.now() >= deadline) throw Error()
              const result = await request<Receipt>(endpoint, 'PUT', session,
                { claim, expectedRevision, snapshot, resolution }, headers)
              if (held !== proof || disposed) throw Error()
              expectedRevision = result.revision
              return result
            }
            const write: Channel['write'] = async baseFiles => {
              if (disposed || held !== proof || Date.now() >= deadline) throw Error()
              const requestId = crypto.randomUUID()
              const result = await request<Written>('projects/' + id + '/saves', 'POST', session, {
                claim, expectedRevision, requestId, baseFiles, confirmations: [], risks: [], confirmedRiskIds: []
              }, headers)
              if (held !== proof || disposed || result.requestId !== requestId || result.state !== 'SAVED' ||
                  result.revision !== expectedRevision + 1 || result.results.length !== baseFiles.length ||
                  !baseFiles.every(f => result.results.some(r => r.path === f.path && r.fileId === f.fileId &&
                    r.state === 'WRITTEN' && r.diskRevision && r.diskRevision !== f.diskRevision)))
                throw Error()
              expectedRevision = result.revision
              return result
            }
            // A slow re-read must not enable editing under a grant that has since expired.
            const next = await renew(proof)
            if (!current()) return
            status = next
            lost = false
            setLoaded({ project: fresh, version: proof.generation,
              channel: { ...restored, save, write, compare, previous: saved.snapshot } })
          }
        } else {
          const next = held ? await renew(held) : await request<Status>(path + query, 'GET', undefined, undefined, { background })
          if (!current()) return
          status = next
          if (status.occupied && !status.requested) waiting = false
        }
        setView({ status, editing: !!held, waiting, lost })
      } catch {
        if (!current()) return
        if (held && action === 'acquire') {
          void release(held).catch(() => {})
          held = undefined
        }
        stop()
        setView({ lost, failed: true })
      }
      if (!disposed) schedule()

      async function renew(proof: NonNullable<typeof held>) {
        const start = Date.now()
        const next = await request<Status>(path, 'PUT', session,
          { entry, tabId, generation: proof.generation }, { lease: proof.lease, background })
        if (!current()) throw Error()
        const lifetime = Date.parse(next.expiresAt!) - Date.parse(next.lastActive!)
        deadline = start + lifetime
        if (!next.occupied || !(deadline > Date.now())) throw Error()
        clearTimeout(expiry)
        expiry = window.setTimeout(checkTime, Math.ceil(deadline - Date.now()) + 1)
        return next
      }
    }
    perform.current = run
    const offline = () => { stop(); schedule() }
    const online = () => { if (!status && !held) void run('check') }
    window.addEventListener('pointerdown', activity)
    window.addEventListener('keydown', activity)
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    window.addEventListener('pageshow', checkTime)
    document.addEventListener('visibilitychange', checkTime)
    void run('check')
    return () => {
      disposed = true
      if (held) void release(held).catch(() => {})
      stop()
      perform.current = () => {}
      window.removeEventListener('pointerdown', activity)
      window.removeEventListener('keydown', activity)
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
      window.removeEventListener('pageshow', checkTime)
      document.removeEventListener('visibilitychange', checkTime)
    }
  }, [initial, active])

  const { editing, status, pending, waiting, lost, failed } = view
  const readOnly = !!mount && (!active || !editing)
  function act(action: Action) {
    if (dirty && action === 'acquire' && !confirm(t.replaceLocal)) return
    if (dirty && action === 'release' && !confirm(t.releaseLocal)) return
    perform.current(action)
  }
  const occupied = status?.occupied
  const message = pending ? t.leaseWorking : editing ? status?.requested ? t.incomingTakeover : t.editingHere :
    !status ? (failed || lost ? t.leaseUnknown : t.leaseChecking) :
    occupied ? waiting ? t.waitForRelease : t.occupied : waiting ? t.handoffReady : t.readonly
  const bar = (feedback: ReactNode, save?: ReactNode) => mount && active && <div className="lease-bar">
    <span role="status" className={lost || failed || (editing && status?.requested) ? 'warning' : ''}>
      {!editing && occupied && t.readonly + ' · '}{editing && feedback && !status?.requested ? feedback : message}
      {editing && feedback && status?.requested && <> · {feedback}</>}
      {!editing && !pending && dirty && <>{status ? ' · ' : ' '}{t.localOnly}</>}
      {!editing && occupied && status.device && status.lastActive &&
        <> · {t[status.device]} · {t.lastActive} {new Date(status.lastActive).toLocaleTimeString(document.documentElement.lang)}</>}
    </span>
    {editing && save}
    {!pending && (!status ? <button onClick={() => act('check')}>{t.refreshLease}</button> :
      editing ? <button onClick={() => act('release')}>{t.releaseEdit}</button> :
      mount.mode === 'RW' && (occupied ?
        !waiting && <button onClick={() => act('request')}>{t.askEdit}</button> :
        <button onClick={() => act('acquire')}>{waiting ? t.takeEdit : t.startEdit}</button>))}
  </div>
  return { ...loaded, readOnly, bar }
}
