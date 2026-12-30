import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const button = (page, name) => page.getByRole('button',{name, exact:true})
const click = (page, name) => button(page, name).click()
const capture = async (page, name) => {
  const folder = process.env.STUDIO_TEST_SCREENSHOTS
  if (folder) await page.screenshot({path:join(folder,'41-' + name + '.png')})
}

// Hold an independent project write transaction in the disposable test database.
// Roll back the no-op update; no lock state or session credentials are injected.
async function holdWrite(compose) {
  const sql = ['db','psql','-XAt','-U','studio','-d','studio','-c']
  compose('exec','-T','-d', ...sql, `BEGIN;
    UPDATE projects SET created_at = created_at WHERE id IN
      (SELECT project_id FROM project_entries WHERE relative_path = 'team/dashboard/worker');
    SELECT pg_sleep(3); ROLLBACK;`)
  for (let i=0; i<12; i++) {
    const sleeping = compose('exec','-T', ...sql,
      "SELECT count(*) FROM pg_stat_activity WHERE wait_event = 'PgSleep'").trim()
    if (sleeping === '1') return
    await sleep(100)
  }
  throw Error('Test write did not start')
}

export async function exerciseLeases({local, api, compose, roots, fixture, mark}) {
  mark('lease competition')
  const [dev,,limited,,mirror] = roots
  const relativePath = 'team/dashboard/worker'
  const entry = root => ({rootId:root.id,relativePath})
  const pages = await Promise.all([local(),local()])
  const [a,b] = pages
  const open = async (page, root) => {
    await click(page, 'Open read-only · ' + root.name + ' / ' + relativePath)
    await button(page,'Service worker').waitFor()
  }
  await Promise.all(pages.map(page => button(page,'Open read-only · 开发 / ' + relativePath).waitFor()))
  const project = (await (await a.request.get(api('projects?q=worker&rootId=' + dev.id))).json()).items[0]
  const path = api('projects/' + project.id + '/lease')
  const inspect = async () => (await a.request.get(path + '?' + new URLSearchParams(entry(dev)))).json()
  const before = fixture('cat /workspace/dev/team/dashboard/worker/docker-compose.yml')
  const clients = await Promise.all(pages.map(async (page,i) => {
    const headers = {'X-CSRF-TOKEN':(await (await page.request.get(api('session'))).json()).csrfToken}
    const claim = {entry:entry(i ? mirror : dev),tabId:randomUUID(),generation:0}
    return {
      claim,
      save: (claim, token) => page.request.post(path.replace(/lease$/, 'saves'), {
        headers:{...headers,'X-Edit-Lease':token},
        data:{claim,expectedRevision:0,requestId:randomUUID(),baseFiles:[],confirmations:[{}],risks:[],confirmedRiskIds:[]}
      }),
      acquire: (data, takeover = false) => page.request.post(path + 's?takeover=' + takeover,{headers,data}),
      send: (method,data,token) => page.request.fetch(path,{method,data,headers:{...headers,'X-Edit-Lease':token}})
    }
  }))
  const results = await Promise.all(clients.map(c => c.acquire(c.claim)))
  assert.deepEqual(results.map(r => r.status()).sort(),[200,409])
  const index = results.findIndex(r => r.ok())
  const winner = clients[index]
  const {lease,status} = await results[index].json()
  const claim = {...winner.claim,generation:status.generation}
  const renew = (patch = {}) => winner.send('PUT',{...claim,...patch},lease)
  const visible = await inspect()
  assert.equal(visible.occupied,true)
  assert.ok(!('lease' in visible || 'tabId' in visible || 'holderRef' in visible))
  for (const takeover of [false,true]) {
    assert.equal((await winner.acquire({...claim,entry:entry(limited)},takeover)).status(),403)
  }
  assert.equal((await clients[1-index].send('PUT',claim,lease)).status(),409)
  assert.equal((await renew({tabId:randomUUID()})).status(),409)
  assert.equal((await winner.send('PUT',claim,randomUUID())).status(),409)
  assert.equal((await renew({entry:entry(index ? dev : mirror)})).status(),409)
  assert.equal((await renew({generation:0})).status(),409)
  const renewed = await (await renew()).json()
  assert.equal(renewed.generation,status.generation)
  assert.ok(Date.parse(renewed.expiresAt) > Date.parse(status.expiresAt))
  assert.equal(fixture('cat /workspace/dev/team/dashboard/worker/docker-compose.yml'),before)

  mark('lease write exclusion')
  await holdWrite(compose)
  const releasing = winner.send('DELETE',claim,lease)
  await sleep(250)
  assert.equal((await inspect()).occupied,true)
  assert.equal((await releasing).status(),204)
  assert.equal((await renew()).status(),409)
  assert.equal((await winner.acquire(claim)).status(),409)

  mark('lease handoff')
  await Promise.all([open(a,dev),open(b,mirror)])
  await click(a,'Start editing')
  await button(a,'End editing').waitFor()
  const service = page => button(page,'Service worker')
  async function edit(page, tag) {
    await click(page,'Service worker')
    await page.keyboard.press('End')
    await page.keyboard.insertText(' # ' + tag)
    await page.locator('.view-line').filter({hasText:tag}).waitFor()
    await button(page,'Undo').waitFor()
  }
  await edit(a,'local-a')
  await click(b,'Request takeover')
  await a.getByText(/Another device requested control/).waitFor()
  await capture(a,'handoff')
  await capture(b,'waiting')
  assert.equal(await button(b,'End editing').count(),0)
  a.once('dialog',d => d.dismiss())
  await click(a,'End editing')
  await button(a,'End editing').waitFor()
  fixture("printf 'services:\\n  worker: {image: busybox:2}\\n' > /workspace/dev/team/dashboard/worker/docker-compose.yml")
  a.once('dialog',d => d.accept())
  await click(a,'End editing')
  await a.getByText(/This tab retains its copy/).waitFor()
  await click(b,'Take over and reload')
  await button(b,'End editing').waitFor()
  await service(b).getByText('busybox:2',{exact:true}).waitFor()
  assert.equal((await (await winner.save(claim,lease)).json()).code,'LEASE_LOST')
  assert.equal(await b.getByText(/local-a/).count(),0)
  assert.equal((await renew()).status(),409)
  assert.equal(await button(a,'Undo').count(),0)
  await a.keyboard.press('Control+z')
  await a.locator('.view-line').filter({hasText:'local-a'}).waitFor()

  mark('lease disconnection and expiry')
  await edit(b,'local-b')
  // Lose the lease channel, leaving the application and the open buffer available.
  await b.route('**/lease*', route => route.abort())
  await b.getByText(/This tab retains its copy/).waitFor()
  assert.equal((await b.locator('.lease-bar').innerText()).match(/Read only/g)?.length,1)
  await capture(b,'disconnected')
  const pending = await inspect()
  assert.equal(pending.occupied,true)
  const contender = {...clients[0].claim,generation:pending.generation}
  assert.equal((await clients[0].acquire(contender)).status(),409)
  assert.equal((await clients[0].acquire(contender,true)).status(),202)
  assert.equal((await inspect()).generation,pending.generation)
  await button(a,'Start editing').waitFor({timeout:31000})
  assert.equal((await inspect()).occupied,false)
  await b.unroute('**/lease*')
  await b.locator('.view-line').filter({hasText:'local-b'}).waitFor()
  assert.equal(await button(b,'End editing').count(),0)
  assert.equal((await clients[0].acquire(contender)).status(),409)
  const acquired = await clients[0].acquire({...contender,generation:(await inspect()).generation})
  assert.equal(acquired.status(),200)
  const orphan = await acquired.json()
  assert.ok(orphan.status.generation > pending.generation)
  const old = {...contender,generation:orphan.status.generation}
  await sleep(Date.parse(orphan.status.expiresAt) - Date.parse(orphan.status.lastActive) + 150)
  assert.equal((await clients[0].send('PUT',old,orphan.lease)).status(),409)
  assert.equal((await clients[0].send('DELETE',old,orphan.lease)).status(),409)
  assert.equal((await (await clients[0].save(old,orphan.lease)).json()).code,'LEASE_LOST')
  assert.equal(fixture('cat /workspace/dev/team/dashboard/worker/docker-compose.yml').trim(),
    'services:\n  worker: {image: busybox:2}')
  await Promise.all(pages.map(p => p.close()))
  console.log('Exclusive editing, handoff, disconnected copies and lease expiry OK')
}
