import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateEnvironment, analyzeTopology, inspectMounts, previewRelation } from '@compose-studio/compose-core'

const sample = 'services:\n  web:\n    image: demo # keep\n  api: {image: test}\n  db: {image: demo}\nx-keep: [a, b]\n'
function project(text = sample) {
  return { files: [{ id: 'base', path: 'compose.yaml', text }], environmentId: 'dev',
    environments: [{ id: 'dev', fileIds: ['base'] }] }
}
const evaluate = (p, i = 0) => evaluateEnvironment({ ...p, environment: p.environments[i] })
const topology = p => analyzeTopology(evaluate(p))
const edit = { action: 'add', kind: 'dependency', service: 'web', name: 'api' }
function preview(p, data) {
  return previewRelation(p, { ...edit, file: p.files[0], ...data })
}
function apply(p, data = {}) {
  const before = structuredClone(p)
  const result = preview(p, data)
  assert.deepEqual(p, before)
  assert.ok(result, JSON.stringify(data))
  const { file, range } = result
  assert.equal(range.fileId, file.id)
  const i = p.files.findIndex(f => f.id === file.id)
  p.files[i] = file
  return topology(p).graph
}

test('默认依赖、条件更新、仅解除关系；拒绝重复、自依赖与间接环', () => {
  const p = project()
  const [d] = apply(p).dependencies
  assert.deepEqual([d.condition, d.restart, d.required], ['service_started', false, true])
  for (const data of [{}, { name: 'web' }, { service: 'api', name: 'web' }, { name: 'missing' }]) {
    assert.equal(preview(p, data), undefined)
  }
  apply(p, { service: 'api', name: 'db' })
  assert.equal(preview(p, { service: 'db', name: 'web' }), undefined)
  const [changed] = apply(p, { action: 'update', condition: 'service_healthy', required: false, restart: true }).dependencies
  assert.deepEqual([changed.condition, changed.required, changed.restart], ['service_healthy', false, true])
  const graph = apply(p, { action: 'remove' })
  assert.equal(graph.dependencies.length, 1)
  assert.equal(graph.services.length, 3)
  assert.match(p.files[0].text, /image: demo # keep/)
  assert.ok(p.files[0].text.endsWith('x-keep: [a, b]\n'))
})

test('已有环不自动删改，允许独立关系；保留带注释的关系原稿', () => {
  const p = project('services: {web: {depends_on: [api]}, api: {depends_on: [web]}, db: {image: test}}')
  const before = p.files[0].text
  assert.ok(topology(p).issues.some(i => i.code === 'DEPENDENCY_CYCLE'))
  assert.equal(p.files[0].text, before)
  assert.equal(apply(p, { service: 'db' }).dependencies.length, 3)
  const annotated = project('services:\n  web:\n    depends_on:\n      - api # keep\n  api: {}\n')
  assert.equal(preview(annotated, { action: 'remove' }), undefined)
})

test('独立声明、多网络成员、跨网提示与解除成员不删除网络', () => {
  const p = project()
  apply(p)
  for (const name of ['front', 'back']) {
    apply(p, { kind: 'network', action: 'declare', name })
    assert.equal(preview(p, { kind: 'network', action: 'declare', name }), undefined)
  }
  apply(p, { kind: 'network', name: 'front' })
  apply(p, { kind: 'network', name: 'back', service: 'api' })
  assert.ok(topology(p).issues.some(i => i.code === 'NO_SHARED_NETWORK'))
  const both = apply(p, { kind: 'network', name: 'back' })
  assert.deepEqual(both.memberships.filter(m => m.service === 'web').map(m => m.network), ['front', 'back'])
  assert.ok(!topology(p).issues.some(i => i.code === 'NO_SHARED_NETWORK'))
  assert.equal(preview(p, { kind: 'network', name: 'back' }), undefined)
  const graph = apply(p, { kind: 'network', name: 'back', action: 'remove' })
  assert.ok(graph.networks.some(n => n.name === 'back'))
  assert.ok(graph.memberships.some(m => m.service === 'api' && m.network === 'back'))
})

test('共享卷目标与读写、重复目标保护、非命名挂载盘点及解除关系', () => {
  const p = project()
  const volume = { name: 'data', kind: 'mount', path: '/data', readOnly: true }
  apply(p, { ...volume, action: 'declare' })
  apply(p, volume)
  apply(p, { ...volume, service: 'api' })
  assert.equal(preview(p, { ...volume, type: 'bind', name: './dir' }), undefined)
  const update = { ...volume, action: 'update', previous: '/data', path: '/cache', readOnly: false }
  const [changed] = apply(p, update).mounts
  assert.deepEqual([changed.target, changed.readOnly], ['/cache', false])
  for (const [type, name, path] of [['bind', './folder', '/folder'], ['bind', './config.yml', '/config.yml'],
    ['anonymous', '', '/state'], ['tmpfs', '', '/tmp']]) apply(p, { kind: 'mount', type, name, path })
  const all = inspectMounts(evaluate(p))
  assert.deepEqual(all.map(m => m.type), ['volume', 'bind', 'bind', 'anonymous', 'tmpfs', 'volume'])
  const graph = apply(p, { ...volume, action: 'remove', previous: '/cache' })
  assert.equal(graph.volumes.length, 1)
  assert.deepEqual(graph.mounts.map(m => m.service), ['api'])
  assert.equal(inspectMounts(evaluate(p)).length, 5)
})

test('导入独立 tmpfs、重复目标及长写法保留来源，不把匿名卷当作共享卷', () => {
  const p = project('services: {web: {volumes: ["./cfg:/cfg:ro","/cache","data:/old","data:/old:ro"], tmpfs: ["/tmp","/cfg"]}}\nvolumes: {data: {}}')
  const list = inspectMounts(evaluate(p))
  assert.deepEqual(list.map(m => m.type), ['bind', 'anonymous', 'volume', 'tmpfs', 'tmpfs'])
  assert.deepEqual(list.filter(m => m.duplicate).map(m => m.path), ['/cfg', '/old', '/cfg'])
  assert.equal(preview(p, { kind: 'mount', name: 'data', path: '/tmp' }), undefined)
})

test('共享文件默认不写；在开发覆盖层更新启动条件不影响生产', () => {
  const p = project(sample.replace('image: demo # keep', 'depends_on: [api]'))
  p.files.push({ id: 'dev', path: 'dev.yml', text: 'services: {}\n' })
  p.environments.push({ id: 'prod', fileIds: ['base'] })
  p.environments[0].fileIds.push('dev')
  const prod = evaluate(p, 1)
  const added = preview(p, { file: p.files[1], name: 'db' })
  assert.deepEqual(added.affected, ['dev'])
  assert.ok(!added.file.text.includes('api'))
  const update = { action: 'update', condition: 'service_completed_successfully', restart: true }
  assert.equal(preview(p, update), undefined)
  const graph = apply(p, { ...update, file: p.files[1] })
  assert.equal(graph.dependencies[0].condition, update.condition)
  assert.deepEqual(evaluate(p, 1), prod)
  assert.equal(preview(p, { action: 'remove', file: p.files[1] }), undefined)
})
