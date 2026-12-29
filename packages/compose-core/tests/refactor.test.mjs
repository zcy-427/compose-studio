import test from 'node:test'
import assert from 'node:assert/strict'
import { previewRefactor, evaluateEnvironment } from '../src/index.ts'

const input = (...sources) => ({
  files: sources.map((text, i) => ({ id: String(i), path: i + '.yml', text })),
  environments: [{ id: 'dev', fileIds: sources.map((_, i) => String(i)) }], environmentId: 'dev'
})
const data = (project, plan) => evaluateEnvironment({ files: plan.files, environment: project.environments[0] }).value
const project = input(`services:
  web:
    command: "echo db"
    depends_on: [db, db-data]
    ports: ["8080:80"]
  db:
    image: store
    volumes: ["data:/db"]
  db-data: {image: db, volumes: ["data:/read:ro"], ports: ["8081:80"]}
volumes:
  data: {}
networks:
  keep: {}
`, 'services: {web: {depends_on: {db: {condition: service_healthy}}}, db: {restart: always}}')
test('跨层调整声明和明确引用，保留命令、相似名称和共享资源', () => {
  const plan = previewRefactor(project, ['db'], { kind: 'rename', value: 'store' })
  assert.ok(plan)
  assert.match(plan.files[0].text, /echo db/)
  assert.match(plan.files[0].text, /db-data: \{image: db/)
  assert.match(plan.files[1].text, /"store": \{condition: service_healthy/)
  assert.equal(previewRefactor(project, ['db'], { kind: 'rename', value: 'web' }), undefined)
  const removed = previewRefactor(project, ['db'], { kind: 'delete' })
  assert.ok(removed)
  const { services, volumes, networks } = data(project, removed)
  assert.ok(!services.db && services['db-data'] && volumes.data && networks.keep)
  assert.doesNotMatch(removed.files[0].text, /depends_on: \[db,/)
})
test('子图按原始声明复制，避开同名端口和可写卷，保留外部边', () => {
  const plan = previewRefactor(project, ['web', 'db'], { kind: 'copy', volumes: 'independent' })
  assert.ok(plan)
  const { services, volumes } = data(project, plan)
  assert.ok(services['web-copy'].depends_on['db-copy'] && services['web-copy'].depends_on['db-data'])
  assert.equal(services['web-copy'].ports[0].published, '8082')
  assert.equal(services['db-copy'].volumes[0].source, 'data-copy')
  assert.ok(volumes['data-copy'])
})
test('10 选 7，变量和别名不动；含不安全项时不产生部分计划', () => {
  const names = Array.from({ length: 10 }, (_, i) => 'app' + i)
  const p = input('services:\n' + names.map((n, i) => '  ' + n + ': {restart: ' +
    (i < 7 ? 'always' : '"${MODE:-always}"') + '}').join('\n'))
  const before = structuredClone(p)
  const change = { kind: 'batch', field: 'restart', value: 'unless-stopped' }
  assert.equal(previewRefactor(p, names, change), undefined)
  assert.deepEqual(p, before)
  const plan = previewRefactor(p, names.slice(0, 7), change)
  assert.equal(plan.files[0].text.match(/unless-stopped/g).length, 7)
  assert.equal(plan.files[0].text.match(/MODE/g).length, 3)
  const env = { kind: 'batch', field: 'environment', key: 'REGION', value: 'dev' }
  const existing = input('services: {app: {environment: {REGION: east}}}')
  assert.equal(previewRefactor(existing, ['app'], env), undefined)
  assert.ok(previewRefactor(existing, ['app'], { ...env, overwrite: true }))
})
