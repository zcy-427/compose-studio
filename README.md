# Compose Studio

自托管的 Compose 工作台。无需挂载目录即可打开临时项目，按环境查看文件组合、YAML 原文和合并后的服务。工作台不运行导入的配置。

在仓库根目录使用 Docker Compose 启动：

```sh
docker compose -f deploy/compose.yaml up -d --build
```

首次构建需要下载依赖。待服务启动后，打开 [本机工作空间](http://127.0.0.1:8080)。默认只向本机发布，不需要账号、密码或 AI 密钥。首次进入应显示“尚未授权工作目录”。

## 打开临时项目

- 选择「空白新建」从 `services: {}` 开始，或「打开示例」切换开发、生产环境，对照各自的覆盖文件。
- 选择「导入配置」或拖入 UTF-8 的 `.yaml`、`.yml` 文件。单份直接打开；多份先确认各环境的合并顺序。用上下箭头或拖动改序，用「添加文件」分配未识别的文件。未分配文件保留原文，不参与合并。
- 一次最多 50 份，每份不超过 1 MiB，合计不超过 5 MiB。每份只支持一个 YAML 文档。取消导入或读取失败时，原项目保持不变。

当前工作副本仅在本标签页内存中，不上传或写回原文件。返回工作空间可继续打开；打开另一个项目、刷新、退出或关闭标签页会清除原副本。当前只读预览，尚不支持编辑或导出。

## 本地验收

使用 Node.js 24、npm 和 Docker Compose，在仓库根目录运行：

```sh
npm run setup
npm run verify
```

首次使用或依赖变化时执行 `setup`，日常完整验收只需 `npm run verify`。无需先启动本机实例。验收构建独立镜像并使用临时端口和数据卷，详见[命令与检查范围](deploy/README.md#verification)。

只验证[配置引擎](packages/compose-core/README.md)时，运行 `npm run test:core`，不需要 Docker。工作台已接入单文件分析和环境求值；引擎还提供服务拓扑、宿主端口冲突检查、局部修改预览和跨环境增量诊断。

[部署、离线启动与故障恢复](deploy/README.md) · [规格与任务索引](docs/specs/README.md) · [验收记录](docs/07-acceptance.md) · [设计文档](docs/01-requirements.md)

参与开发请先看[按 Issue 独立开发与交付](docs/delivery.md)。
