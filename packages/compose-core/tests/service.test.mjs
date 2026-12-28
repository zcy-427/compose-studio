import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateEnvironment, previewService } from '@compose-studio/compose-core'

const project = (text = 'services: {}\n') => ({
  files: [{ id: 'src', path: 'compose.yaml', text }],
  environments: [{ id: 'dev', fileIds: ['src'] }], environmentId: 'dev'
})
const preview = (p, field, value, options = {}) =>
  previewService(p, { field, value, name: 'api', target: p.files[0], ...options })
const value = (input, i = 0) => evaluateEnvironment({ ...input, environment: input.environments[i] }).value

function commit(p, field, v) {
  const original = structuredClone(p)
  const result = preview(p, field, v)
  assert.deepEqual(p, original)
  assert.ok(result, field + ': ' + v)
  assert.deepEqual(result.affected, ['dev'])
  const { file, range } = result
  assert.ok(file.text.slice(range.start, range.end).trim())
  p.files[0] = file
  return value(p).services
}

test('创建、重名拒绝、改名及运行参数逐步往返', () => {
  const p = project()
  assert.deepEqual(commit(p, 'create', 'demo:v1'), { api: { image: 'demo:v1' } })
  assert.equal(p.files[0].text, 'services:\n  api:\n    image: "demo:v1"\n')
  assert.equal(preview(p, 'create', 'again'), undefined)
  commit(p, 'image', 'demo:v2')
  commit(p, 'addPort', '8080:80')
  commit(p, 'addPort', '9090:90')
  assert.equal(preview(p, 'addPort', '9090:90'), undefined)
  commit(p, 'context', './api')
  commit(p, 'dockerfile', 'docker/App')
  commit(p, 'restart', 'unless-stopped')
  commit(p, 'healthcheck', '["CMD","pg_isready"]')
  commit(p, 'interval', '25s')
  commit(p, 'timeout', '6s')
  commit(p, 'retries', '4')
  commit(p, 'cpus', '1.5')
  commit(p, 'mem_limit', '512m')
  commit(p, 'profiles', 'test, tools')
  assert.deepEqual(commit(p, 'rename', 'worker'), { worker: {
    image: 'demo:v2', build: { context: './api', dockerfile: 'docker/App' },
    ports: [{ target: 80, protocol: 'tcp', published: '8080' }, { target: 90, protocol: 'tcp', published: '9090' }],
    restart: 'unless-stopped', healthcheck: { test: ['CMD', 'pg_isready'], interval: '25s', timeout: '6s', retries: 4 },
    cpus: 1.5, mem_limit: '512m', profiles: ['test', 'tools']
  } })
})

test('局部改写保留 BOM、扩展、注释、构建参数和健康检查的其他键', () => {
  const text = '\uFEFF# sample\r\nservices:\r\n  api:\r\n    image: demo\r\n' +
    '    x-keep: &extra {key: "v"} # keep\r\n    build: {context: ./app, args: {USER: fake}}\r\n' +
    '    healthcheck:\r\n      test: ["CMD", "old"] # keep\r\n      timeout: 2s\r\n' +
    '    ports:\r\n      - "8080:80" # keep\r\n    profiles: [dev]\r\nx-meta: *extra\r\n'
  const p = project(text)
  commit(p, 'context', './new')
  commit(p, 'healthcheck', 'probe --ping')
  assert.equal(p.files[0].text, text.replace('./app', '"./new"').replace('["CMD", "old"]', '"probe --ping"'))
  commit(p, 'addPort', '8081:81')
  assert.ok(p.files[0].text.includes('      - "8080:80" # keep\r\n      - "8081:81"\r\n'))
  assert.deepEqual(commit(p, 'profiles', '').api.profiles, [])
  assert.ok(p.files[0].text.endsWith('x-meta: *extra\r\n'))
})

test('短构建形式可补 Dockerfile；已有行内映射只插入目标字段', () => {
  const p = project('services: {api: {build: ./app, x-data: keep}}')
  const api = commit(p, 'dockerfile', 'image/Dockerfile').api
  assert.deepEqual(api, { build: { context: './app', dockerfile: 'image/Dockerfile' }, 'x-data': 'keep' })
  assert.equal(commit(p, 'restart', 'no').api.restart, 'no')
})

test('共享层明确授权，专属覆盖与新增服务不影响其他环境', () => {
  const p = project('services: {api: {image: base}}')
  p.environments.push({ id: 'prod', fileIds: ['src'] })
  assert.equal(preview(p, 'cpus', '2'), undefined)
  assert.deepEqual(preview(p, 'cpus', '2', { shared: true }).affected, ['dev', 'prod'])
  const target = { id: 'local', path: 'dev.yaml' }
  const before = value(p, 1)
  p.files.push(preview(p, 'cpus', '0.5', { target }).file)
  p.environments[0].fileIds.push('local')
  p.files[1] = preview(p, 'create', 'demo', { target, name: 'task' }).file
  assert.deepEqual(value(p).services, { api: { image: 'base', cpus: 0.5 }, task: { image: 'demo' } })
  assert.deepEqual(value(p, 1), before)
})

test('拒绝变量、别名、带注释序列、引用改名及非法输入，不给出可应用候选', () => {
  for (const [text, field, value] of [
    ['services: {api: {build: "$APP"}}', 'dockerfile', 'Dockerfile'],
    ['x: &s {image: demo}\nservices: {api: *s}', 'cpus', '1'],
    ['services: {api: {image: demo}, web: {depends_on: [api]}}', 'rename', 'worker'],
    ['services: {api: {image: demo}, web: {image: other}}', 'rename', 'web'],
    ['services:\n  api:\n    profiles:\n      - old # keep\n', 'profiles', 'new'],
    ['services: {api: {image: demo}}', 'addPort', '99999:80'],
    ['services: {api: {image: demo}}', 'cpus', '-0.1'],
    ['services: {api: {image: demo}}', 'mem_limit', 'unlimited'],
    ['services: {api: {image: demo}}', 'healthcheck', '$SECRET'],
    ['services: {api: {image: demo}}', 'rename', 'x: malicious']
  ]) {
    const p = project(text)
    assert.equal(preview(p, field, value), undefined, field + ': ' + value)
    assert.equal(p.files[0].text, text)
  }
})
