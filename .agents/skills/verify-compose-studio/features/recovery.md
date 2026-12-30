# 断连与恢复

用户在刷新目录或保存偏好时遇到故障，应能区分数据库不可用和实例失联，重连后核实最终状态。

## Sub-features

- `recovery-db`：刷新时数据库不可用，恢复后重新连接。
- `recovery-service`：偏好保存时实例失联，提示未确认，重连后复核。
- `recovery-editor`：重连后继续未关闭的临时项目，核对撤销历史。

## How to get to it (user POV)

工作目录右上角点“刷新”，或从顶栏展开偏好面板。错误页点“重新连接”。英文环境对应 Refresh、Expand preferences 和 Reconnect。

## Driving it with Playwright

运行完整回归，沿 [instance.mjs](../../../../apps/web/tests/instance.mjs) 的 `database recovery`、`service recovery` 和 `editor history after reconnect` 定位失败。故障注入只在脚本创建的隔离项目中进行。需要错误画面证据时，在两次 Reconnect 前分别截图并保存脱敏的 ARIA 文本。仅重新出现工作空间不能证明偏好和编辑历史都已恢复。

## Gotchas

- 空数据尚未折叠面板时不会出现 Expand preferences。缺少前置保存时按失败处理，不能改点其他按钮替代。
- 测试保留同一浏览器来源和端口，不能换一个健康实例模拟恢复。只在隔离项目停服务，不要对默认部署执行停机命令。
