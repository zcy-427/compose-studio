import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  createDiagnostics, evaluateEnvironment, previewEdit, runDiagnosticJob
} from '@compose-studio/compose-core'

function sample(id, path) {
  return { id, path, text: readFileSync(new URL('../../../docs/examples/' + path, import.meta.url), 'utf8') }
}

function project() {
  return {
    files: [sample('base', 'compose.yaml'), sample('dev', 'compose.dev.yaml'), sample('prod', 'compose.prod.yaml')],
    environments: [{ id: 'prod', fileIds: ['base', 'prod'] }, { id: 'dev', fileIds: ['base', 'dev'] }],
    environmentId: 'dev', localRevision: 1, variableGeneration: 0
  }
}

function finish(session, step) {
  const jobs = []
  while (step.job) {
    jobs.push(step.job.environment.id)
    step = session.accept(runDiagnosticJob(step.job))
    assert.ok(step)
  }
  assert.notEqual(step.snapshot.status, 'pending')
  return { jobs, snapshot: step.snapshot }
}

function compare(session, input, expectedJobs) {
  const actual = finish(session, session.start(input))
  assert.deepEqual(actual.jobs, expectedJobs)
  const full = createDiagnostics()
  const baseline = finish(full, full.start(input, { full: true }))
  assert.equal(baseline.jobs.length, input.environments.length)
  assert.deepEqual(actual.snapshot, baseline.snapshot)
  return actual.snapshot
}

test('首次覆盖所有环境；共享文件变化先交当前环境，其余完成前不能显示正常', () => {
  const input = project()
  const session = createDiagnostics()
  const first = session.start(input)
  assert.deepEqual(first.snapshot.environments.map(e => e.status), ['pending', 'pending'])
  assert.equal(first.job.environment.id, 'dev')
  const dev = session.accept(runDiagnosticJob(first.job))
  assert.equal(dev.snapshot.status, 'pending')
  assert.deepEqual(dev.snapshot.environments[0].issues.map(i => i.code), ['PORT_CONFLICT'])
  assert.equal(dev.job.environment.id, 'prod')
  assert.equal(finish(session, dev).snapshot.status, 'error')

  input.files[0].text = input.files[0].text.replace('8080', '8081')
  input.localRevision++
  const changed = session.start(input)
  assert.deepEqual(changed.snapshot.environments.map(e => e.issues), [[], []])
  const halfway = session.accept(runDiagnosticJob(changed.job))
  assert.equal(halfway.snapshot.status, 'pending')
  assert.deepEqual(halfway.snapshot.environments.map(e => [e.environmentId, e.status]),
    [['dev', 'clear'], ['prod', 'pending']])
  assert.equal(finish(session, halfway).snapshot.status, 'clear')
  assert.deepEqual(finish(session, session.start(input, { full: true })).jobs, ['dev', 'prod'])
})

test('仅重算引用改动文件的环境；缓存的主位置与关联位置跟随新修订，旧快照不变', () => {
  const input = project()
  const session = createDiagnostics()
  const original = finish(session, session.start(input)).snapshot
  input.files[2].text += '\n# 生产\n'
  input.localRevision++
  const snapshot = compare(session, input, ['prod'])
  const issue = snapshot.environments[0].issues[0]
  assert.deepEqual([issue.ref, ...issue.related].map(r => r.localRevision), [2, 2])
  assert.equal(original.environments[0].issues[0].ref.localRevision, 1)
  snapshot.environments[0].issues.length = 0
  assert.equal(compare(session, input, []).status, 'error')
  input.files[1].text = sample('fixed', 'compose.dev.fixed.yaml').text
  input.localRevision++
  assert.equal(compare(session, input, ['dev']).status, 'clear')
})

test('按实际变量绑定失效，区分覆盖、继承、未使用的默认分支与被覆盖前的插值', () => {
  const input = project()
  input.files[0].text = input.files[0].text.replace('8080', '${PORT:-${FALLBACK:-8080}}')
  input.common = { manual: { PORT: '8080', FALLBACK: '8082' } }
  input.environments[0].variables = { manual: { PORT: '9090' } }
  const session = createDiagnostics()
  assert.equal(compare(session, input, ['dev', 'prod']).status, 'error')
  input.common.manual.FALLBACK = '8083'
  input.variableGeneration++
  compare(session, input, [])
  input.common.manual.PORT = '8081'
  input.variableGeneration++
  assert.equal(compare(session, input, ['dev']).status, 'clear')
  input.environments[0].variables.manual.PORT = null
  input.variableGeneration++
  compare(session, input, ['prod'])
  input.common.manual.PORT = ''
  input.variableGeneration++
  compare(session, input, ['dev', 'prod'])
  input.common.manual.FALLBACK = '8080'
  input.variableGeneration++
  assert.equal(compare(session, input, ['dev', 'prod']).status, 'error')

  input.files[0].text = 'services: {api: {image: "demo:$TAG"}}'
  input.files[1].text = 'services: {api: {image: "demo:dev"}}'
  input.localRevision++
  const warning = compare(session, input, ['dev', 'prod'])
  assert.deepEqual(warning.environments[0].issues.map(i => i.code), ['VARIABLE_UNSET'])
  input.common.manual.TAG = 'fictional-sample-tag'
  input.variableGeneration++
  const clear = compare(session, input, ['dev', 'prod'])
  assert.equal(clear.status, 'clear')
  assert.ok(!JSON.stringify(clear).includes('fictional-sample-tag'))
})

test('切换 profiles、文件组合、环境增删与顺序后，增量和全检一致', () => {
  const input = project()
  const session = createDiagnostics()
  input.files[1].text = input.files[1].text.replace('    ports:', '    profiles: [debug]\n    ports:')
  const off = compare(session, input, ['dev', 'prod'])
  assert.deepEqual(off.environments[0].issues.map(i => i.code), ['INACTIVE_DEPENDENCY'])
  input.environments[1].profiles = ['debug']
  const on = compare(session, input, ['dev'])
  assert.deepEqual(on.environments[0].issues.map(i => i.code), ['PORT_CONFLICT'])
  input.environments[1].fileIds.reverse()
  compare(session, input, ['dev'])
  input.environments.push({ id: 'test', fileIds: ['base'] })
  input.environmentId = 'test'
  compare(session, input, ['test'])
  input.environments.shift()
  const remaining = compare(session, input, [])
  assert.deepEqual(remaining.environments.map(e => e.environmentId), ['test', 'dev'])
})

test('旧修订、旧变量、旧环境及切回同一环境的迟到结果不会占用或覆盖当前任务', () => {
  const input = project()
  const session = createDiagnostics()
  const oldRevision = runDiagnosticJob(session.start(input).job)
  input.files[1].text = input.files[1].text.replace('8080', '$PORT')
  input.localRevision++
  input.common = { manual: { PORT: '8080' } }
  const oldVariables = runDiagnosticJob(session.start(input).job)
  input.common.manual.PORT = '8081'
  input.variableGeneration++
  const previousDev = runDiagnosticJob(session.start(input).job)
  input.environmentId = 'prod'
  const oldProd = runDiagnosticJob(session.start(input).job)
  input.environmentId = 'dev'
  const current = session.start(input)
  const fresh = runDiagnosticJob(structuredClone(current.job))
  assert.equal(oldRevision.status, 'error')
  assert.equal(oldVariables.status, 'error')
  assert.equal(fresh.status, 'clear')
  for (const late of [oldRevision, oldVariables, previousDev, oldProd]) assert.equal(session.accept(late), undefined)
  for (const key of ['environmentId', 'localRevision', 'variableGeneration']) {
    const wrong = { ...fresh, [key]: key === 'environmentId' ? 'prod' : fresh[key] - 1 }
    assert.equal(session.accept(wrong), undefined)
  }
  const next = session.accept(fresh)
  assert.equal(next.job.environment.id, 'prod')
  assert.equal(session.accept(fresh), undefined)
  assert.equal(session.accept(oldProd), undefined)
  const latest = finish(session, next).snapshot
  assert.equal(latest.status, 'clear')
  assert.equal(session.accept(oldVariables), undefined)
  assert.deepEqual(compare(session, input, []), latest)
})

test('新输入打断后台检查，未完成环境不进缓存；关闭会话后不接收旧任务', () => {
  const session = createDiagnostics()
  const input = project()
  const first = session.start(input)
  const pending = session.accept(runDiagnosticJob(first.job))
  const late = runDiagnosticJob(pending.job)
  input.environmentId = 'prod'
  const retry = session.start(input)
  assert.equal(retry.job.environment.id, 'prod')
  assert.equal(session.accept(late), undefined)
  const other = createDiagnostics()
  const parallel = other.start(input)
  assert.equal(session.accept(runDiagnosticJob(parallel.job)), undefined)
  session.clear()
  assert.equal(session.accept(runDiagnosticJob(retry.job)), undefined)
  compare(session, input, ['prod', 'dev'])
})

test('求值失败保留原稿和未验证状态，不用上次结果提供回写，修复后可恢复', () => {
  const input = project()
  const session = createDiagnostics()
  const old = evaluateEnvironment({ ...input, environment: input.environments[1] })
  const field = old.sources.find(s => s.pathSegments[1] === 'api' && s.pathSegments.at(-1) === 'published')
  const edit = { field, expectedText: '"127.0.0.1:8080:80"', value: 8081 }
  const valid = input.files[1].text
  const history = finish(session, session.start(input)).snapshot
  assert.equal(history.status, 'error')
  for (const [text, code] of [
    [valid.replace('80"', '80'), 'YAML_SYNTAX_ERROR'],
    [valid.replace('8080', '${PORT:?required}'), 'REQUIRED_VARIABLE_MISSING'],
    [valid + '\n---\nservices: {}\n', 'YAML_MULTIPLE_DOCUMENTS']
  ]) {
    input.files[1].text = text
    input.localRevision++
    const original = structuredClone(input)
    const failed = compare(session, input, ['dev'])
    assert.equal(failed.status, 'unverified')
    assert.equal(failed.environments[0].status, 'unverified')
    assert.deepEqual(failed.environments[0].issues.map(i => i.code), [code])
    assert.equal(previewEdit(input, edit).status, 'blocked')
    assert.deepEqual(input, original)
  }
  input.files[1].text = valid.replace('8080', '8081')
  input.localRevision++
  assert.equal(compare(session, input, ['dev']).status, 'clear')
  assert.equal(previewEdit(input, edit).status, 'blocked')
})

test('未确定的宿主地址不算通过，失效文件选择不会沿用上次正常结果', () => {
  const input = project()
  const session = createDiagnostics()
  input.files[1].text = input.files[1].text.replace('127.0.0.1:', '')
  const result = compare(session, input, ['dev', 'prod'])
  assert.equal(result.status, 'unverified')
  assert.equal(result.environments[0].issues[0].code, 'PORT_UNVERIFIED')
  input.environments[0].fileIds = ['base', 'missing']
  const invalid = compare(session, input, ['dev', 'prod'])
  assert.equal(invalid.environments[1].status, 'unverified')
  assert.equal(invalid.environments[1].issues[0].code, 'FILE_SELECTION')
})
