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

用以下命令移除容器并重新启动，再从第二个浏览器核对实例状态：

```sh
docker compose -f deploy/compose.yaml down
docker compose -f deploy/compose.yaml up -d --no-build --pull never
```

保持同一 Compose 项目名并保留 **database**（PostgreSQL 数据和迁移记录）与 **credentials**（首次随机生成的数据库连接凭据）两个卷。不要加 `-v`，也不要单独更换其中一个。工作目录是独立挂载，不属于数据卷。4.1 不执行备份，不要把备份输出挂进工作目录。

## 断连与测试

只在隔离测试实例操作。保持浏览器页面打开：

1. 执行 `docker compose -f deploy/compose.yaml stop db`，点击刷新，应显示数据库不可用。执行 `docker compose -f deploy/compose.yaml start db`，待健康后点“重新连接”。
2. 执行 `docker compose -f deploy/compose.yaml stop studio`，点击刷新，应显示服务断连。执行 `docker compose -f deploy/compose.yaml start studio`，待启动后重新连接，核对实例状态。若此时刷新了整个浏览器页面，服务恢复前浏览器无法下载首页。

自动验证在独立 Compose 项目中运行，使用临时目录、随机回环端口和独立卷。先按上文构建镜像，再准备测试依赖（Node.js 24）：

```sh
cd apps/web
npm ci
npx playwright install chromium
npm test
```

测试只清理它创建的实例与卷。
