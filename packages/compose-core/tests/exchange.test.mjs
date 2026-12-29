import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exchange, safeSource } from '../src/index.ts'

const input = text => ({ files: [{ id: 'a', path: 'example.yaml', text }], environment: {
  id: 'dev', fileIds: ['a'], variables: { manual: { LABEL: 'fixture-value-38', PORT: '8247' } }
} })

test('导出副本排除会话派生值和内联凭据，不覆盖工作稿', () => {
  const text = `services:
  api:
    image: "demo:\${LABEL}"
    ports: ["127.0.0.1:\${PORT}:80"]
    environment:
      PASSWORD: sample-hidden-38
      PUBLIC: "\${LABEL}"
  db:
    image: store
    environment: ["API_KEY=opaque-hidden-38"]
`
  const project = input(text)
  for (const mode of ['source', 'effective']) {
    const result = exchange(project, [], mode)
    assert.equal(result.files.length, 1)
    assert.doesNotMatch(result.files[0].text, /hidden-38|fixture-value-38|8247/)
    assert.match(result.files[0].text, /redacted/)
  }
  assert.equal(project.files[0].text, text)
})
test('语法错误和必需缺值允许警告源文，无法可靠脱敏时不交付', () => {
  for (const text of ['services: [', 'services: {api: {image: "${IMG:?required}"}}']) {
    assert.deepEqual(exchange(input(text), [], 'source'), {
      files: [{ path: 'example.yaml', text, redacted: false }], warning: true
    })
    assert.equal(exchange(input(text), [], 'effective').error, 'cannotEvaluate')
  }
  assert.equal(safeSource(input('services: [ # password=unused').files[0]), undefined)
})
test('有明确冲突时警告，未启用服务不进入生效稿', () => {
  const project = input('services: {a: {ports: ["127.0.0.1:80:80"]}, b: {ports: ["127.0.0.1:80:81"]}, c: {image: omitted, profiles: [lab]}}')
  const result = exchange(project, [], 'effective')
  assert.equal(result.warning, true)
  assert.doesNotMatch(result.files[0].text, /omitted/)
})

test('不能可靠追溯的敏感别名停止交付，命令参数和默认凭据不泄漏', () => {
  const alias = input('x: &shared example\nservices: {a: {environment: {PASSWORD: *shared}}}')
  assert.equal(exchange(alias, [], 'source').error, 'cannotRedact')
  const p = input('services: {a: {command: ["app","--password","hidden-arg"], environment: {PASSWORD: "${PASSWORD:-hidden-default}"}}}')
  for (const mode of ['source', 'effective']) {
    const copy = exchange(p, [], mode)
    assert.doesNotMatch(copy.files[0].text, /hidden-/)
  }
})

test('列表转映射不泄漏被插值的键名', () => {
  const p = input('services: {a: {image: demo, labels: ["${LABEL}=test"]}}')
  const result = exchange(p, [], 'effective')
  assert.doesNotMatch(result.files[0].text, /fixture-value-38/)
  assert.match(result.files[0].text, /redacted/)
})

test('项目包替换绝对宿主目录，保留容器目标、只读标志与原始配置', () => {
  const source = 'services: {app: {image: demo, volumes: ["/srv/example:/data:ro", "C:/demo/path:/files", "shared:/work"], build: /custom/example}} # dir=/custom/private'
  const file = input(source).files[0]
  const copy = safeSource(file, true)
  assert.doesNotMatch(copy.text, /srv|C:\/|custom/)
  assert.match(copy.text, /redacted:\/data:ro/)
  assert.match(copy.text, /redacted:\/files/)
  assert.match(copy.text, /shared:\/work/)
  assert.equal(file.text, source)
})
