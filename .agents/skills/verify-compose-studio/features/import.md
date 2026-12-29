# 打开或继续临时项目

无需挂载目录。用户可以从示例开始，也可以决定哪些 YAML 按什么顺序进入每个环境。

## Sub-features

- `import-start`：空白新建、打开示例、单文件直开。
- `import-compose`：选择多文件或拖入，调整环境、顺序与未分配项。
- `import-guard`：取消替换、继续原项目、拒绝异常输入。

## How to get to it (user POV)

首页点“空白新建”“打开示例”或“导入配置”。在工作台也可以再次导入，或把文件拖到页面。用返回箭头回到工作空间，点“继续打开”恢复当前会话。ZIP 见[交付与重开](exchange.md)。

## Driving it with Playwright

运行 [editor](../SKILL.md#launch)，核对目标工作树的 `apps/web/tests/temporary.mjs → temporary(page)`。

1. 从 `01-workspace` 点“空白新建”，源文为 `services: {}`。回首页点“打开示例”，`02-example` 有 web、api。用名称为“环境”的 combobox 切换生产，“合并顺序”应为基础文件、生产覆盖。
2. `pick(page, yaml('solo.yml', single))` 通过真实文件选择器打开单文件。再次多选，在“开发”组拖动顺序后点“取消”，再点“继续打开 solo.yml”，核对文本未变。
3. 用脚本构造的五份 File 触发页面 drop。查 `03-combinations` 的未分配项和重名、空环境校验。新建“测试”，先加入 custom.yml 再加入 compose.yaml。确认后查 `04-manual`、各环境按钮顺序及未分配项源文。
4. 逐项传入超限文件、同名文件、非法编码、变量文件和多文档。等待 `getByRole('alert')`，原顺序和当前源文均不得改变。普通语法错误则可以进入代码修复。

## Gotchas

- 单文件直开不经过组合确认。目录空状态不是导入失败；工作副本不写回上传来源。
- “继续打开”限本次页面会话。脚本另测整页重新加载后入口消失，不能把它当作磁盘持久化。
- 受控 drop 覆盖页面处理器，不证明操作系统文件管理器的拖放集成。
