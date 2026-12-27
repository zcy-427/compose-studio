import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { analyzePorts, evaluateEnvironment } from '@compose-studio/compose-core'

function example(id, path) {
  return { id, path, text: readFileSync(new URL('../../../docs/examples/' + path, import.meta.url), 'utf8') }
}
const examples = [
  example('base', 'compose.yaml'), example('dev', 'compose.dev.yaml'),
  example('prod', 'compose.prod.yaml'), example('fixed', 'compose.dev.fixed.yaml')
]
const endpoint = '127.0.0.1:8080:80'

function evaluate(files, id, fileIds, manual = {}) {
  return evaluateEnvironment({
    files, environment: { id, fileIds, variables: { manual } },
    localRevision: 5, variableGeneration: 2
  })
}

function services(definitions, manual) {
  const text = JSON.stringify({ services: definitions })
  return evaluate([{ id: 'main', path: 'compose.yaml', text }], 'dev', ['main'], manual)
}

function compare(other, manual) {
  return analyzePorts(services({ web: { ports: [endpoint] }, api: { ports: [other] } }, manual))
}

test('开发只报一条冲突，两个位置分别指向基础与开发文件；生产和修复样例无冲突', () => {
  const result = analyzePorts(evaluate(examples, 'dev', ['base', 'dev']))
  assert.equal(result.environmentId, 'dev')
  assert.equal(result.localRevision, 5)
  assert.equal(result.variableGeneration, 2)
  assert.equal(result.status, 'conflict')
  assert.equal(result.issues.length, 1)
  const [issue] = result.issues
  assert.equal(issue.code, 'PORT_CONFLICT')
  assert.equal(issue.severity, 'error')
  assert.equal(issue.sessionOnly, false)
  assert.deepEqual(issue.facts, {
    hostIp: '127.0.0.1', published: 8080, protocol: 'tcp', services: ['api', 'web']
  })
  const locations = [issue.ref, ...issue.related]
  assert.deepEqual(locations.map(r => [r.service, r.fileId, r.line, r.column]),
    [['web', 'base', 5, 9], ['api', 'dev', 4, 9]])
  for (const ref of locations) {
    const file = examples.find(f => f.id === ref.fileId)
    assert.equal(file.text.slice(ref.start, ref.end), '"' + endpoint + '"')
    assert.equal(ref.localRevision, 5)
    assert.deepEqual(ref.pathSegments, ['services', ref.service, 'ports', 0])
  }
  for (const id of ['prod', 'fixed']) {
    const clean = analyzePorts(evaluate(examples, id, ['base', id]))
    assert.equal(clean.status, 'clear')
    assert.deepEqual(clean.issues, [])
  }
})

test('按宿主地址、发布端口和协议判断；容器端口不参与分组', () => {
  for (const other of [
    '127.0.0.2:8080:80', '127.0.0.1:8081:80', endpoint + '/udp', 80, { target: 80 },
    { host_ip: '127.0.0.1', target: 80, published: 8080, protocol: 'udp' }
  ]) {
    assert.equal(compare(other).status, 'clear')
  }
  assert.equal(compare('127.0.0.1:8080:9999/tcp').status, 'conflict')
  const long = compare({ host_ip: '127.0.0.1', published: 8080, target: 3000 })
  assert.equal(long.status, 'conflict')
  assert.deepEqual(long.issues[0].related[0].pathSegments, ['services', 'api', 'ports', 0, 'published'])
})

test('同一服务不与自身冲突；三服务竞争同一端点只报一组，保留所有位置', () => {
  const web = { ports: [endpoint, '127.0.0.1:8080:81'] }
  assert.equal(analyzePorts(services({ web })).status, 'clear')
  const group = analyzePorts(services({ web, api: { ports: [endpoint] }, other: { ports: [endpoint] } }))
  assert.equal(group.issues.length, 1)
  const [issue] = group.issues
  assert.deepEqual(issue.facts.services, ['api', 'other', 'web'])
  assert.deepEqual([issue.ref, ...issue.related].map(r => r.service), ['web', 'web', 'api', 'other'])
})

test('只检查当前 profiles，不把关闭的发布映射或未知地址计入结果', () => {
  const result = services({
    web: { ports: [endpoint] },
    api: { profiles: ['dev', 'debug'], ports: [endpoint] },
    other: { profiles: ['trace'], ports: ['8080:80'] }
  })
  const before = structuredClone(result)
  assert.equal(analyzePorts(result).status, 'clear')
  assert.equal(analyzePorts(result, ['debug']).status, 'conflict')
  assert.equal(analyzePorts(result, ['trace']).status, 'unverified')
  const all = analyzePorts(result, ['*'])
  assert.equal(all.status, 'conflict')
  assert.deepEqual(all.issues.map(i => i.code).sort(), ['PORT_CONFLICT', 'PORT_UNVERIFIED'])
  assert.deepEqual(result, before)
})

test('变量影响服务是否启用时不猜测匹配，已命中其他明确 profile 时仍可判断', () => {
  const check = (profiles, manual) => analyzePorts(services({
    web: { ports: [endpoint] }, api: { profiles, ports: [endpoint] }
  }, manual), ['dev'])
  assert.equal(check(['de${GAP}v']).status, 'unverified')
  assert.equal(check(['${PROFILE}']).status, 'unverified')
  assert.equal(check(['${PROFILE}', 'dev']).status, 'conflict')
  assert.equal(check(['${PROFILE}'], { PROFILE: 'dev' }).issues[0].sessionOnly, true)
  const mode = services({ web: { ports: [endpoint] }, api: { network_mode: '${MODE}', ports: [endpoint] } })
  assert.equal(analyzePorts(mode).status, 'unverified')
})

test('宿主地址不明确、动态发布和端口区间仅标为未验证', () => {
  for (const other of [
    '8080:80', '0.0.0.0:8080:80', '[::]:8080:80', 'localhost:8080:80',
    '999.999.1.2:8080:80', '127.0.0.1:0:80', '127.0.0.1:8080-8082:80-82',
    { host_ip: '127.0.0.1', published: '8080-8082', target: 80 }
  ]) {
    const result = compare(other)
    assert.equal(result.status, 'unverified')
    assert.deepEqual(result.issues.map(i => i.code), ['PORT_UNVERIFIED'])
    assert.equal(result.issues[0].ref.service, 'api')
  }
  assert.equal(compare('0.0.0.0:8080:80').issues[0].reason, 'address')
  assert.equal(compare('127.0.0.1:8080-8081:80-81').issues[0].reason, 'published')
})

test('未提供的变量不能拼出确定端口；默认值与显式输入可求值', () => {
  for (const other of [
    '${IP}:8080:80', '127.0.0.1:${PORT}:80', '127.0.0.1:80${GAP}80:80',
    { host_ip: '127.0.0.1', published: '80${GAP}80', target: 80 }
  ]) {
    const result = compare(other)
    assert.equal(result.status, 'unverified')
    assert.equal(result.issues[0].reason, 'variable')
  }
  const missing = compare('127.0.0.1:${PORT:?required}:80')
  assert.equal(missing.status, 'unverified')
  assert.equal(missing.issues[0].code, 'REQUIRED_VARIABLE_MISSING')
  assert.equal(compare('127.0.0.1:${PORT:-8080}:80').status, 'conflict')
  const supplied = compare('127.0.0.1:${PORT}:80', { PORT: '8080' })
  assert.equal(supplied.status, 'conflict')
  assert.equal(supplied.issues[0].sessionOnly, true)
})

test('未知映射不覆盖同服务已知映射，不遮蔽可确定的冲突', () => {
  const input = services({
    web: { ports: [endpoint] }, api: { ports: [endpoint, '127.0.0.1:80${GAP}80:80'] }
  })
  const { issues } = analyzePorts(input)
  const conflict = issues.find(i => i.code === 'PORT_CONFLICT')
  assert.equal(conflict.related[0].pathSegments.at(-1), 0)
  assert.equal(issues.find(i => i.code === 'PORT_UNVERIFIED').ref.pathSegments.at(-1), 1)
})

test('IPv6 字面量按地址比较，兼容方括号与完整写法', () => {
  const result = analyzePorts(services({
    web: { ports: ['[::1]:8080:80'] }, api: { ports: ['0:0:0:0:0:0:0:1:8080:81'] }
  }))
  assert.equal(result.status, 'conflict')
  assert.equal(result.issues[0].facts.hostIp, '::1')
})

test('长写法定位到合并后实际发布项，而非被覆盖的标量或最终下标', () => {
  const text = 'services:\n  web:\n    ports:\n      - target: 80\n        host_ip: 127.0.0.1\n        published: "8080"\n'
  const files = [...examples, { id: 'last', path: 'last.yaml', text }]
  const result = analyzePorts(evaluate(files, 'dev', ['base', 'dev', 'last']))
  assert.equal(result.issues.length, 1)
  const [issue] = result.issues
  assert.equal(issue.ref.fileId, 'last')
  assert.equal(issue.ref.line, 6)
  assert.equal(text.slice(issue.ref.start, issue.ref.end), '"8080"')
  assert.equal(issue.related[0].fileId, 'dev')
})
