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

空卷用 [run 或 editor](../SKILL.md#launch)，看 `01-workspace`、`02-guide` 与刷新请求记录。指南仅检查文本，不执行其中命令。

挂载需要完整回归。按问题选择证据：

- 目录表与权限：[instance.mjs](../../../../apps/web/tests/instance.mjs) 的 `mount fixtures`。
- 搜索、组合、只读别名与路径边界：[mounted.mjs](../../../../apps/web/tests/mounted.mjs) 的 `40-discovery`、`40-combination`、`40-inspect`。撤下挂载后的入口另看密码阶段。

- **编辑权。** [leases.mjs](../../../../apps/web/tests/leases.mjs) 在开发和 Mirror 打开同一 worker。核对并发竞争、只读拒绝、持有者收到提示、取消后仍可编辑、交接重读外部改动和失锁保护。查看 `41-handoff`、`41-waiting`、`41-disconnected`。写入互斥用隔离数据库的临时事务模拟；不代替项目保存验收。

- **安全草稿。** [drafts.mjs](../../../../apps/web/tests/drafts.mjs) 在开发与 Mirror 打开 drafts。核对 8081 已存而原件仍为 8080，重开未闭合引号时旧图禁用，接管不带回虚构值。查看 `2-saved`、`2-reopened`、`2-stale`、`2-handoff`、`2-failed`、`2-external`，对照断连、旧修订及外部修改后的输入与挂载原文。

- **项目保存。** [saves.mjs](../../../../apps/web/tests/saves.mjs) 在隔离卷的 shop 项目从开发页按 Ctrl + S，检查 `3-saved` 和三份文件原文。核对部分请求、错误、外部修改和提交后的新输入。

- **磁盘冲突。** 完整回归中的 `saves.mjs` 在提交前改写开发端口，取消比较、伪造版本、再次外改都不得覆盖原稿。核对 `4-compare`、手动合并后的端口和外部设置，再检查删除恢复与权限拒绝。

- **YAML 语法拦截。** `saves.mjs` 从开发页保存三份修改，核对 `5-syntax`、生产原文第 4 行第 9 列和直接提交的 422。恢复草稿后检查两份错误，修复后一次写入并逐份回读。

## Gotchas

- 空清单不包含五条记录，不能用空状态证明权限降级。Limited 声明可写，实际只读挂载才是本项的前提。
- 目录空状态的命令指向默认部署，不可在用户实例执行。受控挂载由测试脚本创建。
