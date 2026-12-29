import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { focused } from '../apps/web/tests/temporary.mjs'

const root = '.agents/skills/verify-compose-studio/'
const read = path => readFileSync(root + path, 'utf8').replaceAll('\r\n', '\n')

test('proof command and feature map cover the same workbench entry points', () => {
  const skill = read('SKILL.md')
  const index = read('features/README.md')
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.scripts.proof, 'node ' + root + 'proof.mjs')
  assert.match(skill, /^---\nname: verify-compose-studio\ndescription: .+\n---/)
  const check = spawnSync(process.execPath, ['--check', root + 'proof.mjs'])
  assert.equal(check.status, 0)
  for (const name of ['relations', 'layout', 'export', 'bundle']) {
    assert.ok(skill.includes('npm run proof -- ' + name))
    assert.ok(index.includes('`' + name + '`'))
    assert.ok(read('proof.mjs').includes(name + ': ['))
  }
  assert.throws(() => focused(null, 'constructor'), /unknown editor scenario/)
  for (const page of readdirSync(root + 'features').filter(p => p.endsWith('.md') && p !== 'README.md')) {
    assert.ok(index.includes('](' + page + ')'), page)
    const headings = read('features/' + page).match(/^## .+$/gm)
    assert.equal(headings.length, 4, page)
    assert.deepEqual(headings.slice(0, 2), ['## Sub-features', '## How to get to it (user POV)'])
    assert.match(headings[2], /^## Driving it with /)
    assert.equal(headings[3], '## Gotchas')
  }
})
