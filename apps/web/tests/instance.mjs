import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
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
const browser = await chromium.launch()
const compose = (...args) => execFileSync('docker',
  ['compose', '-p', project, '-f', deploy, '-f', override, ...args], { encoding: 'utf8', timeout: 90000 })
const endpoint = service => 'http://' + compose('port', service, '8080').trim()
let url
async function start() {
  // Keep the same origin when Docker stops and starts the container.
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  await once(socket, 'close')
  writeFileSync(override, `services:
  studio:
    ports: !override ["127.0.0.1:${port}:8080"]
networks:
  default:
    driver_opts:
      com.docker.network.bridge.enable_ip_masquerade: "false"
`)
  compose('up', '-d', '--pull', 'never', '--no-build', '--force-recreate')
  url = endpoint('studio')
  await ready()
}
async function ready() {
  for (let i=0; i<90; i++) {
    const r = await fetch(url + '/api/v1/session').catch(() => null)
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
try {
  await start()
  const page = await local()
  await show(page, '尚未授权工作目录')
  await rejected(await page.request.get(api('settings'), {headers:{'X-Forwarded-For':'192.0.2.1'}}))
  const saved = await json(page, 'settings')
  page.on('response', response => {
    if (!response.ok()) console.log('HTTP error', new URL(response.url()).pathname, response.status())
  })
  compose('stop','db')
  await click(page, '刷新')
  await show(page, '数据库暂不可用')
  compose('start','db')
  await sleep(3000)
  await click(page, '重新连接')
  await show(page, '工作空间')
  compose('stop','studio')
  await click(page, '刷新')
  await show(page, '无法连接实例服务')
  compose('start','studio')
  await ready()
  await click(page,'重新连接')
  await show(page, '工作空间')
  assert.deepEqual(await json(page,'settings'), saved)
  await page.close()
  compose('down')
  console.log('Service and database recovery OK')

  await start()
  const other = await local()
  await show(other, '工作空间')
  assert.deepEqual(await json(other, 'settings'), saved)
  await other.close()
  console.log('New browser and persistence OK')

} finally {
  await browser.close()
  compose('down','--volumes')
  rmSync(dir,{recursive:true,force:true})
}
