import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { focused, focusedNames } from '../apps/web/tests/temporary.mjs'
import { captures } from '../.agents/skills/verify-compose-studio/scenarios.mjs'

const root = '.agents/skills/verify-compose-studio/'
const read = path => readFileSync(root + path, 'utf8').replaceAll('\r\n', '\n')

function checkCoverage(names, skill, index) {
  const expected = [...names].sort()
  assert.deepEqual(Object.keys(captures).sort(), expected, '请同步取证场景和 scenarios.mjs 截图清单')
  const commands = [...skill.matchAll(/^npm run proof -- ([\w-]+)/gm)].map(m => m[1])
  assert.deepEqual(commands.sort(), [...expected, 'editor', 'run', 'doctor'].sort(), '请同步 SKILL.md 的取证命令')
  const mapped = [...index.matchAll(/^\| \[.*\|([^|]+)\|$/gm)].flatMap(([, row]) =>
    [...row.matchAll(/`([\w-]+)`/g)].map(m => m[1]))
  assert.deepEqual(mapped.sort(), expected, '请在功能地图中逐项关联取证场景')
}

test('proof command and feature map cover the same workbench entry points', () => {
  const skill = read('SKILL.md')
  const index = read('features/README.md')
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.scripts.proof, 'node ' + root + 'proof.mjs')
  assert.match(skill, /^---\nname: verify-compose-studio\ndescription: .+\n---/)
  const check = spawnSync(process.execPath, ['--check', root + 'proof.mjs'])
  assert.equal(check.status, 0)
  checkCoverage(focusedNames, skill, index)
  assert.throws(() => focused(null, 'constructor'), /unknown editor scenario/)
  const pages = readdirSync(root + 'features').filter(p => p.endsWith('.md') && p !== 'README.md')
  const checkLinks = text => {
    const links = [...text.matchAll(/^\| \[.+?\]\(([^)]+)\)/gm)].map(m => m[1])
    assert.deepEqual(links.sort(), pages.sort(), '功能地图应链接每个功能页一次，请移除失效链接或补齐缺页')
  }
  checkLinks(index)
  assert.throws(() => checkLinks(index.replace(pages[0], 'missing.md')), /失效链接/)
  for (const page of pages) {
    const headings = read('features/' + page).match(/^## .+$/gm)
    assert.equal(headings.length, 4, page)
    assert.deepEqual(headings.slice(0, 2), ['## Sub-features', '## How to get to it (user POV)'])
    assert.match(headings[2], /^## Driving it with /)
    assert.equal(headings[3], '## Gotchas')
  }
})

test('unlisted, stale or renamed proof scenarios cannot pass through the previous fixed list', () => {
  const skill = read('SKILL.md')
  const index = read('features/README.md')
  assert.throws(() => checkCoverage([...focusedNames, 'new-entry'], skill, index), /截图清单/)
  assert.throws(() => checkCoverage(focusedNames, skill.replace('proof -- layout', 'proof -- old'), index), /SKILL.md/)
  assert.throws(() => checkCoverage(focusedNames, skill, index.replace('`export`', '`old`')), /功能地图/)
})
