# 工作目录

用户打开工作空间，查看如何挂载目录、刷新目录状态，并分辨读写、只读和离线目录。

## Sub-features

- `workspace-empty`：无目录时显示明确的空状态。
- `workspace-guide`：展开部署端添加目录的指南。
- `workspace-refresh`：刷新后显示服务器返回的目录。
- `workspace-mounts`：显示生效权限和不可用目录。
- `workspace-draft`：改动端口、恢复未完成原文、核对仅限会话与保存失败。
- `workspace-lease`：两个会话竞争编辑权，处理交接、断连及到期。
- `workspace-projects`：搜索嵌套项目，确认非标准文件后按当前入口只读打开。

## How to get to it (user POV)

打开工作台首页 → 工作空间 → 工作目录。无目录时点“如何添加目录”；目录区右上角点“刷新”。已配置挂载时，在同一位置看目录表。挂载项目区搜索名称或相对路径 → 只读打开或分配文件 → 确认组合 → 查看原文和合并结果。读写入口点“开始编辑”，另一设备点“请求接管”，原会话处理修改后结束编辑，新会话接管并重新加载。

## Driving it with Playwright

Preconditions: 取证脚本从空卷无挂载启动；目录表使用实例脚本的五条受控挂载声明。

- **空状态。** 按 [Launch](../SKILL.md#launch) 对目标工作树运行 `run` 或 `editor`。检查 `01-workspace` 中的“工作空间”“尚未授权工作目录”，且 Doctor 确认 roots 为空。
- **指南。** `page.getByText('如何添加目录', {exact:true}).click()` 后，`02-guide` 应显示目录声明、只读挂载示例和重建命令。仅检查文本，不执行命令。
- **刷新。** 点击角色为 button 的“刷新”，查看 `proof.jsonl` 中 `GET /api/v1/roots?cursor=0` 对应的 200 和零条记录；页面仍是空状态。
- **挂载。** 运行 `npm run verify`。新浏览器重开时检查“开发”和 Offline 可见，接口按序为开发 RW 可用、生产 RO 可用、Limited RO 可用、Offline RO 不可用、Mirror RW 可用。以 `New browser, persistence and mount permissions OK` 为证。若改动涉及表格文案，还需在关闭该页前按行检查 Limited 显示 Read only，Offline 权限为破折号、状态为 Offline。
- **挂载项目。** 完整回归中的 [mounted.mjs](../../../../apps/web/tests/mounted.mjs) 在隔离卷核对搜索、取消、显式选择、只读别名、越界和扫描后替换链接。查看 `40-discovery`、`40-combination`、`40-inspect`。切换密码模式时撤下生产挂载，确认原入口仍可见但不能打开。

- **编辑权。** [leases.mjs](../../../../apps/web/tests/leases.mjs) 在开发和 Mirror 打开同一 worker。核对并发竞争、只读拒绝、持有者收到提示、取消后仍可编辑、交接重读外部改动和失锁保护。查看 `41-handoff`、`41-waiting`、`41-disconnected`。写入互斥用隔离数据库的临时事务模拟；不代替项目保存验收。

- **安全草稿。** [drafts.mjs](../../../../apps/web/tests/drafts.mjs) 在开发与 Mirror 打开 drafts。核对 8081 已存而原件仍为 8080，重开未闭合引号时旧图禁用，接管不带回虚构值。查看 `2-saved`、`2-reopened`、`2-stale`、`2-handoff`、`2-failed`、`2-external`，对照断连、旧修订及外部修改后的输入与挂载原文。

- **项目保存。** [saves.mjs](../../../../apps/web/tests/saves.mjs) 在隔离卷的 shop 项目从开发页按 Ctrl + S，检查 `3-saved` 和三份文件原文。核对部分请求、错误、外部修改和提交后的新输入。

## Gotchas

- 空清单不包含五条记录，不能用空状态证明权限降级。Limited 声明可写，实际只读挂载才是本项的前提。
- 目录空状态的命令指向默认部署，不可在用户实例执行。受控挂载由测试脚本创建。
