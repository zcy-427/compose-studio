import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspectVariables } from '../src/index.ts'

test('仅定位 YAML 值中的绑定，保留转义和注释，敏感位置不会降级', () => {
  const text = 'services:\n  api:\n    image: "demo:${TAG:-stable}" # $COMMENT\n    environment: ["PASSWORD=$DB", "KEY_A=$$ESC"]\n'
  const { bindings, credentials } = inspectVariables({ text, path: 'app.yml', id: 'app' })
  assert.deepEqual(bindings.map(b => [b.name, b.sensitive]), [['TAG', false], ['DB', true]])
  for (const b of bindings) assert.equal(text.slice(b.ref.start, b.ref.end), b.name)
  assert.equal(credentials.some(c => c.name === 'PASSWORD'), false)
})
test('凭据提示保留列表键前缀；锚点无法单点转换', () => {
  const text = 'x: &v {DB_PASSWORD: dummy}\nservices: {api: {environment: ["API_TOKEN=dummy"]}}'
  const { credentials } = inspectVariables({ text, path: 'app.yml', id: 'app' })
  assert.deepEqual(credentials.map(c => [c.name, c.prefix, c.editable]), [
    ['DB_PASSWORD', '', false], ['API_TOKEN', 'API_TOKEN=', true]
  ])
})
