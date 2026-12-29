# 断连与恢复

用户在刷新目录或保存偏好时遇到故障，应能区分数据库不可用和实例失联，重连后核实最终状态。

## Sub-features

- `recovery-db`：刷新时数据库不可用，恢复后重新连接。
- `recovery-service`：偏好保存时实例失联，提示未确认，重连后复核。
- `recovery-editor`：重连后继续未关闭的临时项目，核对撤销历史。

## How to get to it (user POV)

工作目录右上角点“刷新”，或从顶栏展开偏好面板。错误页点“重新连接”。英文环境对应 Refresh、Expand preferences 和 Reconnect。

## Driving it with Playwright

Preconditions: 运行 `npm run verify`。必须使用实例脚本创建的独立项目，已保存 en、dark、collapsed。故障注入和恢复由脚本自动执行。

- **数据库。** 仅在脚本内部的 `compose('stop','db')` 之后执行 `click(page,'Refresh')`，看到 Database unavailable。脚本等数据库重启，再 `click(page,'Reconnect')`，看到 Workspace。
- **实例。** 脚本停止自己的 studio，`click(page,'Expand preferences')` 后同时看到 Instance unreachable 和 Save unconfirmed. Reconnect to check your preferences.。实例重启且 session 可读后点击 Reconnect。
- **读回。** 工作空间重新出现；再次 GET settings，修订和偏好必须与故障前完全相同。点 Resume Multi-environment example，确认 Service api 显示 nginx:alpine-mobile；确认跨环境撤销后恢复 nginx:alpine。保存 `Service and database recovery OK` 和最终退出码。若本次需要错误画面证据，在两次 Reconnect 前分别截图并保存对应 ARIA 文本。

## Gotchas

- 空数据尚未折叠面板时不会出现 Expand preferences。缺少前置保存时按失败处理，不能改点其他按钮替代。
- 测试保留同一浏览器来源和端口，不能换一个健康实例模拟恢复。只在隔离项目停服务，不要对默认部署执行停机命令。
