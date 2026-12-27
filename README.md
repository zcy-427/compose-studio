# Compose Studio

自托管的 Compose 工作台。4.1 提供实例访问、工作目录状态和共享偏好，尚不扫描、编辑或运行项目。

在仓库根目录使用 Docker Compose 启动：

```sh
docker compose -f deploy/compose.yaml up -d --build
```

首次构建需要下载依赖。待服务启动后，打开 [本机工作空间](http://127.0.0.1:8080)。默认只向本机发布，不需要账号、密码或 AI 密钥。首次进入应显示“尚未授权工作目录”。

## 本地验收

使用 Node.js 24、npm 和 Docker Compose，在仓库根目录运行：

```sh
npm run setup
npm run verify
```

首次使用或依赖变化时执行 `setup`，日常完整验收只需 `npm run verify`。无需先启动本机实例。验收构建独立镜像并使用临时端口和数据卷，详见[命令与检查范围](deploy/README.md#verification)。

只验证[配置引擎](packages/compose-core/README.md)时，运行 `npm run test:core`，不需要 Docker。引擎支持单文件分析、环境求值、服务拓扑、宿主端口冲突检查、局部修改预览和跨环境增量诊断，尚未接入工作台。

[部署、离线启动与故障恢复](deploy/README.md) · [规格与任务索引](docs/specs/README.md) · [4.1 验收记录](docs/07-acceptance.md#instance-acceptance) · [设计文档](docs/01-requirements.md)

参与开发请先看[按 Issue 独立开发与交付](docs/delivery.md)。
