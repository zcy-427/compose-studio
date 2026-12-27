import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const deploy = fileURLToPath(new URL('../../../deploy/compose.yaml', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'studio-e2e-'))
const override = join(dir, 'check.yaml')
const project = 'studio-test-' + Date.now()
const password = 'fictional-unlock-example'
const proxy = 'fictional-proxy-secret-for-testing-only'
const headers = { 'X-Studio-Proxy': proxy }
const browser = await chromium.launch()
const compose = (...args) => execFileSync('docker',
  ['compose', '-p', project, '-f', deploy, '-f', override, ...args], { encoding: 'utf8', timeout: 90000 })
const endpoint = service => 'http://' + compose('port', service, '8080').trim()
const mount = file => JSON.stringify(join(dir, file).replaceAll('\\', '/'))
let url
async function start(mode, withRoots = true) {
  // Keep the same origin when Docker stops and starts the container.
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  await once(socket, 'close')
  writeFileSync(join(dir, 'access'), mode === 'password' ? password : proxy)
  writeFileSync(join(dir, 'roots'), JSON.stringify(withRoots ? [
    {key:'dev', name:'开发', mode:'RW'}, {key:'prod', name:'生产', mode:'RO'},
    {key:'limited', name:'Limited', mode:'RW'}, {key:'missing', name:'Offline', mode:'RO'}
  ] : []))
  writeFileSync(join(dir, 'nginx.conf'), `events {}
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
  writeFileSync(override, `services:
  studio:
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
      - type: bind
        source: ${mount('empty')}
        target: /workspace/limited
        read_only: true
    tmpfs:
      - /workspace/dev:mode=1777
      - /workspace/prod:mode=1777
${mode === 'proxy' ? `  gateway:
    image: nginx:1.27-alpine
    depends_on: [studio]
    ports: ["127.0.0.1::8080"]
    volumes:
      - type: bind
        source: ${mount('nginx.conf')}
        target: /etc/nginx/nginx.conf
        read_only: true` : ''}
networks:
  default:
    driver_opts:
      com.docker.network.bridge.enable_ip_masquerade: "false"
`)
  compose('up', '-d', '--pull', 'never', '--no-build', '--force-recreate')
  url = endpoint('studio')
  await ready(mode === 'proxy' ? headers : {})
}
async function ready(extra = {}) {
  for (let i=0; i<90; i++) {
    const r = await fetch(url + '/api/v1/session', {headers:extra}).catch(() => null)
    if (r?.ok) return
    await sleep(500)
  }
  throw Error('Studio not ready')
}

const api = path => url + '/api/v1/' + path
const show = (page, text) => page.getByText(text, {exact:true}).first().waitFor({timeout:18000})
const click = (page, name) => page.getByRole('button', {name, exact:true}).click()
const json = async (page, path) => (await page.request.get(api(path))).json()
const local = async () => {
  const page = await browser.newPage({viewport:{width:1366,height:768}})
  await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort())
  await page.goto(url)
  return page
}
const rejected = async response => assert.ok([401,403].includes(response.status()), 'expected access denial')
const checkLogs = (...values) => {
  const logs = compose('logs')
  for (const value of values) assert.ok(!logs.includes(value), 'secret in logs')
}

try {
  mkdirSync(join(dir, 'empty'))
  await start('local', false)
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
  await click(page, 'Collapse preferences')
  await page.getByRole('button',{name:'Expand preferences'}).waitFor()
  const saved = await json(page, 'settings')
  assert.deepEqual(saved.preferences,{language:'en',theme:'dark',panel:'collapsed'})
  checkLogs(password, session.csrfToken)
  console.log('Local workspace, CSRF, settings revision and preferences OK')

  page.on('response', response => {
    if (!response.ok()) console.log('HTTP error', new URL(response.url()).pathname, response.status())
  })
  compose('stop','db')
  await click(page, 'Refresh')
  await show(page, 'Database unavailable')
  compose('start','db')
  await sleep(3000)
  await click(page, 'Reconnect')
  await show(page, 'Workspace')
  compose('stop','studio')
  await click(page, 'Expand preferences')
  await show(page, 'Instance unreachable')
  await show(page, 'Save unconfirmed. Reconnect to check your preferences.')
  compose('start','studio')
  await ready()
  await click(page,'Reconnect')
  await show(page, 'Workspace')
  assert.deepEqual(await json(page,'settings'), saved)
  await page.close()
  compose('down')
  console.log('Service and database recovery OK')

  await start('local')
  const other = await local()
  await show(other, 'Workspace')
  assert.deepEqual(await json(other, 'settings'), saved)
  await other.getByRole('button',{name:'Expand preferences'}).waitFor()
  const roots = (await json(other,'roots')).items
  assert.deepEqual(roots.map(r=>[r.name,r.mode,r.available]),[
    ['开发','RW',true],['生产','RO',true],['Limited','RO',true],['Offline','RO',false]
  ])
  for (const root of roots) assert.deepEqual(Object.keys(root).sort(),['available','id','mode','name'])
  await show(other,'开发')
  await show(other,'Offline')
  await other.close()
  console.log('New browser, persistence and mount permissions OK')

  await start('password')
  const locked = await local()
  await show(locked,'实例密码')
  await rejected(await locked.request.get(api('settings')))
  await rejected(await locked.request.get(api('roots')))
  const unlock = async value => {
    await locked.locator('input').fill(value)
    await click(locked, '解锁工作空间')
  }
  await unlock('fictional-incorrect')
  await show(locked,'密码错误或会话已失效，请重试。')
  await unlock(password)
  await show(locked, 'Workspace')
  const stranger = await local()
  await rejected(await stranger.request.get(api('roots')))
  const old = await browser.newContext({storageState: await locked.context().storageState()})
  await click(locked,'Sign out')
  await show(locked,'实例密码')
  await rejected(await old.request.get(api('settings')))
  await unlock(password)
  await show(locked,'Workspace')
  assert.equal((await json(locked,'roots')).items[0].id, roots[0].id)
  const token = (await json(locked,'session')).csrfToken
  await sleep(62000)
  await rejected(await locked.request.get(api('roots')))
  checkLogs(password,'fictional-incorrect',token)
  console.log('Password, logout and idle expiry OK')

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
} finally {
  await browser.close()
  compose('down','--volumes')
  rmSync(dir,{recursive:true,force:true})
}
