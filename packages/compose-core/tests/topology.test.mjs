import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { analyzeTopology, evaluateEnvironment } from '@compose-studio/compose-core'

const read = path => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8')
const base = read('tests/fixtures/topology/services.yaml')
const overlay = read('tests/fixtures/topology/overlay.yaml')

function evaluate(...texts) {
  const files = texts.map((text, i) => ({ id: String(i), path: i + '.yaml', text }))
  return evaluateEnvironment({
    files, environment: { id: 'dev', fileIds: files.map(f => f.id) },
    localRevision: 7, variableGeneration: 2
  })
}

const edges = list => list.filter(e => e.state === 'active').map(e => [e.service, e.target])
const codes = result => result.issues.map(i => i.code)

test('三文件基准：web 依赖 api，api 挂载 data，隐式默认网络不产生依赖', () => {
  for (const env of ['dev', 'prod']) {
    const input = evaluate(read('docs/examples/compose.yaml'), read('docs/examples/compose.' + env + '.yaml'))
    const { graph, issues } = analyzeTopology(input)
    assert.deepEqual(issues, [])
    assert.deepEqual(edges(graph.dependencies), [['web', 'api']])
    assert.equal(graph.dependencies[0].condition, 'service_started')
    assert.deepEqual(graph.networks, [{ name: 'default', implicit: true }])
    assert.deepEqual(graph.memberships.map(m => [m.service, m.network]), [['web', 'default'], ['api', 'default']])
    assert.deepEqual(graph.volumes.map(v => v.name), ['data'])
    assert.deepEqual(graph.mounts.map(m => [m.service, m.volume, m.target, m.readOnly]),
      [['api', 'data', '/var/cache/nginx', false]])
  }
})

test('切换 profiles 复用同一份求值，保留原文、未启用节点和非必要依赖', () => {
  const input = evaluate(base, overlay)
  const before = structuredClone(input)
  const off = analyzeTopology(input)
  assert.equal(off.status, 'error')
  assert.deepEqual(off.graph.services.filter(s => !s.enabled).map(s => s.name), ['worker', 'trace'])
  assert.deepEqual(codes(off), ['INACTIVE_DEPENDENCY'])
  const [issue] = off.issues
  assert.equal(issue.target, 'worker')
  assert.equal(issue.ref.fileId, '1')
  assert.equal(issue.ref.line, 4)
  assert.equal(issue.ref.column, 7)
  assert.equal(overlay.slice(issue.ref.start, issue.ref.end), 'worker')
  assert.equal(issue.related[0].fileId, '0')
  assert.equal(issue.related[0].line, 17)
  assert.deepEqual(off.graph.dependencies.map(d => d.state),
    ['active', 'target-inactive', 'source-inactive', 'source-inactive'])

  const batch = analyzeTopology(input, ['batch'])
  assert.equal(batch.environmentId, 'dev')
  assert.equal(batch.localRevision, 7)
  assert.equal(batch.variableGeneration, 2)
  assert.deepEqual(batch.issues, [])
  assert.deepEqual(edges(batch.graph.dependencies), [['web', 'api'], ['web', 'worker'], ['worker', 'api']])
  assert.equal(batch.graph.dependencies[2].restart, true)
  assert.equal(batch.graph.dependencies[3].required, false)
  assert.equal(batch.graph.dependencies[3].state, 'target-inactive')

  const debug = analyzeTopology(input, ['debug'])
  assert.ok(debug.graph.services.every(s => s.enabled))
  assert.deepEqual(debug.graph, analyzeTopology(input, ['*']).graph)
  assert.equal(debug.graph.dependencies[3].state, 'active')
  assert.deepEqual(analyzeTopology(input), off)
  assert.deepEqual(input, before)
})

test('跨文件混合长短写法保留成员及原下标，目录和匿名卷不冒充命名卷', () => {
  const { graph } = analyzeTopology(evaluate(base, overlay), ['batch'])
  const web = graph.memberships.filter(m => m.service === 'web')
  assert.deepEqual(web.map(m => [m.network, m.ref.fileId]), [['front', '0'], ['back', '1']])
  assert.deepEqual(web[0].ref.pathSegments, ['services', 'web', 'networks', 0])
  assert.deepEqual(graph.dependencies[0].ref.pathSegments, ['services', 'web', 'depends_on', 0])
  assert.equal(graph.mounts.length, 1)
  assert.equal(graph.mounts[0].volume, 'data')
  assert.equal(graph.mounts[0].readOnly, true)
  assert.equal(graph.networks.some(n => n.name === 'default'), false)
})

test('反向合并和重复短写不丢失依赖或把同一项画两次', () => {
  const result = analyzeTopology(evaluate(overlay, base, base), ['debug'])
  assert.deepEqual(result.issues, [])
  const web = result.graph.dependencies.filter(d => d.service === 'web')
  assert.deepEqual(web.map(d => d.target), ['worker', 'api'])
  assert.deepEqual(result.graph.memberships.filter(m => m.service === 'web').map(m => m.network),
    ['back', 'front'])
})

test('无效服务、网络和命名卷均定位到原引用；失效边不删除，不追加猜测的跨网风险', () => {
  const text = `services:
  web:
    depends_on: [api, absent]
    networks:
      missing-net: {}
    volumes:
      - type: volume
        source: missing-data
        target: /data
  api: {}
`
  const result = analyzeTopology(evaluate(text))
  assert.deepEqual(codes(result), ['MISSING_SERVICE', 'MISSING_NETWORK', 'MISSING_VOLUME'])
  for (const problem of result.issues) {
    assert.equal(problem.severity, 'error')
    assert.equal(problem.ref.fileId, '0')
    assert.equal(problem.ref.localRevision, 7)
    assert.equal(text.slice(problem.ref.start, problem.ref.end), problem.target)
  }
  assert.deepEqual(result.graph.dependencies.map(e => e.state), ['active', 'missing'])
  assert.equal(result.graph.memberships[0].state, 'missing')
  assert.equal(result.graph.mounts[0].state, 'missing')
})

test('只检查启用关系；环路给出真实闭合路径、闭合边与其余边的位置', () => {
  const text = `services:
  a: {depends_on: [b]}
  b: {depends_on: [c]}
  c: {profiles: [test], depends_on: [a]}
  d: {depends_on: [d]}
`
  const input = evaluate(text)
  const off = analyzeTopology(input)
  assert.deepEqual(codes(off), ['INACTIVE_DEPENDENCY', 'DEPENDENCY_CYCLE'])
  assert.deepEqual(off.issues[1].cycle, ['d', 'd'])
  const on = analyzeTopology(input, ['test'])
  assert.deepEqual(on.issues.map(i => i.cycle), [['a', 'b', 'c', 'a'], ['d', 'd']])
  assert.equal(on.issues[0].ref.line, 4)
  assert.deepEqual(on.issues[0].related.map(r => r.line), [2, 3])
  assert.equal(on.graph.dependencies.length, 4)
})

test('共享前置不构成环；网络成员只用于风险判断，双方无共同网络为警告', () => {
  const text = `services:
  web: {depends_on: [api, cache], networks: [front]}
  api: {depends_on: [db], networks: [front, back]}
  cache: {depends_on: [db], networks: [back]}
  db: {networks: [back]}
  observer: {networks: [front, back]}
networks: {front: {}, back: {}}
`
  const result = analyzeTopology(evaluate(text))
  assert.equal(result.graph.dependencies.length, 4)
  assert.deepEqual(codes(result), ['NO_SHARED_NETWORK'])
  const [issue] = result.issues
  assert.equal(issue.severity, 'warning')
  assert.equal(issue.service, 'web')
  assert.equal(issue.target, 'cache')
  assert.equal(text.slice(issue.ref.start, issue.ref.end), 'cache')
  assert.deepEqual(issue.related.map(r => text.slice(r.start, r.end)), ['front', 'back'])
})

test('未启用的服务不触发失效引用，必要和可选依赖保持各自的属性', () => {
  const input = evaluate(`services:
  worker:
    profiles: [batch]
    depends_on:
      cache: {condition: service_healthy, required: false}
      job: {condition: service_completed_successfully}
    volumes: [missing:/app]
  job: {}
`)
  assert.deepEqual(analyzeTopology(input).issues, [])
  const { graph, issues } = analyzeTopology(input, ['batch'])
  assert.deepEqual(issues.map(i => i.code), ['MISSING_VOLUME'])
  assert.deepEqual(graph.dependencies.map(d => [d.condition, d.required, d.state]), [
    ['service_healthy', false, 'missing'], ['service_completed_successfully', true, 'active']
  ])
})

test('显式引用服务的启动依赖与网络成员分开，外部容器不作为服务', () => {
  const input = evaluate(`services:
  api: {}
  web: {links: ["api:alias"]}
  sidecar: {network_mode: "service:api"}
  copy: {volumes_from: ["container:other", "api:ro"]}
`)
  const { graph, issues } = analyzeTopology(input)
  assert.deepEqual(issues, [])
  assert.deepEqual(graph.dependencies.map(d => [d.kind, d.target]), [
    ['links', 'api'], ['network_mode', 'api'], ['volumes_from', 'api']
  ])
  assert.ok(graph.memberships.every(m => m.service !== 'sidecar'))
})

test('求值失败不返回空图冒充成功，无法解释的声明标为未验证', () => {
  const failed = analyzeTopology(evaluate('services: ['))
  assert.equal(failed.graph, null)
  assert.equal(failed.status, 'error')
  assert.deepEqual(codes(failed), ['YAML_SYNTAX_ERROR'])
  const unknown = analyzeTopology(evaluate('services: {api: {profiles: invalid}}'))
  assert.equal(unknown.status, 'unverified')
  assert.deepEqual(codes(unknown), ['UNSUPPORTED_RELATION'])
})
