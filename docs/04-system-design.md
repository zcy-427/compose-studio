# Compose Studio 系统设计与核心数据结构

第二阶段评审稿 · [数据设计](05-database.md) · [API 契约](06-api.md) · [产品走查](02-product-design.md#walkthrough)

## 1. 从一次端口修改看系统边界

开发环境和生产环境共享 compose.yaml。用户在开发环境将 api 发布端口从 8080 改到 8081，唯一应变动的是 compose.dev.yaml 中的一段文本。数据库不保存第二份可编辑的服务图。否则一次切换环境就可能把开发配置写回基础文件。

    浏览器
      Monaco 源文编辑 ─┐                         ┌─ React Flow 图与属性
      属性修改提案 ────┼→ 修订与撤销 → 配置计算 → ├─ 诊断、比较、来源
      AI 修改提案 ─────┘        │                └─ ELK 布局（只改坐标）
                          本地草稿
                               │ 用户确认上传脱敏副本
    Spring Boot                ↓
      授权 → 项目事务 → 版本、分享、模板 → PostgreSQL
      管理 → 组件维护、审核、汇总统计

采用模块化单体。项目、版本和回退需要同一事务，不拆微服务。配置求值在浏览器工作线程中执行，游客编辑不依赖后端。服务端校验存储格式、权限、限制与公开内容，不用自身的环境变量解析来稿。官方 Compose 仅在受控测试中作为比较基准。

## 2. 拟议目录与依赖方向

以下是实施阶段目录规划，当前仓库只交付设计与样例。

    compose-studio/
      apps/web/src/
        app/                    路由、主题、国际化、登录状态
        features/
          workspace/            编辑会话、命令、撤销、工作区布局
          topology/             React Flow 节点、边、ELK 适配
          source/               Monaco、文件树、源位置跳转
          inspector/            配置表单、诊断与差异
          library/              项目、版本、模板与分享
          assistant/            请求预览、提案与确认
          admin/                审核、组件、用户、统计
        workers/                计算任务调度与取消
        storage/                本地草稿、云端 API 适配
      packages/compose-core/     纯 TypeScript：解析、求值、来源、补丁、比较
      apps/api/src/main/
        java/<项目包>/           identity、project、sharing、catalog、admin
        resources/db/migration/ PostgreSQL 迁移
      contracts/                API 规范、快照模式、兼容性样例
      tests/fixtures/           输入、预期输出、诊断及反例
      deploy/                   应用自身的 Compose 配置
      docs/                     评审记录、架构、使用与贡献指南
      .github/workflows/        质量检查与经授权的发布流程

界面通过命令修改会话，不直接改解析树。核心模块不依赖 React、Zustand、浏览器存储和后端。服务端各模块负责自己的写入；公开快照不反查私有项目正文。前后端以快照模式和固定样例校验兼容性。

## 3. 数据契约

| 结构 | 必需字段与不变量 |
|---|---|
| WorkspaceSnapshot | schemaVersion、files、environments、layouts；只保存可重建状态，不保存解析树、实际变量值、诊断或撤销栈。 |
| SourceFile | id、path、text；同项目路径唯一，使用相对路径，不允许绝对路径、上级跳转或重复归一化路径。保留换行与末尾换行。 |
| Environment | id、name、fileIds（从基础到覆盖的有序列表）、profiles、variableNames。环境变量的实际值另存会话内存。 |
| Layout | environmentId、positions；坐标以资源类型与名称组合为键。重命名通过同一条命令迁移坐标。 |
| EditSession | localRevision、baseCloudRevision、activeEnvironment、activeFile、selection、dirty、lastValidGraph。云端版本号与本地修订号不混用。 |
| SourceRef | fileId、localRevision、pathSegments、start、end；相对原始字符串的 UTF-16 左闭右开区间。显示行列时转为从 1 开始。 |
| EffectiveField | value、sources（有序来源）、resolution（直接、覆盖、合并、变量、未知）；多来源无唯一写入点时禁止猜测。 |
| Topology | nodes：service、network、volume；edges：dependsOn、joinsNetwork、mounts。依赖从使用方向被依赖方，挂载边包含容器目标路径。 |
| Diagnostic | code、severity、messageKey、params、primary、related、environmentId；一条端口冲突可同时跳转到两个位置。 |
| ChangeSet | baseLocalRevision、edits、affectedEnvironments、origin；每项修改含 SourceRef、预期原文与新文本。仅存在内存中。 |

### 持久化快照示意

下面是最小合法形状，开发与生产的完整案例使用[示例目录](examples)。示意中的短标识仅在快照内部使用。

    {
      "schemaVersion": 1,
      "files": [{"id":"f1","path":"compose.yaml","text":"services:\n  web:\n    image: nginx:alpine\n"}],
      "environments": [{"id":"dev","name":"开发","fileIds":["f1"],"profiles":[],"variableNames":[]}],
      "layouts": [{"environmentId":"dev","positions":{"service:web":{"x":80,"y":120}}}]
    }

快照作为 API 传输单位。数据库将 files 拆为文本行，其余有序结构保留原顺序。未知的新模式版本只允许下载，不能用旧版客户端覆盖。

## 4. 求值、编辑和恢复

1. 解析每份源文并保留节点区间。首版每个文件支持一个 YAML 文档；多文档可打开和下载，明确标记未求值，不能只采用第一段。拒绝自动读取外部路径；对别名展开和输入大小设限。
2. 仅以显式导入的变量和会话输入插值，手动输入优先。区分 Compose 插值变量与容器内 environment、env_file。必需变量缺失时定位引用，禁止把缺失值当空串继续给出通过结论。
3. 逐文件插值后按环境顺序合并，同步累积字段来源。标量覆盖，映射按键合并；挂载按容器目标、端口按 IP/target/published/protocol 标识，不能粗暴覆盖列表。command 等特殊项单独处理。未支持的标签或语义保留原文并报未验证。
4. 选定 profiles 后生成有效视图，保留未启用服务供查看。用依赖图查找闭环；用发布地址、协议、端口分组查明确冲突。未指定地址、范围或未解析变量不做确定性放行。
5. 属性命令定位源字段。唯一直接标量可局部替换；覆盖已有共享基础值时预览所有受影响环境。若修改端口会因合并而新增映射，不得把新增当成替换。别名、共享锚点或复杂合并无法证明安全时转到源文。
6. 按文本偏移倒序应用互不重叠的补丁到临时副本，核对修订与旧文本，重新求值。变动超出预期则不提交。确认后整组形成一次撤销，重做同理。图形删除服务时先列出受影响引用，不自动级联删卷。
7. 代码编辑允许暂时非法。计算请求携带修订号、环境标识及会话变量代次；仅接收与当前输入匹配的结果。失败时保留原稿，冻结并标识旧图；无旧图时直接显示首个错误。恢复语法后自动重新求值。

保存状态：本地修改 → 脱敏预览 → 上传中 → 已保存或发生冲突。上传过程中继续编辑时，只确认已发送的修订号。脱敏副本与原稿不同时显示“已保存脱敏副本”，提醒本地敏感值未保存。断网只保留允许落盘的内容。

## 5. 技术验证记录

本机 Node.js 24.13.0、yaml 2.9.1、Docker Compose 5.1.0。对现有样例做内存实验，未启动容器。选用 yaml 的文档节点和区间进行局部编辑，不把整个对象重新序列化。以下是选型证据，不是应用验收结果。

| 输入与操作 | 实测结果 |
|---|---|
| 读取开发覆盖文件 services.api.ports[0]，替换已发布端口 | 标量区间 [36,55)，替换后全文与 compose.dev.fixed.yaml 一致。 |
| 在文件头添加中文注释性扩展字段及锚点引用，端口后加行尾注释 | 区间变为 [65,84)，仅目标端口变化；原文其余部分一致；官方规范化输出与预期相同。 |
| 用别名引用端口；追加第二份 YAML 文档 | 可分别识别别名节点及两份文档，适合拦截不安全的图形操作。 |
| 把端口替换成缺少必需变量的表达式 | 官方解析返回缺失变量错误，位置指向 api 的 ports。 |

样例区间随换行编码变化，不能硬编码。上述验证只覆盖单点修改，尚未验证通用来源追踪、复杂合并和性能。实现前以[阶段一验收条件](01-requirements.md)建立回归样例。

参考：[YAML 文档模型](https://eemeli.org/yaml/) · [Compose 合并规则](https://docs.docker.com/reference/compose-file/merge/) · [规范化基准](https://docs.docker.com/reference/cli/docker/compose/config/)

