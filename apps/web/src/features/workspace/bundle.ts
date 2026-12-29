import { analyzeSource, evaluateEnvironment, credentialText, sourceLimits, type Output, type SourceFile }
  from '../../../../../packages/compose-core/src/index'
import { unzipSync } from 'fflate'
import { validKey, type Scope, type Session } from './sessionValues'
import type { Layout } from './history'
import type { Project, YamlResult } from './project'
import type { Policies, Policy } from './Protection'
import type { Rules } from '../../workers/problems.worker'

const manifest = '.compose-studio/project.json'
const limit = 1024 * 1024
const bytes = (s: string) => new TextEncoder().encode(s).length
export type Settings = {
  enabled: Record<string, string[]>; policies: Policies; rules: Record<string, Rules>; layout: Layout
}
type Association = { source?: string; keys: string[] }
type Manifest = {
  schemaVersion: 1; name: string; files: string[]; common: Association; layouts: Layout
  environments: (Policy & {
    id: string; files: string[]; profiles: string[]; rules: Rules; variables: Association
  })[]
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid project package')
}
function fields(value: object, names: string[]) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => names.includes(k)))
}
function label(s: string) {
  return typeof s === 'string' && s.trim() && s.length <= 255 &&
    !/[\\/:\x00-\x1f]/.test(s) && !credentialText(s)
}
function list(a: string[], valid: (s: string) => unknown) {
  check(Array.isArray(a) && a.every(s => typeof s === 'string' && valid(s)) && new Set(a).size === a.length)
}
function association(scope?: Scope): Association {
  const { source, keys = [], file = {}, manual = {} } = scope ?? {}
  return { source, keys: [...new Set([...keys, ...Object.keys(file), ...Object.keys(manual)])].sort() }
}

function resources(files: readonly SourceFile[]) {
  const names = new Set<string>()
  for (const f of files) {
    for (const { pathSegments: [group, name] } of analyzeSource(f).references) {
      if (typeof name === 'string' && typeof group === 'string' && ['services', 'networks', 'volumes'].includes(group)) {
        names.add(group.slice(0, -1) + ':' + name)
      }
    }
  }
  return names
}

// Both directions use the same schema. Resolve paths to fresh, local IDs
// only after checking all entries. Never spread an archive into editor state.
function restore(data: Manifest, sources: SourceFile[], nodes: Set<string>): Project {
  fields(data, ['schemaVersion', 'name', 'files', 'common', 'layouts', 'environments'])
  check(data.schemaVersion === 1 && label(data.name))
  const paths = new Map(sources.map(f => [f.path, f]))
  list(data.files, s => paths.has(s) && label(s))
  check(data.files.length === sources.length && sources.length > 0 && sources.length <= 50)
  const settings: Settings & { session: Session } = { enabled: {}, policies: {}, rules: {}, layout: {}, session: {} }
  function remember(id: string, a: Association) {
    fields(a, ['source', 'keys'])
    check(a.source === undefined || label(a.source))
    list(a.keys, k => validKey(k) && label(k))
    if (a.source || a.keys.length) settings.session[id] = { source: a.source, keys: a.keys }
  }
  remember('common', data.common)
  check(Array.isArray(data.environments) && data.environments.length && data.environments.length <= 50)
  const names = new Set<string>()
  const environments = data.environments.map(e => {
    fields(e, ['id', 'name', 'protected', 'preset', 'files', 'profiles', 'rules', 'variables'])
    const { id, name, preset, profiles, rules } = e
    check(typeof id === 'string' && /^[a-zA-Z][\w-]{0,63}$/.test(id) && id !== 'common' && !(id in settings.policies))
    check(label(name) && !names.has(name.trim().toLowerCase()))
    names.add(name.trim().toLowerCase())
    list(e.files, path => paths.has(path))
    check(e.files.length && typeof e.protected === 'boolean' && ['production', 'development', 'testPreset'].includes(preset))
    list(profiles, label)
    fields(rules, ['latestTag', 'noLimits', 'noRestart', 'noHealth'])
    check(Object.values(rules).every(v => ['off', 'advice', 'problemWarning'].includes(v)))
    settings.policies[id] = { name, protected: e.protected, preset }
    settings.enabled[id] = profiles
    settings.rules[id] = rules
    remember(id, e.variables)
    return { id, name, fileIds: e.files.map(path => paths.get(path)!.id) }
  })
  check(data.layouts && typeof data.layouts === 'object' && !Array.isArray(data.layouts))
  for (const [id, point] of Object.entries(data.layouts)) {
    check(nodes.has(id) && label(id.slice(id.indexOf(':') + 1)))
    fields(point, ['x', 'y', 'locked'])
    check([point.x, point.y].every(n => Number.isFinite(n) && Math.abs(n) <= 10_000_000))
    check(point.locked === undefined || typeof point.locked === 'boolean')
    settings.layout[id] = { x: point.x, y: point.y, locked: point.locked }
  }
  return { name: data.name, files: data.files.map(path => paths.get(path)!), environments, restored: settings }
}

export function projectManifest(project: Project, copies: Output[], settings: Settings): Output {
  const sources = copies.map((f, i) => ({ ...f, id: project.files[i].id }))
  const nodes = resources(sources)
  const paths = new Map(sources.map(f => [f.id, f.path]))
  const sizes = sources.map(f => bytes(f.text))
  check(sizes.every(n => n <= sourceLimits.bytes) && sizes.reduce((a, b) => a + b, 0) <= 5 * limit)
  // A profile chosen from an interpolated name could itself be a session value.
  for (const environment of project.environments) {
    if (!settings.enabled[environment.id]?.length) continue
    const { sources: origins } = evaluateEnvironment({ ...project, environment })
    check(!origins.some(o => o.pathSegments[2] === 'profiles' && o.chain.some(c => c.bindings.length)))
  }
  const data: Manifest = {
    schemaVersion: 1, name: project.name, files: copies.map(f => f.path),
    environments: project.environments.map(({ id, name, fileIds, variables }) => ({
      id, name, files: fileIds.map(fid => paths.get(fid)!), profiles: settings.enabled[id] ?? [],
      protected: settings.policies[id].protected, preset: settings.policies[id].preset,
      rules: settings.rules[id] ?? {}, variables: association(variables)
    })),
    common: association(project.common),
    layouts: Object.fromEntries(Object.entries(settings.layout).filter(([id]) => nodes.has(id))
      .map(([id, { x, y, locked }]) => [id, { x, y, locked }]))
  }
  const text = JSON.stringify(data, null, 2) + '\n'
  check(bytes(text) <= limit)
  restore(JSON.parse(text), sources, nodes)
  return { path: manifest, text, redacted: false }
}

export async function readBundle(file: File, readYaml: (files: File[]) => Promise<YamlResult>) {
  check(file.size <= 7 * limit)
  const seen = new Set<string>()
  let total = 0
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter({ name, originalSize, size, compression }) {
      const key = name.normalize().toLowerCase()
      check(!seen.has(key) && seen.size < 51)
      seen.add(key)
      check((compression === 0 && size === originalSize || compression === 8) && originalSize <= limit)
      if (name !== manifest) {
        check(label(name) && /\.ya?ml$/i.test(name) && !/^\.env\./i.test(name))
        total += originalSize
        check(total <= 5 * limit)
      }
      return true
    }
  })
  check(Object.hasOwn(entries, manifest) && seen.size === Object.keys(entries).length)
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entries[manifest]))
  if (typeof data?.schemaVersion === 'number' && data.schemaVersion > 1) return { reason: 'bundleVersion' } as const
  const files = Object.entries(entries).filter(([path]) => path !== manifest)
    .map(([path, content]) => new File([new Uint8Array(content)], path))
  const result = await readYaml(files)
  check('files' in result)
  return { bundle: restore(data, result.files, resources(result.files)) }
}
