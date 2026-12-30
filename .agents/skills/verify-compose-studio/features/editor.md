# 在画布和源文中编排服务

用户可从图形或代码编辑同一个项目，切换环境、定位配置并撤销。

## Sub-features

- `editor-link`：画布、代码、分屏、合并结果、过期图与键盘定位。
- `editor-history`：属性、首次覆盖、服务创建和统一撤销。
- `editor-graph`：依赖、网络、挂载、环路、profiles、节点锁定与布局。
- `editor-group`：复制子图、批量编辑安全子集。

## How to get to it (user POV)

从“打开示例”进入分屏。选“服务 api”后切换“属性”“关系”或“合并结果”。侧栏添加或拖入服务；画布工具可搜索、框选、重排和重构。窄屏用 Enter 进入代码、Esc 回到画布。

## Driving it with Playwright

按 [Launch](../SKILL.md#launch) 选场景。查 [temporary.mjs](../../../../apps/web/tests/temporary.mjs)：图文定位 linkedEditor（06–11）、属性与服务 propertyEditor / serviceEditor（12–20）、关系 relations（21–24）、范围和布局 layoutAndProfiles（25–26）。复制和批量编辑 serviceGroup（27）不在 layout 内。窄屏核对 05、09、31 和横向溢出。

## Gotchas

- 示例不包含全部拓扑和批量编辑前提，不能用两节点截图代替四节点坐标或十服务断言。
- 等待节点测量、连接点激活和重新求值。平移缩放后的屏幕坐标不是布局坐标；脚本换算到画布坐标后比较。
