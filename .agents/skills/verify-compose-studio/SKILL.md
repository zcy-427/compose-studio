---
name: verify-compose-studio
description: "验收 Compose Studio 正式 Web 工作台与同源 API。编辑器、诊断、脱敏下载、项目包重开、工作目录、共享偏好、访问控制或断连恢复变化时，用隔离 Docker Compose 与 Playwright 验证实际操作、截图和副作用。"
---

# Compose Studio 验收

先读[功能地图](features/README.md)，按入口选择取证或完整回归。正式界面是 `apps/web`，API 为 `/api/v1`。不要运行导入的配置，不访问用户实例、项目目录、宿主变量或 Docker Socket。原型不代替正式工作台。

## Launch

需要 Node.js 24、npm、Linux Docker 引擎和支持 `!override` 的 Compose。先确认目标工作树和待验收版本。首次或锁文件变化时，在**目标源码根**运行 `npm run setup`。构建可下载依赖，启动阶段禁止拉取镜像。

在目标工作树根按目的选一条，不要依次运行：

```powershell
npm run proof -- relations  # 依赖、网络、挂载与既有环
npm run proof -- layout     # 启用范围、锁定和局部重排
npm run proof -- export     # 下载字节、脱敏与源文件再导入
npm run proof -- bundle     # 项目包、拒绝异常包与重开
npm run proof -- editor     # 完整编辑旅程、窄屏和偏好
npm run proof -- run        # 空工作空间和偏好
```

只用受信任的本仓库源码和测试脚本。跨树时可在末尾加目标源码根；编辑场景要求目标的 `apps/web/tests/temporary.mjs` 提供对应入口。不要为了通过检查而换版本。

记录 Evidence、Project 和 Scratch。确认 `Doctor OK` 后再看 `01-workspace`；数据库 healthy 不等于工作台就绪。

## Doctor

各取证命令均在点击前自动执行只读检查。异常时，在另一终端对**本次仍运行**的项目复查。把本次 Evidence 路径赋给 `$out`：

```powershell
$project = (Get-Content -LiteralPath "$out/proof.jsonl" -First 1 | ConvertFrom-Json).project
npm run proof -- doctor $project
```

跨树时追加目标路径。项目、镜像或授权不符就停止。已下线的实例不能复查；完整回归的 `studio-test-*` 项目用自身检查。

## Evidence

独立取证看 `proof.jsonl` 和[地图](features/README.md)所列截图。单场景失败先看 `failure/summary.txt`。`editor` 的工作台截图在 `editor/`；下载原件仅在浏览器会话中读取。

完整回归按[验收入口](../../../deploy/README.md#verification)执行。需要截图时可在目标根用下面一条命令代替手动设置 `STUDIO_TEST_SCREENSHOTS` 并运行完整验收。交付时保留 `-Delivery` 关联候选树，普通回归去掉该参数。不拆跑、不重复构建，单场景不替代完整验收。

```powershell
pwsh -NoProfile -File .agents/skills/verify-compose-studio/evidence.ps1 -Delivery
```

查看输出目录中的 `verify.txt` 和截图。完整回归没有独立取证的 JSONL、ARIA 或 34。密码过期场景需等待约一分钟。报告功能 ID、实际入口、动作、界面与副作用、证据路径及缺口。不能用最终截图或单个退出码替代过程。

只用受控虚构数据。检查文件差异与实际请求，分享前核实脱敏。不得记录原始日志、请求头、Cookie、令牌或真实变量值。只在现有测试网关模拟上游身份，不用内部 setter 或测试后门。

## Cleanup

失败也要确认清理。独立取证完成后检查：

```powershell
Get-Content -LiteralPath "$out/proof.jsonl" -Tail 2
Get-ChildItem -LiteralPath $out -Recurse -Filter '*.png'
```

要求 scratchRemoved 为 true、exitCode 为 0、对应证据仍可读。若被强制中断，先用本次输出和 Compose 标签确认项目、覆盖文件、镜像归属。只在目标源码根对仍存在且确属本次的资源执行以下命令，`$work` 为本次 Scratch：

```powershell
docker compose --env-file "$work/empty.env" -p $project -f deploy/compose.yaml -f "$work/proof.yaml" down --volumes
docker image rm "compose-studio-verify:$project"
```

再逐个移除本次生成的 empty.env、roots.json、proof.yaml 和空的 Scratch。保留 Evidence。实例回归使用 check.yaml，不可混用。无法确认归属就停止，不按进程名终止，不清理默认项目或递归删除项目目录。
