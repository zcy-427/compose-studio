# Compose Studio

默认用简体中文。课程、报告和方案先逐个问清未决问题，给出推荐及理由，明确获准后实施。前三阶段原评审已通过；第四阶段按 4.1–4.6 逐批验收，通过后再进入下一批。

先读[规格索引](docs/specs/README.md)和[验收记录](docs/07-acceptance.md)。按授权核对 GitHub Issue 正文、评论、父子关系和 Blocked by，再读对应规格。状态与依赖以 GitHub 为准，无阻塞不等于授权。

- 遵循[单项交付](docs/delivery.md)：一个子 Issue、一个独立分支、一个 PR。改前检查工作树，保留他人改动。逐项验收，不先做整批再拆分。
- 按[验收入口](deploy/README.md#verification)准备环境，交付跑一次 `npm run delivery -- verify`，由脚本选择文档或完整验收。不拆跑、重复构建或用[场景取证](.agents/skills/verify-compose-studio/SKILL.md)替代。PowerShell 用 `login: false` 或 `pwsh -NoProfile`；合并独立只读查询，长任务等原进程，失败先查对应阶段。
- 仓库公开，暂存前逐项检查凭据和个人信息。用户验收且授权后才提交、推送。未经许可不发布、不选许可证。按交付流程通过检查后自动合并再关单，不绕过保护或评审。

按任务查阅[需求](docs/01-requirements.md)、[交互](docs/02-product-design.md)、[技术验证](docs/03-architecture.md)、[系统](docs/04-system-design.md)、[数据库](docs/05-database.md)和 [API](docs/06-api.md)，同步更新契约、样例和测试。

- 只做自托管实例，不沿用账号、云平台、在线分享或审核后台。`prototype/` 仅作交互基准。检查正式界面渲染；界面和文档靠排版、留白分层，避免装饰标签、渐变、多余边框和说明。
- 测试只用受控样例和虚构数据。不执行导入配置，不接 Docker Socket，不用宿主变量插值，不自动读 .env。真实变量值与密钥仅限会话，不落盘、不记日志。模板、项目包和 AI 外发前预览脱敏内容，AI 修改须确认差异。
- 实例统一存储，遵守授权目录、只读挂载和编辑锁。移除不删文件，不递归删除项目目录。无法无损回写时保留原稿转代码编辑，冲突不自动覆盖。
- 自动存脱敏草稿，手动保存整个项目。遵循[写盘规则 88–93](docs/01-requirements.md#save-policy)：语法错误整批不写；缺必需变量保留诊断与表达式；一般错误仅新增、变化或复发时确认；受保护环境另行确认差异。
