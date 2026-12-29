# 安全下载与重新打开

用户可带走独立源文件、某一环境的生效配置，或能恢复环境和布局的项目包。

## Sub-features

- `exchange-sources`：保留文件边界、比较字节、重新导入。
- `exchange-effective`：切换环境、警告与阻止、脱敏预览和取消。
- `exchange-package`：重开 ZIP、还原设置、拒绝异常包。

## How to get to it (user POV)

右上角“导出”选择“源文件”“生效配置”或“项目包”。未确认保护差异时先回“环境与保护”。源文件 ZIP 解压后选中各 YAML 导入；项目包直接通过“导入配置”打开。

## Driving it with Playwright

运行 [editor](../SKILL.md#launch)。目标源码 `apps/web/tests/temporary.mjs` 先执行 `safeDownloads`，再执行 `projectBundle`。可分别用 `npm run proof -- export`、`npm run proof -- bundle` 单独复现。单场景记录下载次数，文件内容在旅程内断言；下述 `changed` 和 `fixedSourceMatches` 摘要仅见于 `editor`。

- 真实监听 `page.waitForEvent('download')` 后点下载。用 `32-sources` 对照文件边界。检查 `proof.jsonl` 的 changed 只有 compose.dev.yaml，fixedSourceMatches 为 true。核对解压后的三份原文；重导入显示 8081:80，生产生效稿在修复前后相同。
- 冲突允许“仍然下载”。语法错误或缺必需变量时不能生成生效稿；安全源文仍可导出。取消预览后原文不变。完成保护审阅后，两个下载均不得含测试凭据或会话标记。
- `33-bundle` 预览脱敏稿；解包核对四份 YAML 和版本 1 的清单。脚本分别传入越界路径、重名、无效文件引用、无效节点引用和新版清单，每次保留原稿及会话。再打开原包，核对联调范围、移动后坐标和锁定、检查预设、优化规则、生产保护、未分配项及变量文件关联。值必须为空。切到生产，`34-reopened` 应显示锁定的 api、app:demo 和生产叠加顺序。

## Gotchas

- 不把出现下载按钮当作已下载。浏览器关闭前读取字节并验证，关闭后只保留受控截图和摘要，不能据此恢复原始下载。
- 节点锁定是布局属性，不能证明存在实例编辑锁。只验证临时项目，不声称已写回真实目录。
