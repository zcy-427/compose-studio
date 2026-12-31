# 部署与恢复

从仓库根目录运行。使用 Linux 容器，建议 Docker Engine 28+ 和 Compose v2.24.4+。默认端口为 127.0.0.1:8080。勿将本机模式转发到公网或与不受信任的容器共享网络。

## 第一次启动和离线复用

```sh
docker compose -f deploy/compose.yaml pull db
docker compose -f deploy/compose.yaml build studio
docker compose -f deploy/compose.yaml up -d --no-build --pull never
docker compose -f deploy/compose.yaml ps
```

前两步准备镜像，后两步可在断网后执行。浏览器访问 [工作空间](http://127.0.0.1:8080)。前端打包在服务内，不需要启动 Vite。数据库初始化和迁移需要几秒；首次若打不开，先查看 `docker compose -f deploy/compose.yaml logs --tail 40 studio db`。数据库未达到健康状态时工作台不会冷启动。

在首页切换语言、主题或收起右栏。用以下命令移除容器并重新启动，再从第二个浏览器核对偏好：

```sh
docker compose -f deploy/compose.yaml down
docker compose -f deploy/compose.yaml up -d --no-build --pull never
```

保持同一 Compose 项目名并保留 **database**（PostgreSQL 数据和迁移记录）与 **credentials**（首次随机生成的数据库连接凭据）两个卷。不要加 `-v`，也不要单独更换其中一个。工作目录是独立挂载，不属于数据卷。4.1 不执行备份，不要把备份输出挂进工作目录。

## 授权目录

在 `deploy/roots.json` 声明目录，默认是空数组。下例的名称仅为演示：

```json
[
  {"key":"dev","name":"开发","mode":"RW"},
  {"key":"prod","name":"生产","mode":"RO"}
]
```

在 `deploy/local/mounts.yaml` 中放入对应的覆盖配置，替换为已存在的目录。应用用户为 10001:10001，需能遍历和读取目录；读写目录还需要写权限。

```yaml
services:
  studio:
    volumes:
      - type: bind
        source: /srv/dev
        target: /workspace/dev
        bind: {create_host_path: false}
      - type: bind
        source: /srv/prod
        target: /workspace/prod
        read_only: true
        bind: {create_host_path: false}
```

```sh
docker compose -f deploy/compose.yaml -f deploy/local/mounts.yaml up -d --no-build --pull never --force-recreate studio
```

后续命令也要带相同的 `-f` 参数。只允许单段 key（字母、数字、下划线或连字符，最多 64 字符）。同一目录保持相同的 key，不能给不同目录重复使用。挂载目标必须是 `/workspace/<key>`。不要挂载整个宿主文件系统、Docker Socket 或数据库目录。

可读的空目录显示“可用”，不推断项目数量。保留声明、去掉对应挂载后重建服务，目录应显示“离线”，恢复挂载后沿用原 ID。若宿主路径不存在，Docker 会拒绝上述绑定；先移除该条挂载保留声明，不要用新建空目录代替原目录。宿主网络盘卸载后若仍可访问底层目录，需由部署者先撤销挂载。

### 发现并只读打开

进入工作空间或点击“刷新”时，实例扫描已声明的可用目录。按项目名称或相对路径搜索。单份标准文件可直接只读打开；多份文件先确认环境和覆盖顺序。非标准 YAML 用“分配文件”或在组合中点“添加文件”，未分配的不读取。组合仅用于本次查看。底栏显示实际入口权限。

只挂载专用配置目录，不要在其下嵌套数据卷或备份。扫描跳过符号链接、点开头的目录和文件，以及 `data`、`database`、`pgdata`、`credentials`、`volume(s)`、`backup(s)` 和 `node_modules` 目录。子目录超过 64 层、相对目录路径超过 2048 字节或部分目录无法读取时提示扫描不完整。离线时保留上次发现的入口。

### 在另一台设备上接管

读写入口打开后点“开始编辑”。其他设备打开同一目录时只读，可点“请求接管”。原设备确认安全草稿已存，另行处理仅限会话的内容，再点“结束编辑”；新设备点“接管并重新加载”，核对磁盘版本后恢复草稿。只读入口不能申请编辑权。

设备失联时，须等最后一次成功续期后 20 秒才能接管。失锁的标签页保留只读副本，重载前请导出修改。草稿保存在实例数据库，停止编辑约 1 秒后自动更新。会话变量和被排除的行不随草稿传递。

按 Ctrl + S 保存项目时，实例在持有的目录内创建临时文件并替换原件，要求应用用户可写目录及目标文件，且能保持原有属主、组和权限。仅支持已登记且可安全恢复的原件。实例用随镜像提供的 Node.js 和 compose-core 在空环境中检查输入，不调用 Compose 执行项目。写入结果未确认时先核对挂载原件及数据库中的未决批次，勿盲目重试。

## 访问方式

默认 `local` 只允许回环地址或本机 Docker 桥接网关，Host 必须指向本机，不信任转发头。不要只改端口绑定来开放远程访问。远程使用前，先在本机配好密码或受信代理，在外层启用 HTTPS 并限制入口。不要把密钥写入 Compose、Git 或浏览器偏好。

在 `deploy/local/access.yaml` 放置以下覆盖配置。准备独立的只读秘密文件，确保仅管理员和容器应用用户能读取。路径相对于第一份 Compose 文件。

```yaml
services:
  studio:
    environment:
      STUDIO_MODE: password
    secrets:
      - access
secrets:
  access:
    file: ./local/access
```

```sh
docker compose -f deploy/compose.yaml -f deploy/local/access.yaml up -d --no-build --pull never --force-recreate studio
```

- **password**：文件中是一行独立随机密码（至少 12 字节，末尾空白会去除）。浏览器输入实例密码。退出后原会话立即失效；默认空闲 30 分钟过期。
- **proxy**：将模式改为 `proxy`，文件改放独立的高熵共享秘密（至少 32 字节）。由同机认证网关完成用户认证，再将请求转发给 127.0.0.1:8080。网关必须删除客户端提供的 `X-Studio-Proxy`，仅对认证成功的每个请求注入该秘密，禁止在响应和日志中输出。退出在网关端进行。缺少或错误的代理凭据连首页也不能读取。

两种模式都不需要改变默认回环绑定，可通过同机 HTTPS 网关访问。生产 HTTPS 入口请设置 `SERVER_SERVLET_SESSION_COOKIE_SECURE: "true"`。秘密文件不可读或太短时拒绝启动；修正后重建服务。切换方式或更换秘密需重建服务，已有访问会话失效。

## 断连与测试

只在隔离测试实例操作。保持浏览器页面打开：

1. 执行 `docker compose -f deploy/compose.yaml stop db`，点击刷新，应显示数据库不可用。执行 `docker compose -f deploy/compose.yaml start db`，待健康后点“重新连接”。
2. 执行 `docker compose -f deploy/compose.yaml stop studio`，尝试修改偏好，应显示服务断连、保存未确认。执行 `docker compose -f deploy/compose.yaml start studio`，待启动后重新连接，核对实际偏好。若此时刷新了整个浏览器页面，服务恢复前浏览器无法下载首页。
3. 两个浏览器同时修改时，过期修订会被拒绝。刷新读取最新偏好后再选择，不自动重放写请求。

<a id="verification"></a>
## 自动验收

在仓库根目录用 Node.js 24 和 npm 执行。先启动 Docker 引擎，不需要运行 Studio，也不需要本机安装 Java 或 Maven。首次准备需要网络；Linux 上若缺 Chromium 系统库，可在有安装权限的环境使用 `npm run setup -- --with-deps`。

```sh
npm run setup
npm run verify
```

`setup` 按 `packages/compose-core` 和 `apps/web` 各自的锁文件安装依赖并准备无头 Chromium。更新依赖后重新执行。日常按目的选一个命令：

| 命令 | 检查范围 |
|---|---|
| `npm run test:core` | 只做[配置引擎](../packages/compose-core/README.md)类型检查和公开接口测试。不需要浏览器或 Docker。 |
| `npm run check` | 运行引擎检查，再检查实例测试脚本语法、Compose 配置、TypeScript 和 Vite 构建。不启动容器。 |
| `npm run test:integration` | 仅对已准备好的部署镜像运行实例测试，等同于在 `apps/web` 运行 `npm test`。需预备部署文件中的 Studio、PostgreSQL 镜像及 `nginx:1.27-alpine`。不构建、不拉取，不证明当前源码已通过。 |
| `npm run verify` | 与 [GitHub CI](../.github/workflows/studio.yml) 共用。先检查 Linux Docker 引擎和前端类型，再运行预检测试、引擎检查和[受控样例规范化对照](../packages/compose-core/tests/compose.config.mjs)。随后检查部署配置、补齐缺失的数据库和代理镜像、构建临时 Studio 镜像并运行实例测试。 |
| `npm run delivery -- verify` | [单项交付](../docs/delivery.md)入口。文档验收只需 Node.js 和 Git；其他改动自动运行完整的 `npm run verify`。 |

本地和 CI 使用[同一范围判断](../tools/verification.mjs)。仅新增或修改根目录、`deploy/`、`packages/compose-core/` 的 README.md 或 `docs/`、`docs/specs/` 直属的普通 Markdown 文件时，检查差异空白、标题、仓库内链接路径和交付规则，不安装浏览器或构建镜像。删除、改名、样例、脚本、混合改动或无法判定范围时执行完整验收。

单独复现工作台操作，用 `npm run proof -- relations`（连线）、`layout`（布局）、`export`（导出）或 `bundle`（项目包）。从输出中的 Evidence 目录查看截图和 `proof.jsonl`。其他入口、就绪检查与清理见[验收技能](../.agents/skills/verify-compose-studio/SKILL.md)。单场景不能替代完整验收。

完整验收已包含前端构建和集成测试，无需依次运行三条命令。构建可能下载依赖，实例启动阶段禁止拉取镜像。测试覆盖数据库迁移、访问边界、断连恢复、目录权限和跨会话偏好，含约一分钟的真实会话过期等待。

预检失败时，先确认 `docker version` 有 Server 且使用 Linux 容器。前端类型错误会显示仓库内文件、行列和 TS 编号；如需完整编译器消息，在本机 `apps/web` 目录执行 `npm exec --no -- tsc --noEmit`。不要公开原始日志。只有完整验收在本机通过类型检查后才让临时镜像直接执行 Vite 打包；默认镜像构建和独立 `--build` 仍检查类型。

密码会话真实闲置 62 秒期间，临时项目编辑测试使用同一镜像，在另一个 `<项目名>-editor` 实例运行。两个实例的随机回环端口、浏览器会话、数据库、挂载与卷相互独立。测试结束后清理两套实例与卷，完整验收还会移除临时镜像标签，不替换部署镜像。失败时先看输出中的阶段、项目名和错误；清理失败也返回非零退出码。

工作台场景失败时，按终端中的场景名和 `temporary.mjs` 行号定位操作。查看 `Workbench evidence` 指向的临时目录：`summary.txt` 记录失败位置，`roles.txt` 只保留 ARIA 角色层级，`layout.png` 隐去文本、输入和画布内容。浏览器已退出时可能只有摘要。CI 仅在验收失败时收集这三个文件，保留 3 天。密码登录和代理场景不采集页面。

PR 只改标题或正文时运行 `PR metadata`，不打断也不替代 `Studio verification`。新建、重开、改目标到 main 或推送新提交会触发验收；仅转为可评审不重复构建。合入 main 后仍独立复测。
