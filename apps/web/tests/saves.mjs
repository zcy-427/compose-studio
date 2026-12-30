import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export async function exerciseSaves({ local, fixture, mark }) {
  mark('project save: baseline')
  fixture("mkdir /workspace/dev/shop && cd /workspace/dev/shop && " +
    "printf 'services:\n  web:\n    image: nginx:alpine\n    ports:\n      - \"127.0.0.1:8080:80\"\n    depends_on:\n      - api\n  api:\n    image: nginx:alpine\n' > compose.yaml && " +
    "printf 'services:\n  api:\n    ports:\n      - \"127.0.0.1:8080:80\"\n' > compose.dev.yaml && " +
    "printf 'services:\n  api:\n    restart: unless-stopped' > compose.prod.yaml")
  const disk = () => [
    fixture('cat /workspace/dev/shop/compose.yaml'),
    fixture('cat /workspace/dev/shop/compose.dev.yaml'),
    fixture('cat /workspace/dev/shop/compose.prod.yaml')
  ]
  const original = disk()
  const expected = [original[0].replace('nginx:alpine','nginx:stable'), original[1].replace('8080','8081'), original[2]]
  const page = await local()
  const button = name => page.getByRole('button', { name, exact:true })
  const status = text => page.locator('.lease-bar').getByText(text, { exact:true }).waitFor()
  const open = async () => {
    await button('Open read-only · 开发 / shop').click()
    await button('Open read-only').click()
    await button('Service api').waitFor()
    await button('Start editing').click()
    await button('End editing').waitFor()
  }
  const source = path => page.locator('.file-list button').filter({hasText:path}).click()
  const replace = async (find, value) => {
    await page.locator('.view-line').filter({hasText:find}).first().click()
    await page.keyboard.press('End')
    await page.keyboard.press('Shift+Home')
    await page.keyboard.insertText(value)
  }
  const save = () => page.keyboard.press('Control+s')
  const requests = []
  page.on('request', r => { if (r.url().endsWith('/saves')) requests.push(r.postDataJSON()) })
  await open()
  await source('compose.yaml')
  await replace('image:', 'image: nginx:stable')
  await source('compose.dev.yaml')

  // Send the very same frozen draft directly only where the UI refuses to POST.
  const blocked = async (code, expectedStatus) => {
    mark('project save: ' + code)
    const put = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/draft'))
    await save()
    const response = await put
    assert.equal(response.status(), 200)
    await status('Not written. Check errors or unverified items in affected environments.')
    assert.equal(requests.length, 0)
    const req = response.request()
    const { claim, snapshot } = req.postDataJSON()
    const { revision } = await response.json()
    const headers = await req.allHeaders()
    const baseFiles = snapshot.baseFiles.flatMap((base, i) =>
      snapshot.files.some(f => f.path === base.path) ? [{...base, fileId:'f' + i}] : [])
    const result = await page.request.post(req.url().replace(/draft$/, 'saves'), {
      headers: { 'X-Edit-Lease':headers['x-edit-lease'], 'X-CSRF-TOKEN':headers['x-csrf-token'] },
      data:{ claim, expectedRevision:revision, requestId:randomUUID(), baseFiles,
        confirmations:[], risks:[], confirmedRiskIds:[] }
    })
    const problem = await result.json()
    assert.equal(problem.code, code)
    assert.equal(result.status(), expectedStatus)
    if (expectedStatus === 422) assert.ok(problem.line > 0 && problem.column > 0)
    assert.deepEqual(disk(),original)
  }
  await blocked('RISK_CONFIRMATION_REQUIRED',409)
  // Delete an existing closing quote: typing an opening quote may auto-pair it.
  await page.locator('.view-line').filter({hasText:'8080:80'}).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await page.locator('.editor-status').getByText(/YAML syntax error/).waitFor()
  await blocked('YAML_SYNTAX_ERROR',422)
  await replace('8080:80','- "127.0.0.1:8081:80"')
  await status('Draft saved, not written to disk')
  assert.deepEqual(disk(),original)

  mark('project save: partial request')
  await page.route('**/saves', route => {
    const data = route.request().postDataJSON()
    data.baseFiles.pop()
    return route.continue({postData:JSON.stringify(data)})
  }, {times:1})
  const rejected = page.waitForResponse(r => r.url().endsWith('/saves'))
  await save()
  const rejection = await rejected
  assert.equal(rejection.status(),409)
  assert.equal((await rejection.json()).code, 'MODIFICATION_SET_MISMATCH')
  await status('Project save failed. Changes remain in the draft.')
  assert.deepEqual(disk(),original)

  mark('project save: two files')
  const response = page.waitForResponse(r => r.url().endsWith('/saves'))
  await save()
  const receipt = await (await response).json()
  assert.equal(receipt.state, 'SAVED', receipt.code)
  await status('Disk updated')
  const data = requests.at(-1)
  assert.equal(receipt.requestId, data.requestId)
  assert.equal(receipt.revision, data.expectedRevision + 1)
  assert.deepEqual(data.baseFiles.map(f => f.path).sort(), ['compose.dev.yaml','compose.yaml'])
  assert.deepEqual([data.confirmations, data.risks, data.confirmedRiskIds], [[],[],[]])
  assert.equal(await page.locator('.file-list i').count(),0)
  assert.deepEqual(disk(),expected)
  await button('Service api').getByText('8081:80').waitFor()
  if (process.env.STUDIO_TEST_SCREENSHOTS)
    await page.screenshot({path:join(process.env.STUDIO_TEST_SCREENSHOTS,'3-saved.png')})
  await button('Workspace').click()
  await open()
  await page.locator('.view-line').filter({hasText:'nginx:stable'}).waitFor()
  await source('compose.dev.yaml')

  mark('project save: newer edits')
  await replace('8081:80','- "127.0.0.1:8082:80"')
  await page.locator('.file-list i').waitFor()
  const pending = Promise.withResolvers()
  const started = page.waitForRequest('**/saves')
  await page.route('**/saves', async route => { await pending.promise; await route.continue() }, {times:1})
  await save()
  await started
  await replace('8082:80','- "127.0.0.1:8083:80"')
  pending.resolve()
  await status('Draft saved, not written to disk')
  assert.equal(await page.locator('.file-list i').count(),1)
  expected[1] = expected[1].replace('8081','8082')
  assert.deepEqual(disk(),expected)
  await button('Save project').click()
  await status('Disk updated')
  expected[1] = expected[1].replace('8082','8083')
  assert.deepEqual(disk(),expected)
  assert.equal(new Set(requests.map(r => r.requestId)).size, requests.length)

  mark('project save: external change after draft')
  await replace('8083:80','- "127.0.0.1:8084:80"')
  await page.locator('.file-list i').waitFor()
  await page.route('**/saves', route => {
    fixture("printf '# external\n' >> /workspace/dev/shop/compose.dev.yaml")
    return route.continue()
  }, {times:1})
  await save()
  await status('Not written. Files or revision changed.')
  expected[1] += '# external\n'
  assert.deepEqual(disk(),expected)
  await page.close()
  console.log('Project save, full target set, safety gates, late edits and disk readback OK')
}
