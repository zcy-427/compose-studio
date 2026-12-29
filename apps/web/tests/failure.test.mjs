import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { workbenchScenario } from './failure.mjs'

test('failure evidence preserves roles and location, not rendered values or error text', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-failure-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const capture = async value => {
    await page.setContent('<main><button style="width:180px">' + value + '</button>' +
      '<input value="' + value + '"><pre>' + value + '</pre></main>')
    await assert.rejects(workbenchScenario(page, 'import', async mark => {
      mark('variables')
      const error = Error(value)
      error.stack += '\n    at temporary.mjs:123:4'
      throw error
    }, dir), { message: 'variables temporary.mjs:123 failed' })
    assert.deepEqual(readdirSync(dir).sort(), ['layout.png', 'roles.txt', 'summary.txt'])
    assert.equal(readFileSync(join(dir, 'summary.txt'), 'utf8'), 'variables temporary.mjs:123 failed\n')
    const roles = readFileSync(join(dir, 'roles.txt'), 'utf8')
    assert.match(roles, /- button/)
    assert.ok(!roles.includes(value))
    return readFileSync(join(dir, 'layout.png'))
  }
  const before = await capture('fictional-111')
  const after = await capture('fictional-999')
  assert.ok(before.length > 0 && before.equals(after), 'visible data in screenshot')
})
