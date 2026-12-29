import { useState } from 'react'
import { ChevronDown, Lock, Search, SquareDashed, Unlock } from 'lucide-react'
import type { Copy } from '../../app/strings'
import type { Item } from '../workspace/analysis'
import type { Arrangement } from './layout'

type Props = {
  t: Copy; items: Item[]; count: number; locked: boolean; box: boolean
  refactor?: () => void
  selectBox: () => void; toggleLock: () => void; find: (item: Item) => void
  arrange: (mode: Arrangement, partial: boolean) => void
}

export function CanvasTools({ refactor, t, items, count, locked, box, selectBox, toggleLock, find, arrange }: Props) {
  const [menu, setMenu] = useState<'search' | 'arrange'>()
  const [partial, setPartial] = useState(false)
  const [query, setQuery] = useState('')
  const matches = items.filter(item => item.name.toLowerCase().includes(query.trim().toLowerCase()))
  const LockIcon = locked ? Unlock : Lock
  const title = locked ? t.unlockNodes : t.lockNodes
  function choose(item: Item) {
    setMenu(undefined)
    find(item)
  }
  return <div className="canvas-tools" onBlur={e => {
    if (!e.currentTarget.contains(e.relatedTarget)) setMenu(undefined)
  }} onKeyDown={e => { if (e.key === 'Escape') setMenu(undefined) }}>
    <button aria-label={t.searchNodes} title={t.searchNodes} aria-expanded={menu === 'search'}
      onClick={() => setMenu(menu === 'search' ? undefined : 'search')}><Search size={16}/></button>
    <button aria-label={t.boxSelect} title={t.boxSelect + ' (Shift)'} aria-pressed={box}
      onClick={() => { setMenu(undefined); selectBox() }}><SquareDashed size={16}/></button>
    <button aria-label={title} title={title} disabled={!count}
      onClick={() => { setMenu(undefined); toggleLock() }}><LockIcon size={16}/></button>
    <button aria-expanded={menu === 'arrange'} onClick={() => {
      setPartial(count > 1)
      setMenu(menu === 'arrange' ? undefined : 'arrange')
    }}>{t.arrange}<ChevronDown size={14}/></button>
    {refactor && <button className="refactor" onClick={refactor}>{t.refactor}</button>}
    {count > 1 && <span>{t.selectedNodes} {count}</span>}
    {menu === 'search' && <div className="tool-menu">
      <input autoFocus type="search" aria-label={t.searchNodes} placeholder={t.searchNodes}
        value={query} onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) choose(matches[0]) }}/>
      {!matches.length && <p>{t.noMatches}</p>}
      {matches.map(item => <button key={item.id} onClick={() => choose(item)}>
        <bdi>{item.name}</bdi><small>{t[item.kind]}</small>
      </button>)}
    </div>}
    {menu === 'arrange' && <div className="tool-menu" tabIndex={-1}>
      {(['vertical', 'horizontal', 'byNetwork'] as const).map(mode =>
        <button key={mode} disabled={partial && locked} onClick={() => {
          setMenu(undefined)
          arrange(mode, partial)
        }}>{t[mode]}</button>)}
      <label><input type="checkbox" checked={partial} disabled={!count}
        onChange={e => setPartial(e.target.checked)}/>{t.selectionOnly}</label>
    </div>}
  </div>
}
