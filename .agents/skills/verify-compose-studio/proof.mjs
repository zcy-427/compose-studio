#!/usr/bin/env node
// Visual proof for the local workspace. The full access and recovery matrix
// remains in apps/web/tests/instance.mjs; never point this at an existing URL.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const command = process.argv[2] ?? 'run'
const captures = {
  relations: ['21-dependency', '22-networks', '23-mounts', '24-cycle'],
  layout: ['25-profiles', '26-selection'],
  export: ['32-sources'],
  bundle: ['33-bundle', '34-reopened']
}
const focused = Object.hasOwn(captures, command)
assert.ok(focused || ['run', 'editor', 'doctor'].includes(command),
  'Use run|editor|relations|layout|export|bundle [root] or doctor <project> [root]')
const target = process.argv[command === 'doctor' ? 4 : 3]
const root = target ? resolve(target) : fileURLToPath(new URL('../../../', import.meta.url))
const editor = join(root, 'apps/web/tests/temporary.mjs')
assert.ok(existsSync(join(root, 'deploy/compose.yaml')), 'Expected a Compose Studio checkout')
if (focused || command === 'editor') assert.ok(existsSync(editor), 'Choose a 4.3 checkout containing apps/web/tests/temporary.mjs')
const web = createRequire(join(root, 'apps/web/package.json'))
const { chromium, request } = web('playwright')
const project = command !== 'doctor' ? 'studio-proof-' + randomUUID() : process.argv[3]
assert.match(project, /^studio-proof-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/)
const image = 'compose-studio-verify:' + project
const label = 'label=com.docker.compose.project=' + project
function docker(...args) {
  return execFileSync('docker', args, {
    cwd: root, timeout: args.includes('build') ? 900000 : 90000,
    encoding: 'utf8', stdio: 'pipe', maxBuffer: 8 * 1024 * 1024
  }).trim()
}

async function read(client, url, path) {
  const res = await client.get(url + '/api/v1/' + path, { maxRedirects: 0, timeout: 3000 })
  assert.equal(res.status(), 200, path + ' HTTP ' + res.status())
  return res.json()
}

async function doctor(wait = false) {
  const id = docker('ps', '-q', '--filter', label, '--filter', 'label=com.docker.compose.service=studio')
  assert.match(id, /^[0-9a-f]{12,64}$/)
  const built = docker('image', 'inspect', '--format', '{{.Id}}', image)
  assert.equal(docker('inspect', '--format', '{{.Image}}', id), built)
  const address = docker('port', id, '8080/tcp')
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  const url = 'http://' + address
  const client = await request.newContext()
  try {
    const deadline = Date.now() + (wait ? 60000 : 0)
    let session
    while (!session) {
      try { session = await read(client, url, 'session') }
      catch (error) {
        if (Date.now() >= deadline) throw error
        await sleep(500)
      }
    }
    assert.ok(session.accessMode === 'local' && session.granted && session.csrfToken, 'local access denied')
    const { revision, preferences } = await read(client, url, 'settings')
    assert.ok(Number.isInteger(revision), 'invalid settings revision')
    assert.deepEqual((await read(client, url, 'roots?cursor=0')).items, [], 'expected empty roots')
    return { project, url, built, revision, preferences }
  } finally { await client.dispose() }
}

async function workbench(page, proof, out, record, temporary) {
  const downloads = []
  const { unzipSync } = web('fflate')
  page.on('download', d => downloads.push(d))
  record({ action: 'temporary: import → edit → diagnose → export → reopen' })
  await temporary(page)
  const names = downloads.map(d => d.suggestedFilename())
  const bytes = async name => {
    const d = downloads.find(download => download.suggestedFilename() === name)
    assert.ok(d, 'missing controlled download: ' + name)
    return readFileSync(await d.path())
  }
  const files = unzipSync(await bytes('compose-sources.zip'))
  const changed = []
  for (const name of ['compose.yaml', 'compose.dev.yaml', 'compose.prod.yaml']) {
    if (!readFileSync(join(root, 'docs/examples', name)).equals(files[name])) changed.push(name)
  }
  assert.deepEqual(changed, ['compose.dev.yaml'])
  assert.ok(readFileSync(join(root, 'docs/examples/compose.dev.fixed.yaml')).equals(files[changed[0]]))
  const bundle = unzipSync(await bytes('compose-studio.zip'))
  const manifest = JSON.parse(new TextDecoder().decode(bundle['.compose-studio/project.json']))
  const env = await page.getByRole('combobox', { name: '环境', exact: true }).inputValue()
  assert.equal(env, 'prod')
  await page.getByRole('button', { name: '服务 api', exact: true }).getByText('app:demo').waitFor()
  await page.screenshot({ path: join(out, '34-reopened.png'), fullPage: true })
  const settings = await read(page.request, proof.url, 'settings')
  assert.equal(settings.revision, proof.revision)
  assert.deepEqual((await read(page.request, proof.url, 'roots?cursor=0')).items, [])
  record({ passed: 'temporary', downloads: names.length, changed, fixedSourceMatches: true,
    packageVersion: manifest.schemaVersion, sourceCount: manifest.files.length,
    environments: manifest.environments.length, reopened: env, settingsRevision: settings.revision, roots: 0 })
  await page.close()
}

async function drive(browser, proof, out, record) {
  const { url } = proof
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
    page.setDefaultTimeout(18000)
    await page.route('**/*', r => new URL(r.request().url()).origin === url ? r.continue() : r.abort())
    await page.goto(url)
    return page
  }
  const button = (p, name) => p.getByRole('button', { name, exact: true })
  const visible = (p, name) => p.getByText(name, { exact: true }).waitFor()
  const capture = async (p, name) => {
    await p.screenshot({ path: join(out, name + '.png'), fullPage: true })
    writeFileSync(join(out, name + '.aria.txt'), await p.locator('body').ariaSnapshot())
    record({ capture: name })
  }
  let saved = { revision: proof.revision, preferences: proof.preferences }
  const page = await open()
  await visible(page, '尚未授权工作目录')
  await visible(page, '工作空间')
  assert.deepEqual(saved.preferences, { language: 'zh-CN', theme: 'light', panel: 'expanded' })
  await capture(page, '01-workspace')
  if (focused) {
    const scenarios = await import(pathToFileURL(editor).href)
    process.env.STUDIO_TEST_SCREENSHOTS = out
    process.env.STUDIO_FAILURE_DIR = join(out, 'failure')
    let downloads = 0
    const exceptions = []
    const unexpected = []
    page.on('download', () => downloads++)
    page.on('pageerror', error => exceptions.push(error.name))
    page.on('request', req => {
      if (req.method() !== 'GET' || new URL(req.url()).origin !== url) unexpected.push(req.resourceType())
    })
    record({ action: command, captures: captures[command] })
    await scenarios.focused(page, command)
    if (command === 'bundle') {
      await button(page, '服务 api').getByText('app:demo').waitFor()
      await page.screenshot({ path: join(out, '34-reopened.png'), fullPage: true })
    }
    assert.deepEqual(exceptions, [])
    assert.deepEqual(unexpected, [])
    assert.equal((await read(page.request, url, 'settings')).revision, saved.revision)
    assert.deepEqual((await read(page.request, url, 'roots?cursor=0')).items, [])
    record({ passed: command, downloads, settingsRevision: saved.revision, roots: 0 })
    return
  }
  let scenarios
  if (command === 'editor') {
    const screens = join(out, 'editor')
    mkdirSync(screens)
    process.env.STUDIO_TEST_SCREENSHOTS = screens
    scenarios = await import(pathToFileURL(editor).href)
    const projects = await open()
    await visible(projects, '尚未授权工作目录')
    await workbench(projects, proof, screens, record, scenarios.temporary)
  }
  record({ click: '如何添加目录' })
  await page.getByText('如何添加目录', { exact: true }).click()
  await visible(page, '- /srv/compose:/workspace/work:ro')
  await capture(page, '02-guide')
  record({ click: '刷新' })
  const [refresh] = await Promise.all([
    page.waitForResponse(url + '/api/v1/roots?cursor=0'), button(page, '刷新').click()
  ])
  assert.equal(refresh.status(), 200)
  assert.deepEqual((await refresh.json()).items, [])
  await visible(page, '尚未授权工作目录')
  record({ roots: 0, status: 200 })

  async function change(p, name, delta) {
    record({ click: name })
    const [res] = await Promise.all([
      p.waitForResponse(r => r.url() === url + '/api/v1/settings' && r.request().method() === 'PATCH'),
      button(p, name).click()
    ])
    assert.ok(res.ok())
    const { revision, preferences } = await read(p.request, url, 'settings')
    assert.ok(revision > saved.revision)
    assert.deepEqual(preferences, { ...saved.preferences, ...delta })
    saved = { revision, preferences }
    record({ patchStatus: res.status(), ...saved })
  }
  await change(page, 'English', { language: 'en' })
  await visible(page, 'Workspace')
  await change(page, 'Dark', { theme: 'dark' })
  await page.locator('html[lang=en][data-theme=dark]').waitFor()
  await page.getByRole('button', { name: 'Dark', pressed: true }).waitFor()
  await capture(page, '03-dark')
  if (scenarios) {
    record({ action: 'narrowExample: English / Dark / 390×844 / keyboard' })
    await scenarios.narrowExample(page)
    record({ passed: 'narrowExample', located: 'compose.dev.yaml:4:9' })
  }
  await change(page, 'Collapse preferences', { panel: 'collapsed' })
  await button(page, 'Expand preferences').waitFor()
  await page.close()

  record({ action: 'new browser context' })
  const other = await open()
  await visible(other, 'Workspace')
  await button(other, 'Expand preferences').waitFor()
  await other.locator('html[lang=en][data-theme=dark]').waitFor()
  const { revision, preferences } = await read(other.request, url, 'settings')
  assert.deepEqual({ revision, preferences }, saved)
  await capture(other, '04-reopened')
  await change(other, 'Expand preferences', { panel: 'expanded' })
  await change(other, 'Light', { theme: 'light' })
  await change(other, '简体中文', { language: 'zh-CN' })
  await other.locator('html[lang=zh-CN][data-theme=light]').waitFor()
  await visible(other, '实例偏好')
  await capture(other, '05-restored')
}

async function run() {
  const out = mkdtempSync(join(tmpdir(), 'compose-studio-evidence-'))
  const record = data => appendFileSync(join(out, 'proof.jsonl'), JSON.stringify({ at: new Date(), ...data }) + '\n')
  const work = mkdtempSync(join(tmpdir(), 'studio-proof-work-'))
  const env = join(work, 'empty.env')
  const override = join(work, 'proof.yaml')
  const roots = join(work, 'roots.json')
  const compose = (...args) => docker('compose', '--env-file', env, '-p', project,
    '-f', 'deploy/compose.yaml', '-f', override, ...args)
  console.log('Evidence:', out, '\nProject:', project, '\nScratch:', work)
  let browser, attempted = false, stage = 'setup'
  const fail = name => {
    process.exitCode = 1
    record({ failed: name })
    console.error('FAILED:', name, project)
  }
  try {
    record({ project, command: 'proof.mjs ' + command, image })
    writeFileSync(env, '')
    writeFileSync(roots, '[]')
    writeFileSync(override, [
      'services:', '  studio:', '    image: ' + image,
      '    ports: !override ["127.0.0.1::8080"]',
      '    environment:', '      STUDIO_MODE: local',
      '    volumes:', '      - type: bind',
      '        source: ' + JSON.stringify(roots.replaceAll('\\', '/')),
      '        target: /etc/studio/roots.json', '        read_only: true',
      'networks:', '  default:', '    driver_opts:',
      '      com.docker.network.bridge.enable_ip_masquerade: "false"', ''
    ].join('\n'))
    browser = await chromium.launch()
    stage = 'compose config / db'
    compose('config', '--quiet')
    compose('pull', '--policy', 'missing', 'db')
    stage = 'build'
    console.log('Building isolated Studio image…')
    compose('build', 'studio')
    stage = 'up'
    attempted = true
    compose('up', '-d', '--pull', 'never', '--no-build')
    stage = 'doctor'
    const proof = await doctor(true)
    console.log('Doctor OK:', proof.url)
    record({ doctor: proof })
    stage = 'drive'
    await drive(browser, proof, out, record)
    if (focused) {
      console.log('Scenario OK:', command)
      return
    }
    if (command === 'editor') console.log('Editor, downloads, package and narrow keyboard OK')
    console.log('Workspace and preferences OK')
    record({ passed: ['workspace-empty', 'workspace-guide', 'workspace-refresh', 'preferences'] })
  } catch (error) {
    fail(stage)
    const line = error.stack?.match(/(temporary|proof)\.mjs:(\d+)/)
    console.error(error.name, line ? line[0] : stage)
  } finally {
    const cleanup = async (name, fn) => {
      try { await fn() } catch { fail('cleanup: ' + name) }
    }
    await cleanup('browser', () => browser?.close())
    if (attempted) await cleanup('compose', () => compose('down', '--volumes'))
    await cleanup('image', () => {
      if (docker('image', 'ls', '-q', image)) docker('image', 'rm', image)
      assert.equal(docker('image', 'ls', '-q', image), '')
    })
    await cleanup('project', () => {
      for (const type of ['container', 'volume', 'network']) {
        assert.equal(docker(type, 'ls', type === 'container' ? '-aq' : '-q', '--filter', label), '')
      }
    })
    await cleanup('scratch', () => {
      for (const file of [env, override, roots]) rmSync(file, { force: true })
      rmdirSync(work)
    })
    await cleanup('evidence', () => {
      const expected = focused ? ['01-workspace', ...captures[command]] :
        ['01-workspace', '02-guide', '03-dark', '04-reopened', '05-restored']
      if (command === 'editor') expected.push('editor/30-port-preview', 'editor/31-narrow-location',
        'editor/32-sources', 'editor/33-bundle', 'editor/34-reopened')
      if (!process.exitCode) for (const name of expected) assert.ok(existsSync(join(out, name + '.png')))
      record({ scratchRemoved: !existsSync(work), evidence: out })
    })
    record({ exitCode: process.exitCode ?? 0 })
    console.log('Exit:', process.exitCode ?? 0)
  }
}

if (command === 'doctor') console.log(await doctor())
else await run()
