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

运行 [editor](../SKILL.md#launch)。仅复现连线或布局时分别运行 `npm run proof -- relations` 或 `npm run proof -- layout`。后者不包含 `serviceGroup`。以下函数均在目标工作树 `apps/web/tests/temporary.mjs`，由脚本按顺序提供不同的项目。

- `linkedEditor`：点“服务 api”定位 8:3；切换代码、画布、分屏，缩放和选中项保留。合并结果不可编辑，点来源才能改。查 06–08、10–11；语法错误时旧图明确过期，修好后恢复。
- `propertyEditor`、`serviceEditor`：从属性预览修改，检查开发覆盖与生产原文；首次创建覆盖后一次撤销应移除新增文件及关联。核对 12–20，包括添加、拖放、健康检查和“不安全时仅代码”。
- `relations`：从“添加关系 web”拖到“依赖服务 api”，等待有效连接，再点新连线。“启动条件”初值为 service_started；改为 service_healthy，并核对代码。查 21–24 的依赖、网络、挂载和既有环。
- `layoutAndProfiles`、`serviceGroup`：启用 tools，检查依赖和冲突随范围变化。锁定 web，框选三个节点横向重排，锁定节点和选区外的卷坐标不变。复制 web 与 db，核对新卷建议和端口变化。批量选十项，点“仅选择可应用项 · 7”，对照全文后撤销。查 25–27。
- `narrowExample`：英文深色 390×844 下键盘打开 Service api、修改镜像并返回；从 Problems 定位到 4:9。查 05、09、31，确认没有横向溢出。

## Gotchas

- 示例不包含全部拓扑和批量编辑前提，不能用两节点截图代替四节点坐标或十服务断言。
- 等待节点测量、连接点激活和重新求值。平移缩放后的屏幕坐标不是布局坐标；脚本换算到画布坐标后比较。
