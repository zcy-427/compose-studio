# 核对影响与修复冲突

用户在交付前审阅生产差异、补充会话变量，并从诊断跳回具体文件。

## Sub-features

- `review-protection`：确认或放弃受保护环境的差异。
- `review-variables`：导入、覆盖、重导入、凭据转换和示例变量文件。
- `review-fix`：按环境筛选、全检、定位、预览、复检和撤销。

## How to get to it (user POV)

工作台上方点“环境与保护”。下方点“会话变量”或“问题”。从问题列表点文件位置回到源文；只有可安全修复的问题才提供“预览修复”。

## Driving it with Playwright

运行 [editor](../SKILL.md#launch)，在 [temporary.mjs](../../../../apps/web/tests/temporary.mjs) 查 protectedChanges（28）、sessionVariables（29）、problemFix（30）。对照独立修改是否保留、三方变量值是否可分辨、修复预览的两个来源及生产覆盖原文。英文键盘定位另见 31。

## Gotchas

- 生产名称本身不等于已开启保护。公共变量若被环境值覆盖，不能把该环境计入实际影响。
- 只用脚本内虚构值；不读取宿主 .env，不保存会话值或导入的变量文件。诊断筛选、忽略建议不应关闭核心错误检查。
