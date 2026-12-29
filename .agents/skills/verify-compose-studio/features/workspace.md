# 工作目录

用户打开工作空间，查看如何挂载目录、刷新目录状态，并分辨读写、只读和离线目录。

## Sub-features

- `workspace-empty`：无目录时显示明确的空状态。
- `workspace-guide`：展开部署端添加目录的指南。
- `workspace-refresh`：刷新后显示服务器返回的目录。
- `workspace-mounts`：显示生效权限和不可用目录。

## How to get to it (user POV)

打开工作台首页 → 工作空间 → 工作目录。无目录时点“如何添加目录”；目录区右上角点“刷新”。已配置挂载时，在同一位置看目录表。

## Driving it with Playwright

Preconditions: 取证脚本从空卷无挂载启动；目录表使用实例脚本的四条受控挂载声明。

- **空状态。** 按 [Launch](../SKILL.md#launch) 对目标工作树运行 `run` 或 `editor`。检查 `01-workspace` 中的“工作空间”“尚未授权工作目录”，且 Doctor 确认 roots 为空。
- **指南。** `page.getByText('如何添加目录', {exact:true}).click()` 后，`02-guide` 应显示目录声明、只读挂载示例和重建命令。仅检查文本，不执行命令。
- **刷新。** 点击角色为 button 的“刷新”，查看 `proof.jsonl` 中 `GET /api/v1/roots?cursor=0` 对应的 200 和零条记录；页面仍是空状态。
- **挂载。** 运行 `npm run verify`。新浏览器重开时检查“开发”和 Offline 可见，接口按序为开发 RW 可用、生产 RO 可用、Limited RO 可用、Offline RO 不可用。以 `New browser, persistence and mount permissions OK` 为证。若改动涉及表格文案，还需在关闭该页前按行检查 Limited 显示 Read only，Offline 权限为破折号、状态为 Offline。

## Gotchas

- 空清单不包含四条记录，不能用空状态证明权限降级。Limited 声明可写，实际只读挂载才是本项的前提。
- 目录空状态的命令指向默认部署，不可在用户实例执行。受控挂载由测试脚本创建。
