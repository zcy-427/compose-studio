import { Moon, Sun } from 'lucide-react'
import type { Copy } from '../../app/strings'
import type { Preferences } from '../../storage/api'

export function PreferencesPanel({ prefs, change, t, busy, saving }: {
  prefs: Preferences; change: (value: Partial<Preferences>) => void; t: Copy; busy: boolean; saving: boolean
}) {
  return <aside>
    <h2>{t.prefs}</h2>
    <fieldset disabled={busy}>
      <legend>{t.language}</legend>
      <div className="choices">
        <button aria-pressed={prefs.language === 'zh-CN'} onClick={() => change({language: 'zh-CN'})}>简体中文</button>
        <button aria-pressed={prefs.language === 'en'} onClick={() => change({language: 'en'})}>English</button>
      </div>
    </fieldset>
    <fieldset disabled={busy}>
      <legend>{t.theme}</legend>
      <div className="choices">
        <button aria-pressed={prefs.theme === 'light'} onClick={() => change({theme: 'light'})}><Sun size={16}/>{t.light}</button>
        <button aria-pressed={prefs.theme === 'dark'} onClick={() => change({theme: 'dark'})}><Moon size={16}/>{t.dark}</button>
      </div>
    </fieldset>
    <p role="status">{saving ? t.pending : t.shared}</p>
  </aside>
}
