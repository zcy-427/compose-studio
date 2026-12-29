import { useEffect, useRef, type ReactNode } from 'react'
import type { Copy } from '../../app/strings'

export function Panel({ title, children, actions, close, t, dismiss }: {
  title: string; dismiss?: string; children: ReactNode; actions?: ReactNode; close: () => void; t: Copy
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} className="studio-panel" onCancel={e => { e.preventDefault(); close() }}>
    <div className="import-body">
      <h2>{title}</h2>
      {children}
    </div>
    <footer><button onClick={close}>{dismiss ?? t.cancel}</button>{actions}</footer>
  </dialog>
}
