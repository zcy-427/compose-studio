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
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() !== 'GET' || url.origin !== new URL(page.url()).origin ||
        !/^\/(assets\/|api\/v1\/(session|settings|roots)$)/.test(url.pathname)) unexpected.push(request.resourceType())
  })
  const base = 'compose.yaml', dev = 'compose.dev.yaml', prod = 'compose.prod.yaml'
  const paths = [prod, base, dev].map(fixture)
  const originals = paths.map(p => readFileSync(p, 'utf8'))
  const env = page.getByRole('combobox', { name: '环境', exact: true })
  const source = page.locator('pre')
  const layers = group(page, '合并顺序')
  const order = async expected => {
    await layers.waitFor()
    assert.deepEqual(await layers.getByRole('button').allTextContents(), expected.map((name, i) => (i + 1) + name))
  }
  await capture(page, '01-workspace')
  await click(page, '空白新建')
  await show(page, '合并后的服务 · 暂无服务')
  assert.equal(await source.textContent(), 'services: {}\n')
  await click(page, '工作空间')
  await click(page, '打开示例')
  await show(page, '合并后的服务 · web, api')
  await order([base, dev])
  await capture(page, '02-example')
  await env.selectOption({ label: '生产' })
  await order([base, prod])
  await click(layers, prod)
  assert.equal(await source.textContent(), originals[0])
  await click(page, '工作空间')

  const single = '# 示例\r\nservices:\r\n  solo: {image: demo, command: "echo test-only"}'
  await pick(page, yaml('solo.yml', single))
  await show(page, '合并后的服务 · solo')
  assert.equal(await source.textContent(), single)
  await click(page, '工作空间')
  await pick(page, paths)
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  const development = group(dialog, '开发')
  await development.getByText(dev, {exact:true}).dragTo(development.getByText(base, {exact:true}))
  assert.ok(await button(development, '上移 ' + dev).isDisabled())
  await click(dialog, '取消')
  await click(page, '继续打开 solo.yml')
  assert.equal(await source.textContent(), single)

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
  assert.equal(await source.textContent(), inputs[4].text)
  await env.selectOption({ label: '生产' })
  await order([base, prod])
  await env.selectOption({ label: '测试' })
  await order([extra, base])
  await show(page, '合并后的服务 · manual, web, api')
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
    assert.equal(await source.textContent(), inputs[3].text)
  }
  const broken = 'services:\n  api: {image: "broken}'
  await pick(page, yaml('broken.yaml', broken))
  await page.getByText(/YAML 语法错误/).waitFor()
  assert.equal(await source.textContent(), broken)
  assert.deepEqual(paths.map(p => readFileSync(p, 'utf8')), originals)
  assert.deepEqual(unexpected, [])
  await page.reload()
  await show(page, '尚未授权工作目录')
  assert.equal(await page.locator('pre').count(), 0)
}

export async function narrowExample(page) {
  await page.setViewportSize({width:390,height:844})
  await click(page, 'Open example')
  await show(page, 'Merged services · web, api')
  await capture(page, '05-narrow-dark')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await click(page, 'Workspace')
  await page.setViewportSize({width:1366,height:768})
}
