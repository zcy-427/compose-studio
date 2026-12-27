import { Folder, FolderX, FolderPlus, RotateCw } from 'lucide-react'
import type { Copy } from '../../app/strings'
import type { Root } from '../../storage/api'

export function Directories({ roots, t, refresh, busy }: {
  roots: Root[]; t: Copy; refresh: () => void; busy: boolean
}) {
  return <section>
    <div className="row">
      <h2>{t.folders}</h2>
      <button disabled={busy} onClick={refresh}><RotateCw size={15}/>{t.refresh}</button>
    </div>
    {!roots.length ? <div className="empty">
      <FolderPlus size={46} strokeWidth={1.4}/>
      <h3>{t.empty}</h3>
      <p>{t.hint}</p>
      <details>
        <summary>{t.guide}</summary>
        <ol>
          <li>{t.step1}<code>{'[{"key":"work","name":"Work","mode":"RO"}]'}</code></li>
          <li>{t.step2}<code>- /srv/compose:/workspace/work:ro</code></li>
          <li>{t.step3}<code>docker compose -f deploy/compose.yaml up -d --force-recreate studio</code></li>
        </ol>
      </details>
    </div> : <table>
      <thead><tr><th>{t.name}</th><th>{t.access}</th><th>{t.status}</th></tr></thead>
      <tbody>{roots.map(r => <tr key={r.id}>
        <td><span>{r.available ? <Folder size={18}/> : <FolderX size={18}/>}{r.name}</span></td>
        <td>{r.available ? t[r.mode] : '—'}</td>
        <td className={r.available ? '' : 'warning'}>{r.available ? t.online : t.offlineRoot}</td>
      </tr>)}</tbody>
    </table>}
  </section>
}
