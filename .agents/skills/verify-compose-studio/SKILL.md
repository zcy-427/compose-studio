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

命令自动构建临时镜像、启动、检查、驱动并清理。使用空环境文件、独立数据库与凭据卷、空目录清单、随机项目名和回环端口，可与其他实例并行。PostgreSQL 初始化及应用迁移走正式启动流程，无需填入密码或导入种子。记录输出的 Evidence、Project 和 Scratch。等到 `Doctor OK`，再确认 `01-workspace` 出现“尚未授权工作目录”。数据库 healthy 不能代替页面就绪。

## Doctor

各取证命令均在点击前自动执行只读检查。异常时，在另一终端对**本次仍运行**的项目复查。把本次 Evidence 路径赋给 `$out`：

```powershell
$project = (Get-Content -LiteralPath "$out/proof.jsonl" -First 1 | ConvertFrom-Json).project
npm run proof -- doctor $project
```

跨树时追加目标路径。检查项目标签下唯一的 studio 容器、本次构建镜像、8080 只映射到 127.0.0.1，以及 session 本机授权、settings 修订、roots 空列表。只读检查不打印令牌。项目、镜像或授权不符就停止。已下线的实例不能复查；完整回归的 `studio-test-*` 项目用自身检查。

## Drive

- 单场景直接在空工作空间导入该场景的受控文件，复用与完整验收相同的操作和源文断言。检查浏览器异常、非预期请求、设置修订及空目录。不会运行其他场景或切换偏好。
- `editor` 复用目标工作树的 `apps/web/tests/temporary.mjs`。独立页面跑 `temporary(page)`：文件选择与拖入、图文编辑、保护审阅、诊断、下载与重开。取证脚本在浏览器关闭前再解压下载，比较源文件字节、包清单、重开后的生产界面和实例状态。切换 English、Dark 后运行 `narrowExample(page)`。
- `run` 与 `editor` 都会点“如何添加目录”“刷新”，更改语言、主题、面板状态，换独立浏览器上下文读回，再从界面恢复默认偏好。检查 PATCH 与 GET 的结果，不能只看按钮。
- 完整交付用目标根的 `npm run verify`；需关联候选文件树时用 `npm run delivery -- verify`。二选一，不拆跑或重复构建。实例脚本在自己的隔离项目覆盖实际挂载、故障、密码与代理，包含约 62 秒的过期等待。仅需交付截图时优先将 `STUDIO_TEST_SCREENSHOTS` 设为新建证据目录，让同一轮完整回归产出编辑器截图。独立取证不代替完整回归。

## Evidence

`proof.mjs` 在系统临时目录创建 `compose-studio-evidence-*`。看 `proof.jsonl` 中的项目、镜像、动作、下载比对、偏好修订和退出码。单场景在顶层保存 01 工作空间和地图所列的编号截图；失败时先看 `failure/summary.txt`。`run` 和 `editor` 顶层 01–05 是工作空间及偏好的 PNG 和 ARIA 快照。editor 另有 `editor/` 中的编号截图；对照 30 的修复预览、32 的源文件、33 的项目包和 34 的重开结果。下载原件只在浏览器会话中读取。

完整回归可从目标根使用下列 PowerShell。保存白名单阶段，不落原始日志；本次进程结束后恢复原有截图设置。

```powershell
$out = Join-Path ([IO.Path]::GetTempPath()) ("compose-studio-evidence-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $out | Out-Null
$log = Join-Path $out 'verify.txt'
$old = $env:STUDIO_TEST_SCREENSHOTS
try {
  $env:STUDIO_TEST_SCREENSHOTS = $out
  'npm run verify' | Set-Content $log
  npm run verify | Where-Object { $_ -match '^(Testing isolated deployments: studio-test-|Temporary projects,|Local workspace,|Service and database recovery OK|New browser,|Password, logout|Reverse proxy and direct access denial OK|ℹ (tests|pass|fail) )' } | Tee-Object -FilePath $log -Append
  $code = $LASTEXITCODE
  "exit=$code" | Add-Content $log
  $log
  if ($code -ne 0) { throw 'verify failed' }
} finally { $env:STUDIO_TEST_SCREENSHOTS = $old }
```

报告功能 ID、实际入口、动作、界面与副作用、证据路径及缺口。完整回归直接写入截图目录，不生成取证脚本的 JSONL、ARIA 或 34。不能用最终截图或单个退出码替代过程。检查文件差异与实际请求；仅使用受控虚构数据，分享前检查脱敏。不得记录请求头、Cookie、令牌或真实变量值。只在现有测试网关模拟上游身份，不用内部 setter 或测试后门。

## Cleanup

取证脚本在 `finally` 关闭浏览器，按本次项目下线并移除卷、临时镜像和 Scratch，复查容器、网络、卷、镜像标签及证据。失败也要确认清理。完成后检查：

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

## Helpers

[proof.mjs](proof.mjs) 用 Node 直接运行，命令为 `relations|layout|export|bundle|editor|run [源码根]` 或 `doctor 项目名 [源码根]`。默认目标是技能所属的仓库，不依赖全局 Playwright，不接受外部 URL、用户配置或凭据。
