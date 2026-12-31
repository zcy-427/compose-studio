import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export async function exerciseSaves({ local, fixture, mark, roots }) {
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
  const { button, status, open, source, replace, save, requests, blocked } = workbench(page, 'shop', mark, disk, original)
  await open()
  await source('compose.yaml')
  await replace('image:', 'image: nginx:stable')
  await source('compose.dev.yaml')
  await blocked('RISK_CONFIRMATION_REQUIRED',409)
  await removeQuote(page,'8080:80')
  await page.locator('.editor-status').getByText(/YAML syntax error/).waitFor()
  await blocked('YAML_SYNTAX_ERROR',422,['f0'])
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
  let lastDraft
  page.on('request', r => {
    if (r.method() === 'PUT' && r.url().endsWith('/draft')) lastDraft = r.postDataJSON()
  })
  await replace('8083:80','- "127.0.0.1:8084:80"')
  await page.locator('.file-list i').waitFor()
  await page.route('**/saves', route => {
    fixture("printf 'services:\n  api:\n    ports:\n      - \"127.0.0.1:9090:80\"\n    restart: always\n' > /workspace/dev/shop/compose.dev.yaml")
    return route.continue()
  }, {times:1})
  const [attempt] = await Promise.all([page.waitForRequest('**/saves'),save()])
  await status('Not written. Files or revision changed.')
  expected[1] = expected[1].replace('8083','9090') + '    restart: always\n'
  assert.deepEqual(disk(),expected)
  await conflicts({page, fixture, roots, mark, lastDraft, attempt, disk, expected, replace, save, status, button})
  await page.close()
  console.log('Project save, full target set, safety gates, late edits and disk readback OK')
  await exerciseSyntax({local, fixture, mark})
}

function workbench(page, project, mark, disk, original) {
  const button = name => page.getByRole('button', { name, exact:true })
  const status = text => page.locator('.lease-bar').getByText(text, { exact:true }).waitFor()
  const open = async () => {
    await button('Open read-only · 开发 / ' + project).click()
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
  // Send the very same frozen draft directly only where the UI refuses to POST.
  const blocked = async (code, expectedStatus, fileIds) => {
    mark(project + ': ' + code)
    const put = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/draft'))
    await save()
    const response = await put
    assert.equal(response.status(), 200)
    await status(expectedStatus === 422 ? 'YAML syntax error. No files written.' :
      'Not written. Check errors or unverified items in affected environments.')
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
    if (expectedStatus === 422) {
      const issues = fileIds.map(fileId => ({fileId, line:4, column:9}))
      assert.deepEqual(problem, {code, ...issues[0], issues})
    }
    assert.deepEqual(disk(),original)
  }
  return { button, status, open, source, replace, save, requests, blocked }
}

async function removeQuote(page, port) {
  // Delete an existing closing quote: typing an opening quote may auto-pair it.
  await page.locator('.view-line').filter({hasText:port}).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
}

async function exerciseSyntax({local, fixture, mark}) {
  mark('YAML save: hidden production overlay')
  fixture("mkdir /workspace/dev/syntax && cd /workspace/dev/syntax && " +
    "printf 'services:\n  api:\n    image: nginx:alpine\n' > compose.yaml && " +
    "printf 'services:\n  api:\n    ports:\n      - \"127.0.0.1:8080:80\"\n' > compose.dev.yaml && " +
    "printf 'services:\n  api:\n    ports:\n      - \"127.0.0.1:9090:80\"\n' > compose.prod.yaml")
  const disk = () => [
    fixture('cat /workspace/dev/syntax/compose.yaml'),
    fixture('cat /workspace/dev/syntax/compose.dev.yaml'),
    fixture('cat /workspace/dev/syntax/compose.prod.yaml')
  ]
  const original = disk()
  const page = await local()
  const { button, status, open, source, replace, save, requests, blocked } = workbench(page, 'syntax', mark, disk, original)
  const env = page.getByRole('combobox',{name:'Environment',exact:true})
  const locate = async () => {
    await button('compose.prod.yaml:4:9').click()
    await page.locator('.editor-status [aria-label="Cursor position"]').filter({hasText:'4:9'}).waitFor()
    assert.equal(await env.inputValue(),'prod')
    const line = page.locator('.view-line').filter({hasText:'9090:80'})
    assert.match((await line.innerText()).trimEnd(), /"127\.0\.0\.1:9090:80$/)
  }
  await open()
  await source('compose.yaml')
  await replace('image:', 'image: nginx:stable')
  await source('compose.dev.yaml')
  await replace('8080:80','- "127.0.0.1:8081:80"')
  await source('compose.prod.yaml')
  await removeQuote(page,'9090:80')
  await source('compose.dev.yaml')
  await status('Draft saved, not written to disk')
  assert.equal(await env.inputValue(),'dev')
  await blocked('YAML_SYNTAX_ERROR',422,['f1'])
  await button('compose.prod.yaml:4:9').waitFor()
  assert.equal(await page.locator('.file-list i').count(),3)
  await page.mouse.move(0,0)
  if (process.env.STUDIO_TEST_SCREENSHOTS)
    await page.screenshot({path:join(process.env.STUDIO_TEST_SCREENSHOTS,'5-syntax.png')})
  await locate()

  mark('YAML save: reopen draft, check both overlays')
  await button('Workspace').click()
  await open()
  await status('Draft restored, not written to disk')
  await source('compose.dev.yaml')
  await removeQuote(page,'8081:80')
  await status('Draft saved, not written to disk')
  await blocked('YAML_SYNTAX_ERROR',422,['f0','f1'])
  await button('compose.dev.yaml:4:9').waitFor()
  await locate()

  mark('YAML save: repair and retry all three files')
  await replace('9090:80','- "127.0.0.1:9091:80"')
  await env.selectOption('dev')
  await source('compose.dev.yaml')
  await replace('8081:80','- "127.0.0.1:8081:80"')
  const [response] = await Promise.all([page.waitForResponse('**/saves'),save()])
  const receipt = await response.json()
  assert.equal(receipt.state,'SAVED',receipt.code)
  assert.deepEqual(receipt.results.map(f=>f.path).sort(), ['compose.dev.yaml','compose.prod.yaml','compose.yaml'])
  await status('Disk updated')
  assert.equal(requests.length,1)
  assert.equal(await page.locator('.file-list i').count(),0)
  assert.deepEqual(disk(),[original[0].replace('alpine','stable'),original[1].replace('8080','8081'),original[2].replace('9090','9091')])
  await page.close()
  console.log('YAML save gate, cross-environment navigation, draft restore, 422 and three-file retry OK')
}

async function conflicts({page, fixture, roots, mark, lastDraft, attempt, disk, expected, replace, save, status, button}) {
  const sent = await attempt.allHeaders()
  const headers = {'X-Edit-Lease':sent['x-edit-lease'],'X-CSRF-TOKEN':sent['x-csrf-token']}
  const original = attempt.postDataJSON()
  const { claim, expectedRevision } = original
  const send = async (patch, code, http = 409) => {
    const result = await page.request.post(attempt.url(), {headers,
      data:{...original, requestId:randomUUID(), confirmations:[{}], confirmedRiskIds:[randomUUID()], ...patch}})
    assert.equal(result.status(),http)
    assert.equal((await result.json()).code,code)
  }
  const refuseDraft = async (snapshot, code) => {
    const response = await page.request.put(attempt.url().replace(/saves$/,'draft'), {
      headers, data:{claim, expectedRevision, snapshot}
    })
    assert.equal(response.status(),409)
    assert.equal((await response.json()).code,code)
  }
  mark('conflicts: entry, target and revision fences')
  await send({claim:{...claim,entry:{...claim.entry,rootId:roots[2].id}}},'READ_ONLY',403)
  await send({claim:{...claim,entry:{...claim.entry,relativePath:'unavailable'}}},'ENTRY_UNAVAILABLE')
  await send({claim:{...claim,generation:claim.generation-1}},'LEASE_LOST')
  await send({expectedRevision:expectedRevision-1},'REVISION_CONFLICT')
  await send({baseFiles:[{...original.baseFiles[0],path:'../other.yaml'}]},'OUTSIDE_PROJECT')
  await send({},'DISK_CONFLICT')
  await page.locator('.lease-bar').getByText(/compose.dev.yaml/).waitFor()
  const dialog = page.getByRole('dialog')
  const compare = async () => {
    const [response] = await Promise.all([
      page.waitForResponse('**/draft/comparisons'),button('Compare files').click()
    ])
    assert.equal(response.status(),200)
    await dialog.locator('pre').first().waitFor()
    return response.json()
  }
  const apply = button('Apply choices and save project')
  const cancel = () => button('Cancel').click()
  const first = await compare()
  assert.ok(await apply.isDisabled())
  const texts = await dialog.locator('pre').allTextContents()
  assert.ok(texts[0].includes('8083:80') && texts[1].includes('8084:80') && texts[2].includes('9090:80'))
  const baseFiles = first.files.map(({path,diskRevision}) => ({path,diskRevision}))
  await refuseDraft({...lastDraft.snapshot,baseFiles},'BASE_CHANGED')
  await send({baseFiles:original.baseFiles.map(f => ({...f,...baseFiles.find(b => b.path===f.path)}))},'BASE_CHANGED')
  await button('Keep working copy').click()
  await cancel()
  await page.locator('.view-line').filter({hasText:'8084:80'}).waitFor()
  const [retry] = await Promise.all([page.waitForResponse('**/draft'),save()])
  assert.equal(retry.status(),409)
  assert.deepEqual(disk(),expected)

  mark('conflicts: edited again during comparison')
  await compare()
  await button('Keep working copy').click()
  fixture("printf '    mem_limit: 128m\n' >> /workspace/dev/shop/compose.dev.yaml")
  expected[1] += '    mem_limit: 128m\n'
  const [stale] = await Promise.all([page.waitForResponse('**/draft'),apply.click()])
  assert.equal(stale.status(),409)
  await dialog.getByRole('alert').waitFor()
  await cancel()
  assert.deepEqual(disk(),expected)

  mark('conflicts: explicit merge, fresh batch and readback')
  await compare()
  await button('Merge manually').click()
  const combined = expected[1].replace('9090','8084')
  await dialog.getByLabel('Merged source').fill(combined)
  if (process.env.STUDIO_TEST_SCREENSHOTS)
    await page.screenshot({path:join(process.env.STUDIO_TEST_SCREENSHOTS,'4-compare.png')})
  const [fresh] = await Promise.all([page.waitForResponse('**/saves'),apply.click()])
  assert.equal(fresh.status(),200)
  assert.notEqual((await fresh.json()).requestId,original.requestId)
  await status('Disk updated')
  expected[1] = combined
  assert.deepEqual(disk(),expected)

  mark('conflicts: read-only file and new target collision')
  fixture('cd /workspace/dev/shop && chmod 0444 compose.dev.yaml && cp compose.yaml extra.yaml')
  await replace('8084:80','- "127.0.0.1:8085:80"')
  await page.locator('.file-list i').waitFor()
  const [blocked] = await Promise.all([page.waitForResponse('**/saves'),save()])
  const problem = await blocked.json()
  assert.equal(problem.code,'READ_ONLY')
  assert.equal(problem.path,'compose.dev.yaml')
  await status('Not written. File or entry is read only.')
  assert.deepEqual(disk(),expected)
  fixture('chmod 0644 /workspace/dev/shop/compose.dev.yaml')
  const draft = await page.request.put(attempt.url().replace(/saves$/,'draft'), {
    headers, data:{claim,expectedRevision:blocked.request().postDataJSON().expectedRevision,
      snapshot:{baseFiles:baseFiles.map(f => f.path === problem.path ?
        {path:f.path,diskRevision:blocked.request().postDataJSON().baseFiles[0].diskRevision} : f), files:[{path:'extra.yaml',overlayFor:'dev',lines:['services: {}']}]}}
  })
  assert.equal(draft.status(),409)
  assert.equal((await draft.json()).code,'TARGET_EXISTS')
  assert.equal(fixture('cat /workspace/dev/shop/extra.yaml'),expected[0])

  mark('conflicts: deletion, cancellation and exclusive recreation')
  fixture('cd /workspace/dev/shop && mv compose.dev.yaml .previous')
  await save()
  await status('Not written. File deleted on disk.')
  await compare()
  await dialog.getByText('File deleted',{exact:true}).waitFor()
  await button('Keep deletion').click()
  await cancel()
  fixture('test ! -e /workspace/dev/shop/compose.dev.yaml')
  await compare()
  await button('Recreate file').click()
  const [restored] = await Promise.all([page.waitForResponse('**/saves'),apply.click()])
  assert.equal(restored.status(),200)
  await status('Disk updated')
  expected[1] = expected[1].replace('8084','8085')
  assert.deepEqual(disk(),expected)

  mark('conflicts: omitted source and former holder')
  await replace('8085:80','- "127.0.0.1:8086:80" # session-only')
  await page.locator('.file-list i').waitFor()
  await save()
  await status('Cannot write safely. Review the originals or export your changes.')
  assert.deepEqual(disk(),expected)
  page.once('dialog',d=>d.accept())
  await button('End editing').click()
  await button('Start editing').waitFor()
  page.once('dialog',d=>d.accept())
  await button('Start editing').click()
  await button('End editing').waitFor()
  await send({},'LEASE_LOST')
  fixture('cd /workspace/dev && mv shop .detached-shop')
  try {
    await send({},'ENTRY_UNAVAILABLE')
  } finally {
    fixture('cd /workspace/dev && mv .detached-shop shop')
  }
  assert.deepEqual(disk(),expected)
  console.log('Conflict review, revision fences, exclusive restore and merged disk readback OK')
}
