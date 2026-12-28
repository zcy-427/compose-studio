import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const show = (page, text) => page.getByText(text, { exact: true }).waitFor()
const group = (root, name) => root.getByRole('group', { name, exact: true })
const fixture = name => fileURLToPath(new URL('../../../docs/examples/' + name, import.meta.url))
const yaml = (name, text) => ({ name, mimeType: 'application/yaml', buffer: Buffer.from(text) })

async function pick(page, files) {
  const chooser = page.waitForEvent('filechooser')
  await click(page, '导入配置')
  await (await chooser).setFiles(files)
}

// Only capture these controlled fixtures on an isolated deployment.
async function capture(page, name) {
  const folder = process.env.STUDIO_TEST_SCREENSHOTS
  if (folder) await page.screenshot({ path: join(folder, name + '.png'), fullPage: true })
}

export async function temporary(page) {
  page.setDefaultTimeout(8000)
  const unexpected = []
  const exceptions = []
  page.on('pageerror', error => exceptions.push(error.name))
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() !== 'GET' || url.origin !== new URL(page.url()).origin ||
        !/^\/(assets\/|api\/v1\/(session|settings|roots)$)/.test(url.pathname)) unexpected.push(request.resourceType())
  })
  const base = 'compose.yaml', dev = 'compose.dev.yaml', prod = 'compose.prod.yaml'
  const paths = [prod, base, dev].map(fixture)
  const originals = paths.map(p => readFileSync(p, 'utf8'))
  const env = page.getByRole('combobox', { name: '环境', exact: true })
  // Monaco renders only the visible lines and normalizes newlines for display.
  const checkSource = async expected => {
    await page.waitForFunction(text => {
      const lines = Array.from(document.querySelectorAll('.view-line'), line => line.textContent.replaceAll('\u00a0', ' '))
      return lines.join('\n').trimEnd() === text
    }, expected.replaceAll('\r\n', '\n').trimEnd(), { timeout: 5000 })
  }
  const layers = group(page, '合并顺序')
  const order = async expected => {
    await layers.waitFor()
    assert.deepEqual(await layers.getByRole('button').allTextContents(), expected.map((name, i) => (i + 1) + name))
  }
  await capture(page, '01-workspace')
  await click(page, '空白新建')
  await show(page, '合并后的服务 · 暂无服务')
  await checkSource('services: {}\n')
  await click(page, '工作空间')
  await click(page, '打开示例')
  await show(page, '合并后的服务 · web, api')
  await order([base, dev])
  await button(page, '服务 api').waitFor()
  await capture(page, '02-example')
  await env.selectOption({ label: '生产' })
  await order([base, prod])
  await click(layers, prod)
  await checkSource(originals[0])
  await click(page, '工作空间')

  const single = '# 示例\r\nservices:\r\n  solo: {image: demo, command: "echo test-only"}'
  await pick(page, yaml('solo.yml', single))
  await show(page, '合并后的服务 · solo')
  await checkSource(single)
  await click(page, '工作空间')
  await pick(page, paths)
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  const development = group(dialog, '开发')
  await development.getByText(dev, {exact:true}).dragTo(development.getByText(base, {exact:true}))
  assert.ok(await button(development, '上移 ' + dev).isDisabled())
  await click(dialog, '取消')
  await click(page, '继续打开 solo.yml')
  await checkSource(single)

  const extra = 'custom.yml'
  const inputs = [prod, base, dev].map((name, i) => ({ name, text: originals[i] }))
  inputs.push({ name: extra, text: 'services: {manual: {image: demo}}' })
  inputs.push({ name: 'unused.yaml', text: 'services: {unassigned: {image: demo}}' })
  await page.evaluate(files => {
    const dataTransfer = new DataTransfer()
    for (const { name, text } of files) dataTransfer.items.add(new File([text], name))
    window.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }))
  }, inputs)
  await show(dialog, '未分配 · custom.yml, unused.yaml')
  await capture(page, '03-combinations')
  await click(development, '上移 ' + dev)
  assert.equal(await button(development, '上移 ' + dev).isDisabled(), true)
  await click(development, '下移 ' + dev)
  await click(development, '移出 ' + dev)
  await development.getByRole('combobox').selectOption({ label: dev })
  await click(dialog, '新建环境')
  const name = dialog.getByRole('textbox').last()
  await name.fill('开发')
  await show(dialog, '环境名称不能重复。')
  assert.ok(await button(dialog, '确认导入').isDisabled())
  await name.fill('测试')
  await show(dialog, '每个环境至少需要一份文件。')
  const add = group(dialog, '测试').getByRole('combobox')
  await add.selectOption({ label: extra })
  await add.selectOption({ label: base })
  await click(dialog, '确认导入')
  await show(page, '合并后的服务 · web, api')
  await order([base, dev])
  await click(group(page, '未分配'), 'unused.yaml')
  await checkSource(inputs[4].text)
  await env.selectOption({ label: '生产' })
  await order([base, prod])
  await env.selectOption({ label: '测试' })
  await order([extra, base])
  await show(page, '合并后的服务 · manual, web, api')
  await button(page, '服务 manual').waitFor()
  await capture(page, '04-manual')

  await pick(page, paths)
  await click(group(dialog, '开发'), '移出 ' + dev)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await order([extra, base])
  const mib = 1024 * 1024
  for (const [files, message] of [
    [yaml('x.yaml', Buffer.alloc(mib + 1)), '单份文件不能超过 1 MiB'],
    [Array.from({ length: 6 }, (_, i) => yaml(i + '.yml', Buffer.alloc(mib))), '文件总大小不能超过 5 MiB'],
    [Array.from({ length: 51 }, (_, i) => yaml(i + '.yml', '')), '1 至 50'],
    [[yaml(base, single), yaml('Compose.yaml', single)], '文件名重复'],
    [yaml('not-utf8.yml', [255, 0]), 'UTF-8'],
    [yaml('.env', 'FAKE=placeholder'), '不支持变量文件'],
    [yaml('multi.yml', 'services: {}\n---\nservices: {}'), '只能包含一个 YAML 文档']
  ]) {
    await pick(page, files)
    await page.getByRole('alert').filter({ hasText: message }).waitFor()
    await order([extra, base])
    await checkSource(inputs[3].text)
  }
  const broken = 'services:\n  api: {image: "broken}'
  await pick(page, yaml('broken.yaml', broken))
  await page.getByText(/YAML 语法错误/).waitFor()
  await checkSource(broken)
  await show(page, '2:16')
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('services: {repaired: {image: demo}}')
  await click(page, '画布')
  await button(page, '服务 repaired').waitFor()
  assert.deepEqual(paths.map(p => readFileSync(p, 'utf8')), originals)
  assert.deepEqual(unexpected, [])
  await page.reload()
  await show(page, '尚未授权工作目录')
  assert.equal(await page.getByRole('button', {name: /继续打开/}).count(), 0)
  try {
    await linkedEditor(page)
    assert.deepEqual(exceptions, [], 'uncaught exceptions in the workbench')
  } catch (error) {
    await capture(page, 'editor-failure')
    throw error
  }
}

export async function narrowExample(page) {
  await page.setViewportSize({width:390,height:844})
  await click(page, 'Open example')
  await show(page, 'Merged services · web, api')
  await button(page, 'Service api').waitFor()
  const env = page.getByRole('combobox', { name: 'Environment' })
  assert.ok((await env.boundingBox()).width >= 125)
  await capture(page, '05-narrow-dark')
  await button(page, 'Show files').focus()
  await page.keyboard.press('Enter')
  await group(page, 'Merge order').waitFor()
  await page.keyboard.press('Enter')
  await group(page, 'Merge order').waitFor({ state: 'hidden' })
  const target = button(page, 'Service api')
  for (let i = 0; i < 12 && !await target.evaluate(el => el === document.activeElement); i++) {
    await page.keyboard.press('Tab')
  }
  assert.ok(await target.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  await show(page, '8:3')
  await capture(page, '09-narrow-code')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.insertText('-mobile')
  await page.keyboard.press('Escape')
  await button(page, 'Service api').getByText('nginx:alpine-mobile').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await click(page, 'Workspace')
  await page.setViewportSize({width:1366,height:768})
}

async function linkedEditor(page) {
  const web = button(page, '服务 web')
  const api = button(page, '服务 api')
  await click(page, '打开示例')
  await web.waitFor()
  await button(page, '命名卷 data').waitFor()
  const [first, second] = await page.locator('.view-line').evaluateAll(lines =>
    lines.slice(0, 2).map(line => line.getBoundingClientRect().top))
  assert.ok(second > first, 'Monaco source lines must not overlap')
  await click(page, '放大')
  const zoom = await page.getByText(/^\d+%$/).textContent()
  await api.click()
  await show(page, '8:3')
  await click(page, '代码')
  assert.equal(await api.isVisible(), false)
  await capture(page, '10-code')
  await click(page, '画布')
  await capture(page, '11-canvas')
  await click(page, '分屏')
  await show(page, '8:3')
  assert.equal(await api.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByText(/^\d+%$/).textContent(), zoom)
  await click(page, '合并结果')
  const merged = page.getByRole('region', { name: '只读', exact: true })
  await merged.waitFor()
  assert.equal(await merged.getByRole('textbox').count(), 0)
  await merged.getByRole('button', { name: /image:.*nginx:alpine/ }).first().click()
  await show(page, '3:12')
  await page.keyboard.insertText('nginx:stable')
  await web.getByText('nginx:stable').waitFor()
  await page.keyboard.press('Control+Home')
  for (let n = 0; n < 8; n++) await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.press('Shift+Home')
  assert.equal(await api.getAttribute('aria-pressed'), 'true')
  await capture(page, '06-linked')
  await page.keyboard.press('Control+Home')
  for (let n = 0; n < 4; n++) await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await page.getByText(/YAML 语法错误/).waitFor()
  await page.getByText('画布已过期，修复后更新', {exact:true}).waitFor()
  assert.ok(await api.isDisabled())
  assert.ok(await button(page, '合并结果').isDisabled())
  await capture(page, '07-stale')
  await page.keyboard.insertText('"')
  await show(page, '合并后的服务 · web, api')
  assert.ok(await api.isEnabled())
  await page.getByRole('combobox', { name: '环境', exact: true }).selectOption({ label: '生产' })
  await web.getByText('nginx:stable').waitFor()
  await api.getByText('nginx:alpine').waitFor()
  await click(page, '合并结果')
  await merged.getByRole('button', { name: /restart:.*unless-stopped/ }).click()
  await show(page, '3:14')
  await page.keyboard.insertText('always')
  await show(page, '合并后的服务 · web, api')
  await click(page, '合并结果')
  await merged.getByRole('button', { name: /restart:.*always/ }).waitFor()
  await capture(page, '08-merged')
}
