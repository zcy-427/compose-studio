# 核对影响与修复冲突

用户在交付前审阅生产差异、补充会话变量，并从诊断跳回具体文件。

## Sub-features

- `review-protection`：确认或放弃受保护环境的差异。
- `review-variables`：导入、覆盖、重导入、凭据转换和示例变量文件。
- `review-fix`：按环境筛选、全检、定位、预览、复检和撤销。

## How to get to it (user POV)

工作台上方点“环境与保护”。下方点“会话变量”或“问题”。从问题列表点文件位置回到源文；只有可安全修复的问题才提供“预览修复”。

## Driving it with Playwright

运行 [editor](../SKILL.md#launch)，沿目标源码 `apps/web/tests/temporary.mjs` 的同名场景检查。

1. `protectedChanges`：用环境分组里的 checkbox 开启保护。查 `28-protected`，点“放弃待应用变更”后，独立开发修改仍在。有依赖时按钮禁用；“应用变更”后无待确认差异。
2. `sessionVariables`：从“选择变量文件”显式选择测试文件。导入 8080，手改 8081，重导入 8082；`29-variable-conflict` 须同时显示三值。未决时不能确认。检查转换预览；下载 .env.example 后只应有 DB_PASSWORD 和 PORT 两行空赋值。
3. `problemFix`：导入基础、开发和生产三文件，点“问题 → 全量检查”，按级别筛错误。查 `30-port-preview` 的两处引用和 8080 → 8081 差异。确认后核对开发原文与修复样例，冲突消失；撤销后复现，生产覆盖未改变。跨环境点 api 的文件位置，检查 4:9。英文键盘路径另见 `31-narrow-location`。

## Gotchas

- 生产名称本身不等于已开启保护。公共变量若被环境值覆盖，不能把该环境计入实际影响。
- 只用脚本内虚构值；不读取宿主 .env，不保存会话值或导入的变量文件。诊断筛选、忽略建议不应关闭核心错误检查。
