import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { analyzeSource, checkSaveSources, sourceLimits } from '@compose-studio/compose-core'

const read = path => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8')
const annotated = read('tests/fixtures/yaml/annotated.yaml').replace(/\r\n/g, '\n')
const port = '"127.0.0.1:8080:80"'

test('写前逐份检查：未知标签与合法变量不冒充语法错误，也不遮住其他文件', () => {
  const file = (id, text) => ({ id, path: id + '.yaml', text })
  const variable = file('var', 'image: "${IMAGE:?required}"')
  const tag = file('tag', 'ports: !override []')
  assert.deepEqual(checkSaveSources([variable]), { issues: [], incomplete: false })
  assert.deepEqual(checkSaveSources([tag]), { issues: [], incomplete: true })
  const { incomplete, issues } = checkSaveSources([tag, file('dev', 'ports:\r\n  - "80:80\r\n'),
    variable, file('prod', 'image: "demo')])
  assert.equal(incomplete, true)
  assert.deepEqual(issues.map(i => [i.fileId, i.line, i.column, i.offset]), [['dev', 2, 5, 12], ['prod', 1, 8, 7]])
})

function analyze(text, status = 'parsed', code) {
  const file = { id: 'dev', path: 'config/compose.dev.yaml', text }
  const result = analyzeSource(file, 7)
  assert.equal(result.status, status)
  assert.deepEqual(result.file, file)
  assert.equal(result.localRevision, 7)
  assert.deepEqual(result.issues.map(i => i.code), code ? [code] : [])
  if (status !== 'parsed') {
    assert.deepEqual(result.references, [])
    assert.equal(result.issues[0].fileId, 'dev')
    assert.ok(result.issues[0].line >= 1 && result.issues[0].column >= 1)
  }
  return result
}

for (const [name, newline] of [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r']]) {
  test(`保留中文、空行、注释、扩展、别名和 ${name}，源区间按 UTF-16 定位`, () => {
    const text = annotated.replaceAll('\n', newline)
    const { references } = analyze(text)
    const start = text.indexOf(port)
    assert.deepEqual(references.find(r => r.start === start), {
      fileId: 'dev', localRevision: 7, pathSegments: ['services', 'web', 'ports', 0],
      kind: 'scalar', start, end: start + port.length, line: 11, column: 9
    })
    const alias = references.find(r => r.kind === 'alias')
    assert.deepEqual(alias.pathSegments, ['services', 'web', '<<'])
    assert.equal(text.slice(alias.start, alias.end), '*common')
  })
}

test('BOM、混合换行和无末尾换行不改变原文或区间', () => {
  const text = '\uFEFF' + annotated.trimEnd().replace('\n', '\r\n')
  const { references } = analyze(text)
  const ref = references.find(r => r.pathSegments.at(-1) === 'image')
  assert.equal(text.slice(ref.start, ref.end), "'nginx:alpine'")
})

for (const name of ['compose.yaml', 'compose.dev.yaml', 'compose.dev.fixed.yaml', 'compose.prod.yaml']) {
  test(`受控样例 ${name} 逐字往返`, () => {
    const text = read('docs/examples/' + name)
    const { references } = analyze(text)
    if (name === 'compose.dev.yaml') {
      const ref = references.find(r => r.pathSegments.at(-1) === 0)
      assert.deepEqual(ref.pathSegments, ['services', 'api', 'ports', 0])
      assert.equal(text.slice(ref.start, ref.end), port)
    }
  })
}

test('删除闭引号时指向原文件起始引号，不指向文件末尾或下一行', () => {
  for (const quote of ['"', "'"]) {
    const text = '# 中文\r\nservices:\r\n  api:\r\n    ports:\r\n      - ' + quote + '8080:80\r\n    restart: always\r\n'
    const { issues } = analyze(text, 'syntax-error', 'YAML_SYNTAX_ERROR')
    assert.deepEqual(issues[0], {
      code: 'YAML_SYNTAX_ERROR', fileId: 'dev', line: 5, column: 9, offset: text.indexOf(quote)
    })
  }
})

test('区分转义引号与闭引号', () => {
  for (const text of [String.raw`x: "hi\"`, "x: 'hi''"]) {
    analyze(text, 'syntax-error', 'YAML_SYNTAX_ERROR')
    analyze(text + text.at(-1))
  }
})

test('重复键和未闭合序列不能交付部分索引', () => {
  const dup = analyze('services: {}\n"services": {}', 'syntax-error', 'YAML_SYNTAX_ERROR')
  assert.equal(dup.issues[0].line, 2)
  analyze('services: [web, api', 'syntax-error', 'YAML_SYNTAX_ERROR')
})

test('多文档整体未求值，块标量中的分隔符不是新文档', () => {
  const first = 'x-note: |\n  ---\nservices: {}\n'
  analyze(first)
  const multi = analyze(first + '---\nservices: {}', 'unverified', 'YAML_MULTIPLE_DOCUMENTS')
  assert.equal(multi.issues[0].line, 4)
})

test('空文档和复杂键不产生可用的字段索引', () => {
  analyze('# 只有注释', 'unverified', 'YAML_EMPTY')
  analyze('---\n', 'unverified', 'YAML_EMPTY')
  analyze('? [a, b]\n: 5', 'unverified', 'YAML_COMPLEX_KEY')
})

test('未知标签不当作语法错误，也不掩盖语法错误', () => {
  for (const value of ['!custom value', '!override [80]', '!external {x: 1}', '!missing!tag text']) {
    const { issues } = analyze('x: ' + value, 'unverified', 'YAML_UNKNOWN_TAG')
    assert.equal(issues[0].column, 4)
  }
  analyze('!custom', 'unverified', 'YAML_UNKNOWN_TAG')
  analyze('x: !custom [a', 'syntax-error', 'YAML_SYNTAX_ERROR')
})

test('外部文件、命令和必需变量仅作为原文，不解析外部内容', () => {
  const text = 'include: [absent.yaml]\nservices:\n  web:\n    env_file: .env\n    command: echo ${DEMO:?required}'
  const { references } = analyze(text)
  const ref = references.find(r => r.pathSegments.at(-1) === 'command')
  assert.equal(text.slice(ref.start, ref.end), 'echo ${DEMO:?required}')
})

test('1 MiB 按 UTF-8 计，超限拒绝且不截断', () => {
  const text = '# 中\n' + 'x'.repeat(1024 * 1024 - 6)
  analyze(text)
  analyze(text + 'a', 'rejected', 'YAML_SIZE_LIMIT')
  analyze(text + '中文', 'rejected', 'YAML_SIZE_LIMIT')
})

test('别名次数包含传递展开，区分恰好达限、超限、循环和未定义', () => {
  const repeated = count => 'x: &x abc\ny: [' + Array(count).fill('*x').join(', ') + ']'
  analyze(repeated(sourceLimits.aliases))
  analyze(repeated(sourceLimits.aliases + 1), 'rejected', 'YAML_ALIAS_LIMIT')
  const nested = 'a: &a val\nb: &b [*a, *a, *a, *a]\nc: &c [*b, *b, *b, *b]\nd: [*c, *c, *c, *c]'
  analyze(nested, 'rejected', 'YAML_ALIAS_LIMIT')
  analyze('x: &x [*x]', 'rejected', 'YAML_ALIAS_LIMIT')
  analyze('x: *absent', 'unverified', 'YAML_UNRESOLVED_ALIAS')
})

test('嵌套过深返回限制诊断而非语法错误', () => {
  const depth = sourceLimits.depth + 1
  analyze('['.repeat(depth) + '0' + ']'.repeat(depth), 'rejected', 'YAML_DEPTH_LIMIT')
})
