import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  analyzeSource, analyzeTopology, createDiagnostics, evaluateEnvironment, previewEdit, runDiagnosticJob
} from '@compose-studio/compose-core'
import { valid } from './engine-cases.mjs'

function project(text, profiles = []) {
  return {
    files: [{ id: 'main', path: 'compose.yaml', text }],
    environments: [{ id: 'dev', fileIds: ['main'], profiles }],
    environmentId: 'dev', localRevision: 1, variableGeneration: 0
  }
}

function evaluate(input, id = 'dev') {
  return evaluateEnvironment({ ...input, environment: input.environments.find(e => e.id === id) })
}

function check(input, session = createDiagnostics()) {
  let step = session.start(input)
  while (step.job) step = session.accept(runDiagnosticJob(step.job))
  return step.snapshot
}

for (const c of valid) {
  test(c.name + '：逐字往返、指定修改与复检', () => {
    const input = project(c.text, c.profiles)
    const source = analyzeSource(input.files[0], input.localRevision)
    assert.equal(source.status, 'parsed')
    assert.equal(source.file.text, c.text)
    const session = createDiagnostics()
    const first = check(input, session)
    assert.equal(first.status, 'clear')
    assert.deepEqual(first.environments[0].issues, [])

    const original = evaluate(input)
    const field = original.sources.find(s => JSON.stringify(s.pathSegments) === JSON.stringify(c.path))
    assert.deepEqual(field.chain.map(o => o.ref.fileId), ['main'])
    const { start, end } = field.chain[0].ref
    const expectedText = c.text.slice(start, end)
    const candidate = previewEdit(input, { field, expectedText, value: c.value })
    assert.equal(candidate.status, 'ready')
    assert.equal(candidate.file.text, c.expected)
    assert.deepEqual(candidate.impacts[0].changedPaths, [c.path])
    assert.equal(input.files[0].text, c.text)

    const next = { ...input, files: [candidate.file], localRevision: 2 }
    const expected = structuredClone(original.value)
    const parent = c.path.slice(0, -1).reduce((v, key) => v[key], expected)
    assert.equal(parent[c.path.at(-1)], c.before)
    parent[c.path.at(-1)] = c.value
    assert.deepEqual(evaluate(next).value, expected)
    const updated = check(next, session)
    assert.equal(updated.status, 'clear')
    assert.deepEqual(updated, check(next))
  })
}

// Mark the expected primary (►) and related (◆) locations by hand, then remove
// the markers before sending the document to the public engine.
const errors = [
  ['E01 短写端口争用', 'PORT_CONFLICT',
    'services:\n  web: {image: nginx, ports: [►"127.0.0.1:8080:80"]}\n  api: {image: nginx, ports: [◆"127.0.0.1:8080:81"]}'],
  ['E02 缺少服务', 'MISSING_SERVICE', 'services:\n  api: {image: nginx, depends_on: [►db]}'],
  ['E03 必需依赖未启用', 'INACTIVE_DEPENDENCY',
    'services:\n  api: {image: nginx, depends_on: [►db]}\n  db: {image: postgres, profiles: ◆[debug]}'],
  ['E04 未声明网络', 'MISSING_NETWORK', 'services:\n  api: {image: nginx, networks: [►front]}'],
  ['E05 未声明命名卷', 'MISSING_VOLUME', 'services:\n  api: {image: nginx, volumes: [►"data:/data:ro"]}'],
  ['E06 依赖闭环', 'DEPENDENCY_CYCLE',
    'services:\n  web: {image: nginx, depends_on: [◆api]}\n  api: {image: nginx, depends_on: [►web]}'],
  ['E07 必需变量缺失', 'REQUIRED_VARIABLE_MISSING',
    'services:\n  api:\n    image: "nginx:►${TAG:?required}"'],
  ['E08 缺失闭引号', 'YAML_SYNTAX_ERROR', '# 开发\r\nservices:\r\n  api:\r\n    image: ►"nginx:alpine\r\n'],
  ['E09 重复键', 'YAML_SYNTAX_ERROR', 'services:\n  api:\n    image: nginx\n    ►image: redis'],
  ['E10 长短写法端口争用', 'PORT_CONFLICT',
    'services:\n  web: {image: nginx, ports: [►"127.0.0.1:8080:80"]}\n  api:\n    image: nginx\n    ports:\n      - host_ip: 127.0.0.1\n        target: 80\n        published: ◆"8080"']
]

test('样本下限：至少 20 组独立有效输入和 10 组独立错误输入', () => {
  assert.ok(new Set(valid.map(c => c.text)).size >= 20)
  assert.ok(new Set(errors.map(([, , text]) => text.replace(/[►◆]/g, ''))).size >= 10)
})

for (const [name, code, marked] of errors) {
  test(name + '：唯一错误、主位置和全部关联位置', () => {
    const text = marked.replace(/[►◆]/g, '')
    const input = project(text)
    const snapshot = check(input)
    const { issues } = snapshot.environments[0]
    assert.deepEqual(issues.map(i => [i.code, i.severity]), [[code, 'error']])
    assert.equal(snapshot.status, evaluate(input).value ? 'error' : 'unverified')
    const [issue] = issues
    const locations = issue.ref ? [issue.ref, ...issue.related] : [issue]
    const expected = ['►', '◆'].filter(m => marked.includes(m)).map(m => {
      const prefix = marked.slice(0, marked.indexOf(m)).replace(/[►◆]/g, '')
      const lines = prefix.split(/\r\n|\n/)
      return ['main', lines.length, lines.at(-1).length + 1, prefix.length]
    })
    assert.deepEqual(locations.map(r => [r.fileId, r.line, r.column, r.start ?? r.offset]), expected)
    assert.equal(analyzeSource(input.files[0]).file.text, text)
  })
}

test('联合验收：从开发冲突定位到覆盖层，只改发布端口；旧结果迟到不影响生产复检', () => {
  const read = path => readFileSync(new URL('../../../docs/examples/' + path, import.meta.url), 'utf8')
  const files = ['compose.yaml', 'compose.dev.yaml', 'compose.prod.yaml'].map(path => ({ id: path, path, text: read(path) }))
  const input = {
    files, localRevision: 1, variableGeneration: 0, environmentId: 'dev',
    environments: [
      { id: 'prod', fileIds: ['compose.yaml', 'compose.prod.yaml'] },
      { id: 'dev', fileIds: ['compose.yaml', 'compose.dev.yaml'] }
    ]
  }
  const original = structuredClone(input)
  const session = createDiagnostics()
  const first = session.start(input)
  const dev = session.accept(runDiagnosticJob(first.job))
  assert.equal(dev.snapshot.status, 'pending')
  assert.equal(dev.job.environment.id, 'prod')
  const late = runDiagnosticJob(dev.job)
  const issues = dev.snapshot.environments[0].issues
  assert.deepEqual(issues.map(i => i.code), ['PORT_CONFLICT'])
  const [issue] = issues
  assert.deepEqual(issue.facts, { services: ['api', 'web'], hostIp: '127.0.0.1', published: 8080, protocol: 'tcp' })
  const locations = [issue.ref, ...issue.related]
  assert.deepEqual(locations.map(r => [r.service, r.fileId, r.line, r.column]),
    [['web', 'compose.yaml', 5, 9], ['api', 'compose.dev.yaml', 4, 9]])

  const before = evaluate(input)
  const { graph } = analyzeTopology(before)
  assert.deepEqual(graph.dependencies.map(d => [d.service, d.target]), [['web', 'api']])
  assert.deepEqual(graph.mounts.map(m => [m.service, m.volume]), [['api', 'data']])
  const api = locations.find(r => r.service === 'api')
  const field = before.sources.find(s => s.pathSegments.at(-1) === 'published' &&
    s.chain.some(({ ref }) => ref.fileId === api.fileId && ref.start === api.start && ref.end === api.end))
  const file = files.find(f => f.id === api.fileId)
  const candidate = previewEdit(input, { field, expectedText: file.text.slice(api.start, api.end), value: 8081 })
  assert.equal(candidate.status, 'ready')
  assert.equal(candidate.file.text, read('compose.dev.fixed.yaml'))
  assert.deepEqual(input, original)

  const next = { ...input, files: files.map(f => f === file ? candidate.file : f), localRevision: 2 }
  const rerun = session.start(next)
  const fixed = session.accept(runDiagnosticJob(rerun.job))
  assert.deepEqual(fixed.snapshot.environments.map(e => e.status), ['clear', 'pending'])
  assert.equal(session.accept(late), undefined)
  const final = session.accept(runDiagnosticJob(fixed.job)).snapshot
  assert.equal(final.status, 'clear')
  assert.deepEqual(final, check(next))
  assert.deepEqual(evaluate(next).value.services.api.ports,
    [{ host_ip: '127.0.0.1', published: '8081', target: 80, protocol: 'tcp' }])
  const prod = evaluate(next, 'prod')
  assert.deepEqual(prod.value, evaluate(original, 'prod').value)
  assert.equal(prod.value.services.api.ports, undefined)
  assert.equal(prod.value.services.api.restart, 'unless-stopped')
})
