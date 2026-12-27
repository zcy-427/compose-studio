import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { evaluateEnvironment } from '@compose-studio/compose-core'

const file = (id, text) => ({ id, path: id + '.yaml', text })
const load = (id, path) => file(id, readFileSync(new URL('../../../' + path, import.meta.url), 'utf8'))
const examples = [
  load('base', 'docs/examples/compose.yaml'),
  load('dev', 'docs/examples/compose.dev.yaml'),
  load('prod', 'docs/examples/compose.prod.yaml')
]
const layers = ['base', 'dev'].map(id => load(id, 'tests/fixtures/evaluation/' + id + '.yaml'))

function evaluate(files, fileIds = files.map(f => f.id), variables, common) {
  return evaluateEnvironment({
    files, environment: { id: fileIds.at(-1), fileIds, variables }, common,
    localRevision: 12, variableGeneration: 3
  })
}

function chain(result, ...path) {
  const source = result.sources.find(s => JSON.stringify(s.pathSegments) === JSON.stringify(path))
  assert.ok(source, 'missing source: ' + path.join('.'))
  return source.chain
}

const api = (result, ...path) => chain(result, 'services', 'api', ...path)
const ids = origins => origins.map(o => o.ref.fileId)

test('开发和生产共享基础文件，未选择的文件不参与解析或合并', () => {
  const files = [...examples, file('unused', 'error: [')]
  const dev = evaluate(files, ['base', 'dev'])
  const prod = evaluate(files, ['base', 'prod'])
  assert.equal(dev.status, 'evaluated')
  assert.equal(dev.environmentId, 'dev')
  assert.equal(prod.environmentId, 'prod')
  assert.equal(prod.localRevision, 12)
  assert.equal(prod.variableGeneration, 3)
  assert.equal(dev.value.services.api.ports[0].published, '8080')
  assert.deepEqual(dev.value.services.web.ports, dev.value.services.api.ports)
  assert.equal(dev.value.services.api.restart, undefined)
  assert.equal(prod.value.services.api.ports, undefined)
  assert.equal(prod.value.services.api.restart, 'unless-stopped')
  assert.deepEqual(ids(api(prod, 'restart')), ['prod'])
  assert.deepEqual(ids(api(prod, 'image')), ['base'])
  const [{ ref }] = api(dev, 'ports', 0)
  assert.equal(ref.fileId, 'dev')
  assert.equal(ref.localRevision, 12)
  assert.equal(examples[1].text.slice(ref.start, ref.end), '"127.0.0.1:8080:80"')
})

test('命令整体替换，普通序列追加，映射按键覆盖，来源顺序与 fileIds 一致', () => {
  const dev = evaluate(layers)
  assert.deepEqual(dev.issues, [])
  const service = dev.value.services.api
  assert.equal(service.image, 'demo:dev')
  assert.deepEqual(service.environment, { KEEP: 'base', MODE: 'dev', ADD: 'added' })
  assert.deepEqual(service.command, ['start', 'z', 'a'])
  assert.deepEqual(service.entrypoint, ['new', 'arg'])
  assert.deepEqual(service.healthcheck, { test: ['CMD', 'check', 'z', 'a'], interval: '10s' })
  assert.deepEqual(ids(api(dev, 'environment', 'MODE')), ['base', 'dev'])
  assert.deepEqual(ids(api(dev, 'environment', 'KEEP')), ['base'])
  assert.deepEqual(ids(api(dev, 'command')), ['base', 'dev'])
  assert.deepEqual(ids(api(dev, 'command', 1)), ['dev'])
  const reverse = evaluate(layers, ['dev', 'base'])
  assert.equal(reverse.value.services.api.image, 'demo:base')
  assert.deepEqual(ids(api(reverse, 'image')), ['dev', 'base'])
  const list = evaluate([file('a', 'x-list: [z, a]'), file('b', 'x-list: [c, b]')])
  assert.deepEqual(list.value['x-list'], ['z', 'a', 'c', 'b'])
  assert.deepEqual(chain(list, 'x-list', 2)[0].ref.pathSegments, ['x-list', 0])
})

test('先插值再按端口四元组和挂载目标匹配，长短写法共用标识', () => {
  const dev = evaluate(layers)
  const service = dev.value.services.api
  assert.deepEqual(service.ports.map(p => [p.host_ip, p.target, p.published, p.protocol]), [
    ['127.0.0.1', 80, '8080', 'tcp'], ['127.0.0.1', 80, '8080', 'udp'], ['127.0.0.1', 80, '8081', 'tcp']
  ])
  assert.deepEqual(ids(api(dev, 'ports', 0)), ['base', 'dev'])
  assert.deepEqual(ids(api(dev, 'ports', 1)), ['base'])
  assert.deepEqual(api(dev, 'ports', 2)[0].ref.pathSegments, ['services', 'api', 'ports', 1])
  assert.deepEqual(service.volumes, [
    { type: 'volume', source: 'next', target: '/data' },
    { type: 'volume', source: 'cache', target: '/cache' }
  ])
  assert.deepEqual(ids(api(dev, 'volumes', 0, 'source')), ['base', 'dev'])
  const changed = evaluate(layers, ['base', 'dev'], { manual: { HTTP: '8082' } })
  assert.equal(changed.value.services.api.ports.length, 4)
  assert.equal(changed.value.services.api.ports[0].published, '8082')
  assert.deepEqual(ids(api(changed, 'ports', 0)), ['base'])
})

test('相同发布端口的不同地址、容器端口和仅容器端口不被合并', () => {
  const result = evaluate([file('a', 'services: {api: {ports: ["[::1]:8080:80", "127.0.0.1:8080:80", "127.0.0.1:8080:81", 80]}}')])
  const ports = result.value.services.api.ports
  assert.equal(ports.length, 4)
  assert.equal(ports[0].host_ip, '::1')
  assert.equal(ports[3].published, undefined)
})

test('环境优先、手动优先，显式空值与继承、未提供可区分', () => {
  const source = file('dev', 'x: [$A, $B, $C, "$D", "$E", "$F", "$G"]')
  const result = evaluate([source], ['dev'], {
    file: { A: 'file', B: 'local', E: 'ignored' },
    manual: { A: 'manual', D: '', E: null }
  }, { file: { C: 'file', F: 'shared' }, manual: { B: 'global', C: 'common', D: 'cannot-use', E: 'parent' } })
  assert.deepEqual(result.value.x, ['manual', 'local', 'common', '', 'parent', 'shared', ''])
  assert.deepEqual(result.value.x.map((_, i) => {
    const [{ scope, input, state }] = chain(result, 'x', i)[0].bindings
    return [scope, input, state]
  }), [
    ['environment', 'manual', 'set'], ['environment', 'file', 'set'],
    ['common', 'manual', 'set'], ['environment', 'manual', 'empty'],
    ['common', 'manual', 'set'], ['common', 'file', 'set'], ['missing', 'none', 'missing']
  ])
  assert.equal(result.issues[0].code, 'VARIABLE_UNSET')
  assert.equal(result.issues[0].severity, 'warning')
})

test('嵌套默认值、备选、空值和 $$ 只处理实际选中的分支，不递归执行变量内容', () => {
  const text = 'x: ["${E:-empty}", "${E-fallback}", "${E+set}", "${E:+nonempty}", "${E?ok}", "${X:-${Y:-v}}", "${Y:-${Z:?ignored}}", "$$HOME", "$V"]'
  const result = evaluate([file('a', text)], ['a'], { manual: { E: '', Y: 'yes', V: '$Y' } })
  assert.deepEqual(result.issues, [])
  assert.deepEqual(result.value.x, ['empty', '', 'set', '', '', 'yes', 'yes', '$HOME', '$Y'])
  assert.deepEqual(chain(result, 'x', 5)[0].bindings.map(b => b.name), ['X', 'Y'])
  assert.deepEqual(chain(result, 'x', 6)[0].bindings.map(b => b.name), ['Y'])
})

test('被后层覆盖的必需变量仍须逐文件求值，诊断精确定位且不带自定义消息或变量值', () => {
  const text = 'services:\r\n  api:\r\n    image: "中文-$TAG:${REQ:?fictional-message}"'
  const first = file('base', text)
  const result = evaluate([first, layers[1]], ['base', 'dev'], { manual: { TAG: 'fictional-value', REQ: '' } })
  assert.equal(result.status, 'error')
  assert.equal(result.value, null)
  assert.deepEqual(result.sources, [])
  assert.deepEqual(result.issues, [{
    code: 'REQUIRED_VARIABLE_MISSING', severity: 'error', fileId: 'base', variable: 'REQ',
    line: 3, column: 21, offset: text.indexOf('${REQ')
  }])
  assert.equal(first.text, text)
})

test('相同生效值仍能区分常量、变量名、作用域和原文位置', () => {
  const files = [file('a', 'x: demo'), file('b', 'x: "$A"'), file('c', 'x: "${B}"')]
  const result = evaluate(files, ['a', 'b', 'c'], { file: { B: 'demo' } }, { manual: { A: 'demo' } })
  assert.deepEqual(result.value, evaluate(files, ['a']).value)
  const origins = chain(result, 'x')
  assert.deepEqual(ids(origins), ['a', 'b', 'c'])
  assert.deepEqual(origins.map(o => o.bindings.map(b => b.name)), [[], ['A'], ['B']])
  const { ref } = origins[2].bindings[0]
  assert.equal(files[2].text.slice(ref.start, ref.end), '${B}')
  assert.equal(JSON.stringify(result.sources).includes('demo'), false)
})

test('不从宿主、env_file、容器环境或对象原型获取插值；只替换 YAML 值', () => {
  const source = file('a', 'services:\n  api:\n    env_file: .env\n    environment: {TAG: container}\n    image: "${PATH:-clean}:${TAG:-default}"\n    labels: ["$KEY=v=2"]\n    x-extra: {"$KEY": "${constructor:-absent}"}')
  const result = evaluate([source], ['a'], { manual: { KEY: 'actual' } })
  const service = result.value.services.api
  assert.equal(service.image, 'clean:default')
  assert.equal(service.env_file, '.env')
  assert.deepEqual(service.labels, { actual: 'v=2' })
  assert.deepEqual(service['x-extra'], { '$KEY': 'absent' })
})

test('锚点只在单文件内复用，保留声明与引用位置', () => {
  const result = evaluate([load('a', 'tests/fixtures/yaml/annotated.yaml')])
  assert.equal(result.value.services.web.image, 'nginx:alpine')
  const origins = chain(result, 'services', 'web', 'image')
  assert.deepEqual(origins.map(o => o.ref.kind), ['scalar', 'alias'])
  assert.equal(origins[0].ref.line, 3)
  assert.equal(origins[1].ref.line, 9)
  const overridden = evaluate([
    file('base', 'x-api: &api {image: base}\nservices: {api: *api}'),
    file('dev', 'services: {api: {image: dev}}')
  ])
  const [base, dev] = api(overridden, 'image')
  assert.equal(base.via[0].kind, 'alias')
  assert.equal(dev.via, undefined)
})

test('配置集文件数和原文总量分别限流，超限不返回前几层', () => {
  const many = Array.from({ length: 51 }, (_, i) => file(String(i), 'x: ok'))
  assert.equal(evaluate(many.slice(0, 50)).status, 'evaluated')
  assert.equal(evaluate(many).status, 'rejected')
  const large = Array.from({ length: 6 }, (_, i) => file(String(i), 'x: ok\n#' + 'a'.repeat(1024 * 1024 - 7)))
  const result = evaluate(large)
  assert.equal(result.value, null)
  assert.equal(result.status, 'rejected')
  assert.equal(result.issues[0].fileId, '5')
})

test('输入缺失、重复、语法错误和未知语义均不返回部分生效配置', () => {
  for (const ids of [[], ['absent'], ['base', 'base']]) {
    assert.equal(evaluate(examples, ids).issues[0].code, 'FILE_SELECTION')
  }
  for (const [text, code] of [
    ['x: [', 'YAML_SYNTAX_ERROR'], ['x: !unknown value', 'YAML_UNKNOWN_TAG'],
    ['x: ${A/b}', 'INVALID_INTERPOLATION'], ['include: other.yaml', 'EXTERNAL_REFERENCE'],
    ['x: ${MISSING?required}', 'REQUIRED_VARIABLE_MISSING']
  ]) {
    const result = evaluate([examples[0], file('dev', text)])
    assert.equal(result.issues[0].code, code)
    assert.equal(result.value, null)
    assert.deepEqual(result.sources, [])
  }
})
