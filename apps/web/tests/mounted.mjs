import assert from 'node:assert/strict'
import { join } from 'node:path'

// Static fixtures in the isolated test deployment only. Never execute their contents.
export const seed = `
cd /workspace/dev
mkdir -p team/dashboard/worker backups data volumes .git /workspace/prod/edge /tmp/external
printf 'services:\n  web: {image: nginx:alpine}\n' > team/dashboard/compose.yaml
printf 'services:\n  web: {restart: always}\n' > team/dashboard/compose.dev.yaml
printf 'services:\n  metrics: {image: example:1}\n' > team/dashboard/metrics.yml
printf 'services:\n  worker: {image: busybox:1}\n' > team/dashboard/worker/docker-compose.yml
printf 'services:\n  edge: {image: nginx:alpine}\n' > /workspace/prod/edge/stack.yml
echo 'TOKEN=fictional-env-data' > team/dashboard/.env
cp team/dashboard/.env team/dashboard/.env.prod.yaml
for dir in backups data volumes .git /tmp/external; do
  echo 'fictional-outside-data' > "$dir/compose.yaml"
done
ln -s /tmp/external linked
ln -s /tmp/external/compose.yaml team/dashboard/outside.yml
`

export async function mounted(page, roots, fixture, api, stage, leases) {
  const [dev, prod, limited] = roots
  const button = name => page.getByRole('button', {name, exact:true})
  const click = name => button(name).click()
  const show = text => page.getByText(text,{exact:true}).first().waitFor()
  const get = async path => (await page.request.get(api(path))).json()
  const headers = {'X-CSRF-TOKEN':(await get('session')).csrfToken}
  const capture = async name => {
    const folder = process.env.STUDIO_TEST_SCREENSHOTS
    if (folder) await page.screenshot({path:join(folder, name + '.png'), fullPage:true})
  }
  const reads = []
  page.on('request', request => {
    if (request.url().endsWith('/open')) reads.push(request.postDataJSON().files)
  })
  stage('mount discovery')
  const path = 'team/dashboard'
  const inspect = root => 'Open read-only · ' + root.name + ' / ' + path
  await button(inspect(dev)).waitFor()
  const entries = (await get('projects')).items
  assert.equal(entries.length, 7)
  assert.ok(!/workspace\/|outside|\.env|fictional|nginx|physicalKey/.test(JSON.stringify(entries)))
  const aliases = entries.filter(e => e.relativePath === path)
  const primary = aliases.find(e => e.rootId === dev.id)
  const alias = aliases.find(e => e.rootId === limited.id)
  assert.equal(primary.id, alias.id)
  assert.equal(primary.mode, 'RW')
  assert.equal(alias.mode, 'RO')
  assert.deepEqual(primary.candidates,['compose.dev.yaml','compose.yaml','metrics.yml'])
  const edge = entries.find(e => e.rootId === prod.id)
  assert.equal(edge.relativePath, 'edge')
  assert.equal((await get('projects?q=TEAM%2FDASH&limit=1')).nextCursor,1)
  assert.equal((await get('projects?q=worker&rootId=' + dev.id)).items.length,1)
  await capture('40-discovery')
  await click(inspect(dev) + '/worker')
  await show('Merged services · worker')
  await click('Workspace')
  await button(inspect(dev)).waitFor()
  assert.deepEqual(reads.splice(0),[['docker-compose.yml']])
  const search = page.getByRole('searchbox')
  await search.fill('dashBOARD/wo')
  assert.equal(await page.locator('.mount-entry').count(),3)
  await search.fill('EDGE')
  assert.equal(await page.locator('.mount-entry').count(),1)
  await click('Assign files · 生产 / edge')
  assert.ok(await button('Open read-only').isDisabled())
  await page.getByRole('combobox',{name:'Add file'}).selectOption({label:'stack.yml'})
  await click('Cancel')
  assert.deepEqual(reads,[])
  await click('Assign files · 生产 / edge')
  await page.getByRole('combobox',{name:'Add file'}).selectOption({label:'stack.yml'})
  await click('Open read-only')
  await show('Merged services · edge')
  await show('生产 / edge · Entry access: Read only')
  await click('Workspace')

  stage('mount read-only inspection')
  const original = fixture('cd /workspace/dev/team/dashboard && cat compose.yaml compose.dev.yaml metrics.yml')
  for (const root of [dev, limited]) {
    await click(inspect(root))
    await show('Unassigned · metrics.yml')
    await capture('40-combination')
    await click('Open read-only')
    await show('Merged services · web')
    await show(root.name + ' / team/dashboard · Entry access: ' + (root === dev ? 'Read and write' : 'Read only'))
    assert.deepEqual(reads.at(-1),['compose.dev.yaml','compose.yaml'])
    assert.equal(await button('Add service').count(),0)
    assert.equal(await button('Properties').count(),0)
    await click('Service web')
    await page.locator('.view-line').first().waitFor()
    const lines = page.locator('.view-lines')
    const before = await lines.innerText()
    await page.keyboard.press('End')
    await page.keyboard.insertText('not-an-edit')
    await page.keyboard.press('Control+s')
    if (root === limited) await show('Not written. File or entry is read only.')
    assert.equal(await lines.innerText(),before)
    await click('Merged')
    await page.getByRole('region',{name:'Read only'}).getByText(/always/).waitFor()
    await capture('40-inspect')
    await click('Workspace')
  }
  assert.equal(fixture('cd /workspace/dev/team/dashboard && cat compose.yaml compose.dev.yaml metrics.yml'),original)
  await click(inspect(dev))
  await page.getByRole('combobox',{name:'Add file'}).selectOption({label:'metrics.yml'})
  await click('Open read-only')
  await show('Merged services · web, metrics')
  await click('Workspace')
  await button(inspect(dev)).waitFor()

  await leases()
  stage('mount path boundary')
  const payload = {rootId:dev.id,relativePath:path,files:['compose.yaml']}
  const endpoint = api('projects/' + primary.id + '/open')
  const read = change => page.request.post(endpoint,{headers,data:{...payload,...change}})
  assert.equal((await page.request.post(endpoint,{data:payload})).status(),403)
  for (const change of [{rootId:prod.id},{relativePath:'../prod/edge'},{relativePath:'/tmp/external'},
      {relativePath:'team//dashboard'},{files:['../compose.yaml']},{files:['.env']},{files:['outside.yml']},
      {files:['compose.yaml','compose.yaml']}]) {
    const result = await read(change)
    assert.equal(result.status(),409)
    assert.deepEqual(await result.json(),{code:'ENTRY_UNAVAILABLE'})
  }
  fixture('cd /workspace/dev/team/dashboard && mv compose.yaml saved && ln -s /tmp/external/compose.yaml compose.yaml')
  assert.equal((await read({})).status(),409)
  fixture('cd /workspace/dev/team && mv dashboard original && ln -s /tmp/external dashboard')
  assert.equal((await read({})).status(),409)
  const refreshed = page.waitForResponse(r => r.url().startsWith(api('projects?')))
  await click('Refresh')
  await refreshed
  await button(inspect(dev)).waitFor({state:'hidden'})
  await page.locator('.mount-entry').filter({hasText:'edge'}).waitFor()
  assert.equal((await get('projects?rootId=' + dev.id)).items.some(e => e.relativePath === path),false)
  return edge
}
