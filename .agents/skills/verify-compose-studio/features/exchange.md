# 安全下载与重新打开

用户可带走独立源文件、某一环境的生效配置，或能恢复环境和布局的项目包。

## Sub-features

- `exchange-sources`：保留文件边界、比较字节、重新导入。
- `exchange-effective`：切换环境、警告与阻止、脱敏预览和取消。
- `exchange-package`：重开 ZIP、还原设置、拒绝异常包。

## How to get to it (user POV)

右上角“导出”选择“源文件”“生效配置”或“项目包”。未确认保护差异时先回“环境与保护”。源文件 ZIP 解压后选中各 YAML 导入；项目包直接通过“导入配置”打开。

## Driving it with Playwright

在 [temporary.mjs](../../../../apps/web/tests/temporary.mjs) 查 safeDownloads（32）和 projectBundle（33）。要核对生产环境重开结果（34）选 bundle 或 editor；要比对 changed 和 fixedSourceMatches 摘要选 editor。检查脱敏预览和解压后的真实内容，尤其是变量关联与实际值的区别。

## Gotchas

- 不把出现下载按钮当作已下载。浏览器关闭前读取字节并验证，关闭后只保留受控截图和摘要，不能据此恢复原始下载。
- 节点锁定是布局属性，不能证明存在实例编辑锁。只验证临时项目，不声称已写回真实目录。
