import { useEffect, useMemo, useRef, useState } from 'react'
import type { Copy } from '../../app/strings'
import type { Level, Report, Rules, Scan } from '../../workers/problems.worker'
import type { Range, Candidate } from './analysis'
import type { Project } from './project'
import { Panel } from './Panel'
import type { Policies } from './Protection'

const levels: Level[] = ['problemError', 'problemWarning', 'advice', 'unverified']
const optimizations = ['latestTag', 'noHealth', 'noRestart', 'noLimits'] as const

export function useProblems(project: Project, env: string, enabled: Record<string, string[]>, policies: Policies) {
  const [rules, setRules] = useState<Record<string, Rules>>(project.restored?.rules ?? {})
  const [ignored, setIgnored] = useState<string[]>([])
  const [full, setFull] = useState(0)
  const [reply, setReply] = useState<{ request: Scan; report: Report }>()
  const worker = useRef<Worker | null>(null)
  const counter = useRef(0)
  useEffect(() => {
    worker.current = new Worker(new URL('../../workers/problems.worker.ts', import.meta.url), { type: 'module' })
    return () => worker.current?.terminate()
  }, [])
  const request = useMemo<Scan>(() => ({
    ...project, environments: project.environments.map(e => ({ ...e, profiles: enabled[e.id] })),
    environmentId: env, localRevision: 0, variableGeneration: 0, rules, policies, full: false
  }), [project, env, enabled, rules, policies, full])
  const prior = useRef(0)
  useEffect(() => {
    const job = worker.current!
    const revision = ++counter.current
    const timer = setTimeout(() => {
      job.onmessage = ({ data }: MessageEvent<Report>) => {
        if (data.localRevision !== revision) return
        setReply({ request, report: data })
        if (!data.pending && !data.failed) setIgnored(old => old.filter(k => data.problems.some(p => p.ignore === k)))
      }
      job.onerror = () => setReply({ request, report: { localRevision: revision, problems: [], failed: true, pending: false } })
      job.postMessage({ ...request, localRevision: revision, variableGeneration: revision, full: full !== prior.current })
      prior.current = full
    }, 180)
    return () => { clearTimeout(timer); job.onmessage = null }
  }, [request])
  const report = reply?.request === request ? reply.report : undefined
  const problems = report?.problems.filter(p => !p.ignore || !ignored.includes(p.ignore)) ?? []
  return { report, problems, ignored, setIgnored, rules, setRules, rescan: () => setFull(n => n + 1) }
}

export function Problems({ readOnly, state, t, project, env, close, locate, apply }: {
  readOnly: boolean; state: ReturnType<typeof useProblems>; t: Copy; project: Project; env: string; close: () => void
  locate: (id: string, range: Range) => void; apply: (id: string, candidate: Candidate) => void
}) {
  const { problems, report, ignored, setIgnored, rules, setRules } = state
  const [environment, selectEnv] = useState(env)
  const [file, selectFile] = useState('')
  const [service, selectService] = useState('')
  const [level, selectLevel] = useState('')
  const [preview, setPreview] = useState<{ key: string; revision: number }>()
  const services = [...new Set(problems.flatMap(p => p.refs.flatMap(r => r.service ? [r.service] : [])))]
  const visible = problems.filter(p => (!environment || p.env === environment) && (!level || p.level === level) &&
    (!service || p.refs.some(r => r.service === service)) && (!file || p.refs.some(r => r.fileId === file)))
  const path = (id: string) => project.files.find(f => f.id === id)!.path
  function filter(label: string, selected: string, select: (s: string) => void, values: string[][]) {
    return <select aria-label={label} value={selected} onChange={e => select(e.target.value)}>
      <option value="">{label} · {t.allItems}</option>
      {values.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  }
  return <Panel title={t.problems} close={close} t={t} dismiss={t.done}
    actions={<button onClick={state.rescan}>{t.checkAll}</button>}>
    <div className="panel-row">
      {filter(t.environment, environment, selectEnv, project.environments.map(e => [e.id, e.name]))}
      {filter(t.problemFile, file, selectFile, project.files.map(f => [f.id, f.path]))}
      {filter(t.service, service, selectService, services.map(n => [n, n]))}
      {filter(t.level, level, selectLevel, levels.map(k => [k, t[k]]))}
    </div>
    {report?.failed ? <p className="warning">{t.failed}</p> : !report || report.pending ?
      <p>{t.checking}</p> : !visible.length && <p>{t.noResults}</p>}
    {visible.map(p => <div className="entries problem" key={p.key}>
      <h3 className={p.level === 'problemError' ? 'warning' : ''}>
        {t[p.level]} · {t[p.code]} {p.detail}
      </h3>
      <div className="panel-row">
        {project.environments.find(e => e.id === p.env)!.name}
        {p.refs.map((ref, i) => <button key={i} onClick={() => locate(p.env, ref)}>
          {ref.service} {path(ref.fileId)}:{ref.line ?? 1}:{ref.column ?? 1}
        </button>)}
        {p.ignore && <button onClick={() => setIgnored([...ignored, p.ignore!])}>{t.ignore}</button>}
        {!readOnly && p.fix && <button onClick={() => setPreview({ key: p.key, revision: report!.localRevision })}>{t.previewFix}</button>}
      </div>
      {!readOnly && preview?.key === p.key && preview.revision === report?.localRevision && p.fix && <>
        <b>{p.fix.service} · {p.fix.candidate.file.path}</b>
        <pre>{'− ' + p.fix.before + '\n+ ' + p.fix.after}</pre>
        <div className="panel-row"><button className="primary" onClick={() => apply(p.env, p.fix!.candidate)}>{t.applyFix}</button></div>
      </>}
    </div>)}
    {!readOnly && environment && <details><summary>{t.optimizeRules}</summary>
      <div className="entries">{optimizations.map(k => <label key={k}>{t[k]}
        <select value={rules[environment]?.[k] ?? ''} onChange={e => setRules({ ...rules,
          [environment]: { ...rules[environment], [k]: e.target.value || undefined } })}>
          <option value="">{t.preset}</option>
          {(['off', 'advice', 'problemWarning'] as const).map(l => <option key={l} value={l}>{t[l]}</option>)}
        </select>
      </label>)}</div>
    </details>}
    {!!ignored.length && <button onClick={() => setIgnored([])}>{t.restoreIgnored} · {ignored.length}</button>}
  </Panel>
}
