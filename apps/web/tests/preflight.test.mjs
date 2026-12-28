import assert from 'node:assert/strict'
import { test } from 'node:test'
import { diagnostics, preflight } from './preflight.mjs'

const ok = { status: 0, stdout: 'linux\n' }
test('unavailable or non-Linux engine stops before typecheck', () => {
  for (const result of [{ error: Error('missing') }, { status: 1 }, { status: 0, stdout: 'windows' }]) {
    const commands = []
    assert.throws(() => preflight(command => { commands.push(command); return result }), /Docker 引擎不可用/)
    assert.deepEqual(commands, ['docker'])
  }
})

test('type errors stop verification and never include source values', () => {
  const run = command => command === 'docker' ? ok : {
    status: 2, stdout: "src/view.tsx(4,7): error TS2339: Property 'fictional-secret' does not exist."
  }
  assert.throws(() => preflight(run), { message: '前端类型检查失败。\napps/web/src/view.tsx:4:7 TS2339 类型上不存在该属性' })
})

test('extract deduplicated compiler locations from either BuildKit stream, not raw paths or tails', () => {
  const line = "#20 1.2 C:\\Users\\fixture\\apps\\web\\src\\a.ts(2,3): error TS7006: Parameter 'fictional' ..."
  const stdout = [line, 'other message\n'.repeat(30), 'password=fictional'].join('\n')
  const stderr = [line, '../../packages/compose-core/src/b.ts(9,2): error TS2322: source text', 'private tail'].join('\n')
  assert.equal(diagnostics({ stdout, stderr }),
    'apps/web/src/a.ts:2:3 TS7006 参数隐式为 any\npackages/compose-core/src/b.ts:9:2 TS2322 赋值类型不兼容')
  assert.equal(diagnostics({ stdout: 'no compiler error', stderr: 'private tail' }), '')
})
