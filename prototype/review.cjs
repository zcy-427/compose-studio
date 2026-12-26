const { chromium } = require("playwright"),
  { pathToFileURL } = require("url"),
  assert = require("node:assert/strict");
(async () => {
  const b = await chromium.launch();
  try {
    let p = await b.newPage({ viewport: { width: 1366, height: 768 } });
    p.setDefaultTimeout(3000);
    p.on("pageerror", (error) => { throw error; });
    await p.goto(pathToFileURL(__dirname + "/index.html").href);
    let click = (t) =>
      p.getByRole("button", { name: t, exact: true }).first().click();
    await p.waitForTimeout(350);
    await p.screenshot({ path: process.env.TEMP + "/studio-ux.png" });
    const editor = p.locator("textarea");
    async function source(name) {
      await click(name);
      return editor.inputValue();
    }
    const base = await source("compose.yaml");
    const prod = await source("compose.prod.yaml");
    const dev = await source("compose.dev.yaml");
    const fixed = dev.replace("127.0.0.1:8080:80", "127.0.0.1:8081:80");
    assert.notEqual(fixed, dev, "开发示例必须包含可编辑的 8080 映射");
    const problems = p.locator(".detail");
    assert.match(await problems.innerText(), /端口冲突：127\.0\.0\.1:8080/);
    await click("修改端口");
    await p.locator('input[name="port"]').fill("8081");
    await click("应用修改");
    await click("YAML");
    assert.equal(await editor.inputValue(), fixed, "只允许修改开发覆盖文件的目标端口");
    assert.equal(await problems.locator(".red").count(), 0, "改为 8081 后冲突应消失");
    assert.equal(await source("compose.yaml"), base, "基础文件不能被覆盖");
    assert.equal(await source("compose.prod.yaml"), prod, "生产覆盖文件不能被改写");
    await click("compose.dev.yaml");
    await click("撤销");
    assert.match(await problems.innerText(), /端口冲突：127\.0\.0\.1:8080/);
    assert.equal(await editor.inputValue(), dev, "撤销应精确恢复原文");
    await click("重做");
    assert.equal(await editor.inputValue(), fixed, "重做应精确恢复补丁");
    await click("比较环境");
    assert.match(await p.locator("table").innerText(), /8081/);
    await click("关闭");
    await click("切换环境");
    await click("生产环境 · compose.prod.yaml");
    assert.equal(await editor.inputValue(), prod, "环境切换不能改写生产配置");
    await click("切换主题");
    await p.setViewportSize({ width: 1920, height: 1080 });
    await p.waitForTimeout(250);
    await p.screenshot({ path: process.env.TEMP + "/studio-dark.png" });
    const nodes = p.locator("article");
    const topology = await nodes.allTextContents();
    assert.ok(topology.length > 0, "生产示例应有可见节点");
    await editor.fill("services: [");
    assert.equal(await editor.inputValue(), "services: [", "保留错误原文供修复");
    assert.deepEqual(await nodes.allTextContents(), topology, "无效 YAML 不得清空最近的有效图");
    await p.locator(".warn").waitFor();
    await click("撤销");
    await p.locator(".warn").waitFor({ state: "hidden" });
    assert.equal(await editor.inputValue(), prod, "修复后应恢复生产配置");
    await click("组件库");
    await click("mysql");
    await p.locator("article").filter({ hasText: "mysql" }).waitFor();
    await click("画布");
    await click("代码");
    await click("分屏");
    console.log("ok");
  } finally {
    await b.close();
  }
})();
