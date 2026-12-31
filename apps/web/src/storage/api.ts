export type Session = { accessMode: 'local' | 'password' | 'proxy'; granted: boolean; csrfToken: string }
export type Preferences = { language: 'zh-CN' | 'en'; theme: 'light' | 'dark'; panel: 'expanded' | 'collapsed' }
export type Settings = { revision: number; preferences: Preferences }
export type Root = { id: string; name: string; mode: 'RO' | 'RW'; available: boolean }
export type Workspace = { session: Session; settings: Settings; roots: Root[] }
export type Failure = 'database' | 'offline' | 'conflict' | 'denied' | 'unknown'

export async function request<T>(path: string, method = 'GET', session?: Session, data?: unknown,
    { lease, background }: { lease?: string; background?: boolean } = {}): Promise<T> {
  const response = await fetch('/api/v1/' + path, {
    method, cache: 'no-store', signal: AbortSignal.timeout(8500),
    headers: {
      ...(session ? { 'X-CSRF-TOKEN': session.csrfToken, 'Content-Type': 'application/json' } : {}),
      ...(lease ? { 'X-Edit-Lease': lease } : {}),
      ...(background ? { 'X-Studio-Background': '1' } : {})
    },
    body: JSON.stringify(data)
  }).catch(() => { throw 'offline' })
  if (response.status === 503) throw 'database'
  if (response.status === 422 && path.endsWith('/saves')) throw await response.json()
  if (!response.ok && /\/(draft|saves|draft\/comparisons)$/.test(path) && [400,403,409].includes(response.status)) {
    const { code, path: file } = await response.json()
    throw { code, file }
  }
  if (response.status === 409) {
    throw 'conflict'
  }
  if (response.status === 401 || response.status === 403) throw 'denied'
  if (!response.ok) throw 'unknown'
  return response.status === 204 ? undefined as T : response.json()
}

export async function loadWorkspace(session: Session): Promise<Workspace> {
  const settings = await request<Settings>('settings')
  const roots: Root[] = []
  let cursor: number | null = 0
  do {
    const page: {items: Root[]; nextCursor: number | null} = await request('roots?cursor=' + cursor)
    roots.push(...page.items)
    cursor = page.nextCursor
  } while (cursor !== null)
  return { session, settings, roots }
}
