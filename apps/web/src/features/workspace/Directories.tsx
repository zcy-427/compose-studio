import { FolderPlus, RotateCw } from 'lucide-react'
import type { Copy } from '../../app/strings'

export function Directories({ t, refresh, busy }: {
  t: Copy; refresh: () => void; busy: boolean
}) {
  return <section>
    <div className="row">
      <h2>{t.folders}</h2>
      <button disabled={busy} onClick={refresh}><RotateCw size={15}/>{t.refresh}</button>
    </div>
    <div className="empty">
      <FolderPlus size={46} strokeWidth={1.4}/>
      <h3>{t.empty}</h3>
      <p>{t.hint}</p>
    </div>
  </section>
}
