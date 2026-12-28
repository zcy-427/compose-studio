import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Layers, LogOut, PanelRightClose, PanelRightOpen } from 'lucide-react'
import { messages } from './app/strings'
import { Directories } from './features/workspace/Directories'
import { Workspace as WorkspaceView } from './features/workspace/Workspace'
import { PreferencesPanel } from './features/settings/Preferences'
import { request, loadWorkspace, type Failure, type Session, type Settings, type Preferences, type Workspace } from './storage/api'
import './app/style.css'

function App() {
  const [workspace, setWorkspace] = useState<Workspace>()
  const [locked, setLocked] = useState<Session>()
  const [problem, setProblem] = useState<Failure>()
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const pending = useRef(false)
  const prefs = workspace?.settings.preferences
  const t = messages[prefs?.language ?? 'zh-CN']
  const [inside, setInside] = useState(false)
  const [editorPrefs, setEditorPrefs] = useState(false)
  const expanded = inside ? editorPrefs : prefs?.panel === 'expanded'

  useEffect(() => {
    if (!workspace) setInside(false)
    if (!inside) setEditorPrefs(false)
  }, [workspace, inside])

  useEffect(() => {
    document.documentElement.lang = prefs?.language ?? 'zh-CN'
    document.documentElement.dataset.theme = prefs?.theme ?? 'light'
  }, [prefs])

  async function run(action: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    try {
      await action()
      setProblem(undefined)
      setUnconfirmed(false)
    } catch (e) {
      const reason = e === 'database' || e === 'offline' || e === 'conflict' || e === 'denied' ? e : 'unknown'
      if (reason === 'denied') setWorkspace(undefined)
      setProblem(reason)
    } finally {
      pending.current = false
      setBusy(false)
      setSaving(false)
    }
  }

  async function connect() {
    const session = await request<Session>('session')
    if (!session.granted) {
      setWorkspace(undefined)
      setLocked(session)
      return
    }
    setLocked(undefined)
    setWorkspace(await loadWorkspace(session))
  }

  const refresh = () => run(connect)
  useEffect(() => { void refresh() }, [])
  useEffect(() => {
    // Don't keep password sessions alive without interaction.
    if (!workspace || workspace.session.accessMode === 'password' || problem || busy) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void run(connect)
    }, 10000)
    return () => window.clearInterval(timer)
  }, [workspace, problem, busy])

  function change(values: Partial<Preferences>) {
    if (!workspace) return
    void run(async () => {
      setSaving(true)
      const { session, settings } = workspace
      try {
        const saved = await request<Settings>('settings', 'PATCH', session, {
          expectedRevision: settings.revision, preferences: { ...settings.preferences, ...values }
        })
        setWorkspace({ ...workspace, settings: saved })
      } catch (e) {
        setUnconfirmed(e !== 'conflict')
        throw e
      }
    })
  }

  return <>
    <header><div className="wrap row">
      <strong><Layers size={25}/>Compose Studio</strong>
      {workspace && !problem && <div className="actions">
        <span>{t[workspace.session.accessMode]}</span>
        {workspace.session.accessMode === 'password' && <button disabled={busy} onClick={() => run(async () => {
          await request('session', 'DELETE', workspace.session)
          setWorkspace(undefined)
          await connect()
        })}><LogOut size={16}/>{t.logout}</button>}
        <button disabled={busy} aria-label={expanded ? t.hide : t.show} title={expanded ? t.hide : t.show}
          onClick={() => inside ? setEditorPrefs(!expanded) : change({panel: expanded ? 'collapsed' : 'expanded'})}>
          {expanded ? <PanelRightClose size={19}/> : <PanelRightOpen size={19}/>}
        </button>
      </div>}
    </div></header>
    <main className={inside && !problem ? 'studio' : 'wrap'}>
      {problem ? <div className="prompt" role="alert">
        <h2>{t[problem]}</h2>
        {unconfirmed && <p>{t.unsure}</p>}
        <button className="primary" onClick={refresh} disabled={busy}>{problem === 'conflict' ? t.refresh : t.retry}</button>
      </div> : locked ? <form className="prompt" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const password = new FormData(form).get('password')
        form.reset()
        void run(async () => {
          setInvalid(false)
          try {
            await request('session', 'POST', locked, { password })
          } catch (e) {
            if (e !== 'denied') throw e
            setInvalid(true)
          }
          await connect()
        })
      }}>
        <h2>{t.unlock}</h2>
        <label>{t.secret}<input required name="password" type="password" autoComplete="current-password"/></label>
        {invalid && <p className="warning" role="alert">{t.invalid}</p>}
        <button disabled={busy} className="primary">{t.unlock}</button>
      </form> : !workspace && <p role="status">{t.loading}</p>}
      {workspace && prefs && <WorkspaceView t={t} paused={!!problem} dark={prefs.theme === 'dark'} home={!inside} setInside={setInside}
        directories={<Directories roots={workspace.roots} t={t} refresh={refresh} busy={busy}/>}
        preferences={expanded && <PreferencesPanel t={t} prefs={prefs} change={change} busy={busy} saving={saving}/>}/>}
    </main>
  </>
}

createRoot(document.getElementById('root')!).render(<App/>)
