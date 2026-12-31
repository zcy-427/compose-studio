import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { exerciseDrafts } from './drafts.mjs'
import { exerciseSaves } from './saves.mjs'
import { exerciseLeases } from './leases.mjs'
import { seed, mounted } from './mounted.mjs'
import { narrowExample, temporary } from './temporary.mjs'
import { diagnostics, verifyInputs } from './preflight.mjs'

const verify = process.argv.includes('--verify')
const build = verify || process.argv.includes('--build')
const deploy = fileURLToPath(new URL('../../../deploy/compose.yaml', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'studio-e2e-'))
const envFile = join(dir, 'empty.env')
const project = 'studio-test-' + randomUUID()
const image = 'compose-studio-verify:' + project
const password = 'fictional-unlock-example'
const proxy = 'fictional-proxy-secret-for-testing-only'
const headers = { 'X-Studio-Proxy': proxy }
let browser
let built = false
let deployed = false
let stage = 'Chromium'

function reportFailure(label, error) {
  const message = String(error.message ?? error)
    .replaceAll(homedir(), '~')
    .replaceAll(homedir().replaceAll('\\', '/'), '~')
    .replaceAll(password, '[redacted]')
    .replaceAll(proxy, '[redacted]')
  console.error(`Failed: ${label} (${project})\n${message}`)
  process.exitCode = 1
}

function docker(args, timeout = 90000) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout, maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) {
    // BuildKit can put diagnostics on either stream; never echo a log tail.
    const operation = args[0] === 'compose' ? args[args.lastIndexOf('-f') + 2] : args[0]
    const detail = operation === 'build' ? diagnostics(result) : ''
    throw new Error(`Docker ${operation} exited with ${result.status ?? result.signal}` +
      (detail ? '\n' + detail : '。请在本机检查该阶段的 Docker 状态或构建记录。'))
  }
  return result.stdout
}
const deployment = (name, folder) => (...args) => docker(
  ['compose', '--env-file', envFile, '-p', name, '-f', deploy, '-f', join(folder,'check.yaml'), ...args],
  args[0] === 'build' ? 900000 : 90000)
const compose = deployment(project, dir)
const endpoint = service => 'http://' + compose('port', service, '8080').trim()
let url
function configure(mode, withRoots, port, folder = dir) {
  const mount = file => JSON.stringify(join(folder, file).replaceAll('\\', '/'))
  writeFileSync(join(folder, 'access'), mode === 'password' ? password : proxy)
  writeFileSync(join(folder, 'roots'), JSON.stringify(withRoots ? [
    {key:'dev', name:'开发', mode:'RW'}, {key:'prod', name:'生产', mode:'RO'},
    {key:'limited', name:'Limited', mode:'RW'}, {key:'missing', name:'Offline', mode:'RO'},
    {key:'mirror', name:'Mirror', mode:'RW'}
  ] : []))
  writeFileSync(join(folder, 'nginx.conf'), `events {}
http {
  access_log off;
  server {
    listen 8080;
    location / {
      if ($http_x_test_auth != "fictional-approved") { return 401; }
      proxy_set_header X-Studio-Proxy "${proxy}";
      proxy_pass http://studio:8080;
    }
  }
}`)
  writeFileSync(join(folder, 'check.yaml'), `services:
  studio:
${build ? '    image: ' + image : ''}
    ports: !override ["127.0.0.1:${port}:8080"]
    environment:
      STUDIO_MODE: ${mode}
      SERVER_SERVLET_SESSION_TIMEOUT: 1m
    volumes:
      - type: bind
        source: ${mount('roots')}
        target: /etc/studio/roots.json
        read_only: true
      - type: bind
        source: ${mount('access')}
        target: /run/secrets/access
        read_only: true
      - fixtures:/workspace/dev
      - fixtures:/workspace/limited:ro
      - fixtures:/workspace/mirror
${mode === 'password' ? '' : '    tmpfs: [/workspace/prod:mode=1777]'}
${mode === 'proxy' ? `  gateway:
    image: nginx:1.27-alpine
    depends_on: [studio]
    ports: ["127.0.0.1::8080"]
    volumes:
      - type: bind
        source: ${mount('nginx.conf')}
        target: /etc/nginx/nginx.conf
        read_only: true` : ''}
volumes:
  fixtures:
networks:
  default:
    driver_opts:
      com.docker.network.bridge.enable_ip_masquerade: "false"
`)
}

async function start(mode, withRoots = true) {
  stage = mode + (withRoots ? ' with mounts' : ' empty workspace')
  // Keep the same origin when Docker stops and starts the container.
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  await once(socket, 'close')
  configure(mode, withRoots, port)
  deployed = true
  compose('up', '-d', '--pull', 'never', '--no-build', '--force-recreate')
  url = endpoint('studio')
  await ready(mode === 'proxy' ? headers : {})
}
async function ready(extra = {}, origin = url) {
  for (let i=0; i<90; i++) {
    const r = await fetch(origin + '/api/v1/session', {headers:extra, signal:AbortSignal.timeout(1500)}).catch(() => null)
    if (r?.ok) return
    await sleep(500)
  }
  throw Error('Studio not ready')
}

const api = path => url + '/api/v1/' + path
const show = (page, text) => page.getByText(text, {exact:true}).first().waitFor({timeout:18000})
const click = (page, name) => page.getByRole('button', {name, exact:true}).click()
const json = async (page, path) => (await page.request.get(api(path))).json()
const local = async (origin = url) => {
  const page = await browser.newPage({viewport:{width:1366,height:768}})
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const response = await page.goto(origin)
  const policy = response.headers()['content-security-policy'].split(';').map(rule => rule.trim())
  assert.ok(policy.includes("default-src 'self'"))
  assert.ok(policy.every(rule => !rule.includes("'unsafe-inline'") || rule.startsWith('style-src ')))
  return page
}
const rejected = async response => assert.ok([401,403].includes(response.status()), 'expected access denial')
const checkLogs = (...values) => {
  const logs = compose('logs')
  for (const value of values) assert.ok(!logs.includes(value), 'secret in logs')
}

// Only the image is shared. The empty editor has its own origin, database,
// mounts and browser context; its requests cannot refresh the idle session.
async function editorJourney() {
  const folder = join(dir, 'editor')
  mkdirSync(folder)
  configure('local', false, '', folder)
  const editor = deployment(project + '-editor', folder)
  try {
    editor('up', '-d', '--pull', 'never', '--no-build')
    const origin = 'http://' + editor('port', 'studio', '8080').trim()
    await ready({}, origin)
    const imports = await local(origin)
    await show(imports, '尚未授权工作目录')
    await temporary(imports)
    await imports.close()
    console.log('Temporary projects, composition, cancellation and input limits OK')
  } finally {
    editor('down', '--volumes')
  }
}

try {
  if (verify) {
    stage = 'Verification preflight'
    verifyInputs()
    stage = 'Chromium'
  }
  browser = await chromium.launch()
  writeFileSync(envFile, '')
  if (build) {
    stage = 'Compose configuration and test images'
    console.log('Checking Compose and preparing database and proxy images…')
    configure('proxy', true, 0)
    compose('config', '--quiet')
    compose('pull', '--policy', 'missing', 'db', 'gateway')
    stage = 'Studio build'
    console.log('Building an isolated Studio image (Vite, Maven)…')
    if (verify) compose('build', '--build-arg', 'STUDIO_WEB_CHECKED=true', 'studio')
    else compose('build', 'studio')
    built = true
  }
  console.log('Testing isolated deployments:', project)
  await start('local', false)
  stage = 'local workspace'
  const page = await local()
  await show(page, '尚未授权工作目录')
  await rejected(await page.request.get(api('roots'), {headers:{'X-Forwarded-For':'192.0.2.1'}}))
  assert.equal((await json(page, 'roots')).items.length, 0)
  const session = await json(page, 'session')
  const original = await json(page, 'settings')
  const patch = {expectedRevision: original.revision, preferences:{...original.preferences, theme:'dark'}}
  await rejected(await page.request.patch(api('settings'), {data:patch}))
  const csrf = {'X-CSRF-TOKEN':session.csrfToken}
  for (const extra of [{roots:[]}, {password}, {preferences:{...patch.preferences,apiKey:password}}]) {
    assert.equal((await page.request.patch(api('settings'), {headers:csrf,data:{...patch,...extra}})).status(), 400)
  }
  await click(page, 'English')
  await show(page, 'Workspace')
  assert.equal((await page.request.patch(api('settings'), {headers:csrf,data:patch})).status(), 409)
  await click(page, 'Dark')
  await page.locator('html[data-theme=dark]').waitFor()
  await narrowExample(page)
  await click(page, 'Collapse preferences')
  await page.getByRole('button',{name:'Expand preferences'}).waitFor()
  const saved = await json(page, 'settings')
  assert.deepEqual(saved.preferences,{language:'en',theme:'dark',panel:'collapsed'})
  checkLogs(password, session.csrfToken)
  console.log('Local workspace, CSRF, settings revision and preferences OK')

  stage = 'database recovery'
  compose('stop','db')
  await click(page, 'Refresh')
  await show(page, 'Database unavailable')
  compose('up', '-d', '--no-build', '--pull', 'never', '--wait', '--wait-timeout', '60', 'db')
  // pg_isready does not check the application's connection pool.
  for (let i = 0; i < 20; i++) {
    const response = await page.request.get(api('settings'))
    if (response.status() !== 503 || i === 19) {
      assert.equal(response.status(), 200, 'settings unavailable after database restart')
      break
    }
    await sleep(500)
  }
  await click(page, 'Reconnect')
  await show(page, 'Workspace')
  stage = 'service recovery'
  compose('stop','studio')
  await click(page, 'Expand preferences')
  await show(page, 'Instance unreachable')
  await show(page, 'Save unconfirmed. Reconnect to check your preferences.')
  compose('start','studio')
  await ready()
  await click(page,'Reconnect')
  await show(page, 'Workspace')
  assert.deepEqual(await json(page,'settings'), saved)
  stage = 'editor history after reconnect'
  await click(page, 'Resume Multi-environment example')
  const service = page.getByRole('button', { name: 'Service api', exact: true })
  await service.getByText('nginx:alpine-mobile').waitFor()
  page.once('dialog', dialog => dialog.accept())
  await click(page, 'Undo')
  await service.getByText('nginx:alpine', { exact: true }).waitFor()
  await page.close()
  compose('down')
  deployed = false
  console.log('Service and database recovery OK')

  await start('local')
  stage = 'mount fixtures'
  compose('exec','-T','--user','0','studio','chmod','0777','/workspace/dev')
  const fixture = script => compose('exec','-T','studio','sh','-ec',script)
  fixture(seed)
  const other = await local()
  await show(other, 'Workspace')
  assert.deepEqual(await json(other, 'settings'), saved)
  await other.getByRole('button',{name:'Expand preferences'}).waitFor()
  const roots = (await json(other,'roots')).items
  assert.deepEqual(roots.map(r=>[r.name,r.mode,r.available]),[
    ['开发','RW',true],['生产','RO',true],['Limited','RO',true],['Offline','RO',false],['Mirror','RW',true]
  ])
  for (const root of roots) assert.deepEqual(Object.keys(root).sort(),['available','id','mode','name'])
  const rows = other.getByRole('table').getByRole('row')
  await rows.getByText('Offline', {exact:true}).first().waitFor()
  for (const [name, mode, status] of [
    ['开发','Read and write','Available'], ['Limited','Read only','Available'], ['Offline','—','Offline']
  ]) {
    const row = rows.filter({has:other.getByRole('cell',{name, exact:true})})
    assert.deepEqual(await row.getByRole('cell').allTextContents(), [name,mode,status],
      '目录表应显示实际挂载权限，离线目录不显示访问权限：' + name)
  }
  const mark = label => { stage = label }
  const offlineEntry = await mounted(other, roots, fixture, api, mark,
    async () => {
      await exerciseLeases({ local, api, compose, roots, fixture, mark })
      await exerciseDrafts({ local, fixture, mark, checkLogs })
      await exerciseSaves({ local, fixture, mark, roots })
    })
  checkLogs('fictional-outside-data','fictional-env-data')
  console.log('Mounted search, selection, read-only aliases and boundary checks OK')
  await other.close()
  console.log('New browser, persistence and mount permissions OK')

  await start('password')
  const locked = await local()
  await show(locked,'实例密码')
  await rejected(await locked.request.get(api('settings')))
  await rejected(await locked.request.get(api('roots')))
  await rejected(await locked.request.get(api('projects')))
  await rejected(await locked.request.post(api('projects/' + offlineEntry.id + '/open'), {data:{}}))
  const unlock = async value => {
    await locked.locator('input').fill(value)
    await click(locked, '解锁工作空间')
  }
  await unlock('fictional-incorrect')
  await show(locked,'密码错误或会话已失效，请重试。')
  await unlock(password)
  await show(locked, 'Workspace')
  stage = 'offline mount'
  const offline = (await json(locked,'projects?rootId=' + roots[1].id)).items
  assert.equal(offline.length, 1)
  assert.equal(offline[0].id, offlineEntry.id)
  assert.equal(offline[0].available, false)
  const auth = {'X-CSRF-TOKEN':(await json(locked,'session')).csrfToken}
  assert.equal((await locked.request.post(api('projects/' + offlineEntry.id + '/open'), {
    headers:auth, data:{rootId:roots[1].id,relativePath:'edge',files:['stack.yml']}
  })).status(),409)
  await locked.locator('.mount-entry').filter({hasText:'edge'}).getByText(/Offline/).waitFor()
  stage = 'password sessions'
  await click(locked, 'Open example')
  await show(locked, 'Merged services · web, api')
  const stranger = await local()
  await rejected(await stranger.request.get(api('roots')))
  const old = await browser.newContext({storageState: await locked.context().storageState()})
  await click(locked,'Sign out')
  await show(locked,'实例密码')
  await rejected(await old.request.get(api('settings')))
  await unlock(password)
  await show(locked,'Workspace')
  assert.equal(await locked.getByRole('button', {name: 'Resume Multi-environment example'}).count(), 0)
  assert.equal((await json(locked,'roots')).items[0].id, roots[0].id)
  const token = (await json(locked,'session')).csrfToken
  await click(locked,'Open read-only · 开发 / team/original/worker')
  await click(locked,'Start editing')
  await locked.getByRole('button',{name:'End editing'}).waitFor()
  async function idleExpiry() {
    await sleep(62000)
    await rejected(await locked.request.get(api('roots')))
    await locked.getByRole('button',{name:'End editing'}).waitFor({state:'hidden',timeout:10000})
    checkLogs(password,'fictional-incorrect',token)
    console.log('Password, logout and idle expiry OK')
  }
  // Settle both before changing the primary deployment or removing the image.
  const [idle, editor] = await Promise.allSettled([idleExpiry(), editorJourney()])
  if (idle.status === 'rejected') throw idle.reason
  if (editor.status === 'rejected') {
    stage = 'temporary projects'
    throw editor.reason
  }

  await start('proxy')
  const gateway = endpoint('gateway')
  assert.equal((await fetch(gateway, {headers})).status,401)
  assert.equal((await fetch(url, {headers:{'X-Studio-Proxy':'fictional-wrong'}})).status,401)
  const trusted = await browser.newPage({extraHTTPHeaders:{'X-Test-Auth':'fictional-approved'}})
  await trusted.goto(gateway)
  await show(trusted,'Workspace')
  await rejected(await trusted.request.get(api('roots')))
  checkLogs(proxy,'fictional-wrong')
  console.log('Reverse proxy and direct access denial OK')
} catch (error) {
  reportFailure(stage, error)
} finally {
  for (const cleanup of [
    () => browser?.close(),
    () => deployed && compose('down', '--volumes'),
    () => built && docker(['image', 'rm', image]),
    () => rmSync(dir, {recursive:true, force:true})
  ]) {
    try { await cleanup() } catch (error) { reportFailure('cleanup', error) }
  }
}
