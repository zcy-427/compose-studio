# Compose Studio

自托管的 Compose 工作台。4.1 分步交付实例访问、工作目录状态和共享偏好，尚不扫描、编辑或运行项目。

在仓库根目录使用 Docker Compose 启动：

```sh
docker compose -f deploy/compose.yaml up -d --build
```

首次构建需要下载依赖。待服务启动后，打开 [本机工作空间](http://127.0.0.1:8080)。默认只向本机发布，不需要账号、密码或 AI 密钥。首次进入应显示“尚未授权工作目录”。

[部署、离线启动与故障恢复](deploy/README.md) · [4.1 验收](docs/specs/4.1-instance.md) · [设计文档](docs/01-requirements.md)
