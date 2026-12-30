import assert from 'node:assert/strict'
import { join } from 'node:path'

const button = (page, name) => page.getByRole('button', {name, exact:true})
const click = (page, name) => button(page, name).click()
const status = (page, text) => page.locator('.lease-bar').getByText(text, {exact:true}).waitFor()
const capture = async (page, name) => {
  if (process.env.STUDIO_TEST_SCREENSHOTS)
    await page.screenshot({path:join(process.env.STUDIO_TEST_SCREENSHOTS, '2-' + name + '.png')})
}
const line = (page, text) => page.locator('.view-line').filter({hasText:text})
const saved = 'Draft saved, not written to disk'
const restored = 'Draft restored, not written to disk'
const failed = 'Draft save failed. Your input is still in this tab.'
const yaml = port => 'services:\n  api:\n    ports:\n      - "127.0.0.1:' + port + ':80"\n'
const source = async page => {
  await page.locator('.file-list button').filter({hasText:'compose.dev.yaml'}).click()
  await line(page, 'ports:').waitFor()
}
async function edit(page, text) {
  await line(page, 'ports:').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(text)
  await status(page,'Saving draft…')
}

export async function exerciseDrafts({local, fixture, mark, checkLogs}) {
  mark('draft after idle')
  fixture("mkdir /workspace/dev/drafts && cd /workspace/dev/drafts && " +
    "printf 'services:\n  api:\n    image: nginx:alpine\n' > compose.yaml && " +
    "printf 'services:\n  api:\n    ports:\n      - \"127.0.0.1:8080:80\"\n' > compose.dev.yaml")
  const disk = () => fixture('cd /workspace/dev/drafts && cat compose.yaml compose.dev.yaml')
  const original = disk()
  assert.equal(original.trimEnd(), 'services:\n  api:\n    image: nginx:alpine\n' + yaml(8080).trimEnd())
  const [a,b] = await Promise.all([local(),local()])
  const writes = []
  const open = async (page, root) => {
    await click(page,'Open read-only · ' + root + ' / drafts')
    await click(page,'Open read-only')
    await button(page,'Service api').waitFor()
  }
  const begin = async page => {
    await click(page,'Start editing')
    await button(page,'End editing').waitFor()
  }
  const sent = []
  for (const page of [a,b]) page.on('request', req => {
    if (req.method() !== 'PUT' || !req.url().endsWith('/draft')) return
    writes.push(Date.now())
    sent.push(JSON.stringify(req.postDataJSON().snapshot))
  })
  await open(a,'开发')
  await begin(a)
  await source(a)
  const start = Date.now()
  await edit(a,yaml(8081))
  await status(a,saved)
  assert.equal(writes.length,1)
  assert.ok(writes[0] - start >= 900)
  assert.equal(disk(),original)
  await capture(a,'saved')
  await click(a,'Workspace')
  await open(a,'开发')
  await begin(a)
  await status(a,restored)
  await source(a)
  await line(a,'8081:80').waitFor()
  await button(a,'Service api').getByText('8081:80').waitFor()
  await capture(a,'reopened')

  mark('draft with unfinished YAML')
  const broken = yaml(8081).replace('80"\n','80\n')
  await edit(a,broken)
  const stale = page => page.locator('.stale').getByText('Canvas out of date until fixed').waitFor()
  await stale(a)
  assert.ok(await button(a,'Service api').isDisabled())
  await status(a,saved)
  assert.equal(disk(),original)
  await click(a,'Workspace')
  await open(a,'开发')
  await begin(a)
  await status(a,restored)
  await stale(a)
  assert.ok(await button(a,'Service api').isDisabled())
  assert.ok(!(await line(a,'8081:80').innerText()).includes('"127.0.0.1:8081:80"'))
  await capture(a,'stale')

  mark('draft privacy and handoff')
  // Observe the current generation, not the lease from before the two reopens.
  await open(b,'Mirror')
  const secret = 'fictional-inline-2'
  const variable = 'fictional-session-2'
  await click(a,'Session variables')
  const panel = a.getByRole('dialog')
  await panel.getByLabel('Add variable',{exact:true}).fill('DB_PASSWORD')
  await click(panel,'Add variable')
  await panel.getByLabel('Development DB_PASSWORD',{exact:true}).fill(variable)
  await click(panel,'Done')
  await edit(a,yaml(8082))
  await a.keyboard.press('Control+End')
  await a.keyboard.press('Enter')
  await a.keyboard.press('Shift+Home')
  await a.keyboard.insertText('    environment: {DB_PASSWORD: ' + secret + '}')
  await status(a,saved)
  await a.locator('.lease-bar').getByText(/Sensitive or unverified/).waitFor()
  await a.locator('.lease-bar').getByText(/Variable values/).waitFor()
  await line(a,secret).waitFor()
  await click(b,'Request takeover')
  await a.getByText(/Another device requested control/).waitFor()
  a.once('dialog', d => d.accept())
  await click(a,'End editing')
  await click(b,'Take over and reload')
  await status(b,restored)
  await source(b)
  await line(b,'8082:80').waitFor()
  await line(b,'<omitted>').waitFor()
  await button(b,'Service api').getByText('8082:80').waitFor()
  await b.locator('.resource:enabled').first().waitFor()
  assert.equal(await line(b,secret).count(),0)
  await click(b,'Session variables')
  assert.equal(await b.getByLabel('Development DB_PASSWORD',{exact:true}).count(),0)
  await click(b.getByRole('dialog'),'Done')
  assert.ok(sent.every(body => !body.includes(secret) && !body.includes(variable)))
  checkLogs(secret,variable)
  assert.equal(disk(),original)
  await capture(b,'handoff')

  mark('draft offline and old revision')
  await b.route('**/draft', route => route.abort(), {times:1})
  await edit(b,yaml(8083))
  await status(b,failed)
  await line(b,'8083:80').waitFor()
  await click(b,'Retry')
  await status(b,saved)
  await b.route('**/draft', route => {
    const data = route.request().postDataJSON()
    return route.continue({postData:JSON.stringify({...data,expectedRevision:0})})
  }, {times:1})
  // Observe the actual reply, including unexpected statuses. A failed edit
  // must not leave an unhandled waiter that skips deployment cleanup.
  async function expectRejection(port, expected) {
    const [response] = await Promise.all([
      b.waitForResponse(r => r.url().endsWith('/draft') && r.request().method() === 'PUT'),
      edit(b,yaml(port))
    ])
    assert.equal(response.status(),expected,'Check the rejection status for this draft update')
  }
  await expectRejection(8084,409)
  await status(b,'Draft save failed: newer draft available. Your input is still in this tab.')
  assert.equal(await b.getByText(saved).count(),0)
  await line(b,'8084:80').waitFor()
  await capture(b,'failed')
  assert.equal(disk(),original)

  // A nonconforming client must not be able to store raw sensitive lines.
  mark('draft server rejection')
  await b.route('**/draft', route => {
    const data = route.request().postDataJSON()
    data.snapshot.files[0].lines.push('    DB_PASSWORD: fictional-rejected-2')
    return route.continue({postData:JSON.stringify(data)})
  }, {times:1})
  await expectRejection(8086,400)
  await status(b,failed)
  checkLogs('fictional-rejected-2')
  assert.equal(disk(),original)

  mark('draft baseline changed')
  fixture("printf 'services:\n  api:\n    ports:\n      - \"127.0.0.1:9090:80\"\n' > /workspace/dev/drafts/compose.dev.yaml")
  const external = disk()
  await expectRejection(8085,409)
  await status(b,'Draft save failed: files changed on disk. Your input is still in this tab.')
  await line(b,'8085:80').waitFor()
  b.once('dialog', d => d.accept())
  await click(b,'Workspace')
  b.once('dialog', d => d.accept())
  await open(b,'Mirror')
  await begin(b)
  await b.getByText(/Files or selection changed/).waitFor()
  await click(b,'Compare files')
  await b.getByText(/No reliable baseline/).waitFor()
  const fragments = b.locator('.source-compare pre')
  assert.ok((await fragments.nth(1).innerText()).includes('8083:80'))
  assert.ok((await fragments.nth(2).innerText()).includes('9090:80'))
  await click(b.getByRole('dialog'),'Cancel')
  await source(b)
  await line(b,'9090:80').waitFor()
  assert.equal(disk(),external)
  await capture(b,'external')
  await Promise.all([a.close(),b.close()])
  console.log('Safe drafts, unfinished YAML, handoff, stale revisions and disk isolation OK')
}
