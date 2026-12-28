import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { analyzePorts, evaluateEnvironment, previewEdit, previewImageOverride } from '@compose-studio/compose-core'

const read = name => readFileSync(new URL('../../../docs/examples/' + name, import.meta.url), 'utf8')
const published = ['services', 'api', 'ports', 0, 'published']
const image = ['services', 'api', 'image']
const mapping = '"127.0.0.1:8080:80"'
const layer = 'services:\n  api:\n    ports:\n      - ' + mapping + '\n'

function project(dev = read('compose.dev.yaml'), base = read('compose.yaml')) {
  return {
    localRevision: 7, variableGeneration: 3, environmentId: 'dev',
    files: [
      { id: 'base', path: 'compose.yaml', text: base },
      { id: 'dev', path: 'compose.dev.yaml', text: dev },
      { id: 'prod', path: 'compose.prod.yaml', text: read('compose.prod.yaml') }
    ],
    environments: [
      { id: 'dev', fileIds: ['base', 'dev'] },
      { id: 'prod', fileIds: ['base', 'prod'] }
    ]
  }
}

function evaluate(input, id, candidate) {
  const files = input.files.map(file => file.id === candidate?.id ? candidate : file)
  return evaluateEnvironment({ ...input, files, environment: input.environments.find(e => e.id === id) })
}

function request(input, path = published, value = 8081) {
  const result = evaluate(input, 'dev')
  assert.equal(result.status, 'evaluated')
  const field = result.sources.find(s => JSON.stringify(s.pathSegments) === JSON.stringify(path))
  const { fileId, start, end } = field.chain.at(-1).ref
  return { field, expectedText: input.files.find(f => f.id === fileId).text.slice(start, end), value }
}

function refuse(input, edit, action, reason) {
  const original = structuredClone(input)
  const result = previewEdit(input, edit)
  assert.equal(result.status, 'blocked')
  assert.equal(result.action, action)
  assert.equal(result.reason, reason)
  assert.ok(!('file' in result) && !('edit' in result))
  assert.deepEqual(input, original)
  return result
}

test('开发端口只改一处，全文匹配修复样例，冲突消失，生产原文、值与来源零差异', () => {
  const input = project()
  const original = structuredClone(input)
  const edit = request(input)
  const result = previewEdit(input, edit)
  assert.equal(result.status, 'ready')
  assert.equal(result.baseLocalRevision, 7)
  assert.equal(result.variableGeneration, 3)
  assert.equal(result.file.id, 'dev')
  assert.equal(result.file.text, read('compose.dev.fixed.yaml'))
  assert.deepEqual(result.edit, { ref: edit.field.chain[0].ref, expectedText: mapping, newText: '"127.0.0.1:8081:80"' })
  assert.deepEqual(result.impacts, [
    { environmentId: 'dev', fileChanged: true, changedPaths: [published] },
    { environmentId: 'prod', fileChanged: false, changedPaths: [] }
  ])
  const dev = evaluate(input, 'dev', result.file)
  assert.deepEqual(dev.value.services.api.ports, [
    { host_ip: '127.0.0.1', target: 80, published: '8081', protocol: 'tcp' }
  ])
  assert.equal(analyzePorts(evaluate(input, 'dev')).status, 'conflict')
  assert.equal(analyzePorts(dev).status, 'clear')
  const prod = evaluate(input, 'prod', result.file)
  assert.deepEqual(prod, evaluate(original, 'prod'))
  assert.equal(prod.value.services.api.restart, 'unless-stopped')
  assert.deepEqual(input, original)
})

test('中文、BOM、扩展锚点、引号与换行不变；同一行多个相同数字只替换发布端口', () => {
  for (const eol of ['\n', '\r\n', '\r']) {
    const prefix = ['\uFEFF# 端口 8080 🐳', 'x-info: &note 开发', 'x-copy: *note', '',
      'services:', '  api:', '    ports:', "      - '[::1]:"].join(eol)
    const suffix = ":8080/udp' # 不动 8080" + eol + '    image: "demo:${TAG:-stable}"'
    const input = project(prefix + '8080' + suffix)
    const result = previewEdit(input, request(input, published, 99))
    assert.equal(result.status, 'ready')
    assert.equal(result.file.text, prefix + '99' + suffix)
    assert.equal(result.edit.ref.line, 8)
    assert.equal(result.edit.ref.column, 9)
  }
})

test('长写法按生效下标追溯原始下标，只改 published，保留引号风格', () => {
  for (const q of ['', '"', "'"]) {
    const dev = 'services:\n  api:\n    ports:\n      - target: 80\n        published: ' + q + '8080' + q + ' # 开发\n'
    const input = project(dev, layer.replace('8080', '8082'))
    const result = previewEdit(input, request(input, ['services', 'api', 'ports', 1, 'published']))
    assert.equal(result.status, 'ready')
    assert.equal(result.file.text, dev.replace('8080', '8081'))
    assert.deepEqual(result.edit.ref.pathSegments, published)
  }
})

test('同长度旧文本变化、区间错位、修订过期或来源伪造均拒绝', () => {
  const input = project()
  const edit = request(input)
  const changed = project(input.files[1].text.replace('8080', '9090'))
  refuse(changed, edit, 'refresh', 'stale-text')
  refuse(project('# 新注释\n' + layer), edit, 'refresh', 'stale-source')
  refuse({ ...input, localRevision: 8 }, edit, 'refresh', 'stale-source')
  const wrong = structuredClone(edit)
  wrong.field.chain[0].ref.fileId = 'base'
  refuse(input, wrong, 'refresh', 'stale-source')
  refuse(project(layer + '---\nservices: {}\n'), edit, 'edit-code', 'unverified')
})

test('拒绝别名引用、共享标量与共享父节点，即使另一处使用被覆盖', () => {
  for (const dev of [
    'x-port: &p ' + mapping + '\n' + layer.replace(mapping, '*p'),
    layer.replace(mapping, '&p ' + mapping) + 'x-copy: *p\n',
    layer.replace('api:', 'api: &common') + '  worker: *common\n',
    'x-ports: &p [' + mapping + ']\nservices: {api: {ports: *p}}\n'
  ]) {
    const input = project(dev)
    refuse(input, request(input), 'edit-code', 'alias')
  }
  const hidden = project('x-copy: unused\n', layer.replace(mapping, '&p ' + mapping) + 'x-copy: *p\n')
  refuse(hidden, request(hidden), 'edit-code', 'alias')
})

test('同一映射有多个来源时先选来源；即使已选，拆成两个端口也不能当作替换', () => {
  const input = project(layer, layer)
  const edit = request(input)
  const result = refuse(input, edit, 'choose-source', 'multiple-sources')
  assert.deepEqual(result.sources.map(r => r.fileId), ['base', 'dev'])
  refuse(input, { ...edit, source: result.sources[1] }, 'edit-code', 'unexpected-impact')
})

test('重新求值拦截映射合并，以及仅在另一个环境出现的意外追加', () => {
  const collision = project(layer, layer.replace('8080', '8081'))
  refuse(collision, request(collision, ['services', 'api', 'ports', 1, 'published']), 'edit-code', 'unexpected-impact')
  const shared = project(layer)
  shared.environments[1].fileIds.push('dev')
  shared.files[2].text = layer
  const result = refuse(shared, { ...request(shared), scope: 'shared' }, 'edit-code', 'unexpected-impact')
  assert.equal(result.environmentId, 'prod')
})

test('其他环境的变量会改变端口合并结果；缺值时不以列表长度相同冒充安全', () => {
  const input = project(layer)
  const prod = input.environments[1]
  prod.fileIds.push('dev')
  input.files[2].text = layer.replace('8080', '${PORT}')
  const edit = { ...request(input), scope: 'shared' }
  assert.equal(refuse(input, edit, 'edit-code', 'unverified').environmentId, 'prod')
  prod.variables = { manual: { PORT: '8081' } }
  assert.equal(refuse(input, edit, 'edit-code', 'unexpected-impact').environmentId, 'prod')
  prod.variables.manual.PORT = '9090'
  const result = previewEdit(input, edit)
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.impacts[1].changedPaths, [['services', 'api', 'ports', 1, 'published']])
})

test('修改共享文件须明确范围；逐环境区分文件受影响与生效值变化', () => {
  const input = project('services: {}\n')
  const edit = request(input, image, 'nginx:stable')
  const blocked = refuse(input, edit, 'choose-source', 'shared-file')
  assert.deepEqual(blocked.environmentIds, ['prod'])
  input.files[2].text = 'services: {api: {image: "demo:prod"}}'
  const result = previewEdit(input, { ...edit, scope: 'shared' })
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.impacts.map(i => i.changedPaths), [[image], []])
  assert.equal(result.impacts[1].fileChanged, true)
  input.files[2].text = 'services: {api: {image: "${TAG:?required}"}}'
  assert.equal(refuse(input, { ...edit, scope: 'shared' }, 'edit-code', 'unverified').environmentId, 'prod')
})

test('选择明确的覆盖来源可替换直接标量，不可借此覆盖变量表达式或注入结构', () => {
  const input = project("services: {api: {image: 'demo:dev'}}")
  const edit = request(input, image, "demo:it's-dev")
  const { sources } = refuse(input, edit, 'choose-source', 'multiple-sources')
  const result = previewEdit(input, { ...edit, source: sources[1] })
  assert.equal(result.file.text, "services: {api: {image: 'demo:it''s-dev'}}")
  refuse(input, { ...edit, source: sources[1], value: 'x\n  other: {}' }, 'edit-code', 'unsupported-value')
  const variable = project(layer.replace('8080', '${PORT:-8080}'))
  refuse(variable, request(variable), 'edit-code', 'indirect-value')
  for (const value of [0, 65536, '8081:81', '8081 #', '$PORT']) {
    const plain = project()
    refuse(plain, request(plain, published, value), 'edit-code', 'unsupported-value')
  }
})

test('共享镜像写入专属末层，原稿、注释、端口和生产不变', () => {
  for (const text of [layer, 'services: {}', 'services: {api: {restart: always}}',
    '# 注释\r\nservices:\r\n    other: {image: test}\r\n', 'volumes: {cache: {}}']) {
    const input = project(text)
    const original = structuredClone(input)
    const edit = request(input, image, 'demo:dev')
    const candidate = previewImageOverride(input, edit, input.files[1])
    const { file, ref } = candidate
    assert.equal(file.text.slice(ref.start, ref.end), '"demo:dev"')
    assert.equal(evaluate(input, 'dev', file).value.services.api.image, 'demo:dev')
    assert.deepEqual(evaluate(input, 'prod', file), evaluate(input, 'prod'))
    if (text === layer) assert.equal(file.text, layer.replace('    ports:', '    image: "demo:dev"\n    ports:'))
    if (text.startsWith('#')) assert.ok(file.text.endsWith('    other: {image: test}\r\n'))
    assert.deepEqual(input, original)
  }
})

test('新覆盖只生成候选；拒绝共享目标、旧文本、变量、别名和端口追加', () => {
  const input = project()
  const target = { id: 'new', path: 'new.yml' }
  const edit = request(input, image, 'demo:dev')
  const result = previewImageOverride(input, edit, target)
  assert.equal(result.file.text, 'services:\n  "api":\n    image: "demo:dev"\n')
  assert.equal(input.files.length, 3)
  assert.deepEqual(input.environments[0].fileIds, ['base', 'dev'])
  assert.equal(previewImageOverride(input, edit, input.files[2]), undefined)
  assert.equal(previewImageOverride(input, { ...edit, expectedText: 'old' }, target), undefined)
  assert.equal(previewImageOverride(input, request(input), target), undefined)
  for (const source of ['services: {api: {image: "$$TAG"}}',
    'x: &a {image: demo}\nservices: {api: *a}', 'services: {api: {image: "${TAG:-demo}"}}']) {
    const p = project(layer, source)
    assert.equal(previewImageOverride(p, request(p, image, 'new'), target), undefined)
  }
})
