# PostgreSQL 数据库设计

第二阶段评审稿 · [系统设计](04-system-design.md) · [API 契约](06-api.md)

## 1. 关系与保存策略

    用户 1 ── N 项目 1 ── N 项目文件
                   └── N 项目版本 1 ── N 版本文件
                             ├── N 只读分享
                             └── N 模板 ── N 审核记录
    管理员 ── 审核记录、组件维护、管理事件

本地草稿不入库。云端项目是可修改的工作副本；版本是不可覆盖的完整副本；分享与公开模板只包含经确认的脱敏内容。保存草稿不自动产生版本，避免每次键入都复制文件。第一版优先保证原文恢复和事务清晰，不引入增量压缩。

## 2. 数据字典

除文件子表外，主键 id 为 UUID，均记录 created_at（带时区时间）。可修改实体另有 updated_at。未标问号的字段必填。FK 指外键；对外时间采用 UTC。文本枚举通过约束限定，修订号为正 bigint。

| 表 | 主要列（列名: 类型） | 约束与索引 |
|---|---|---|
| users | email: text，password_hash: text，display_name: text，role: USER/ADMIN，status: ACTIVE/DISABLED，locale: zh-CN/en，theme: light/dark/system | 规范化邮箱唯一；不返回密码摘要。 |
| projects | owner_id: FK users，name: text，revision: bigint，schema_version: int，environments: jsonb，layouts: jsonb | (owner_id, updated_at, id) 支持个人列表；名称可重复，按 ID 操作。 |
| project_files | project_id: FK projects，file_key: text，path: text，content: text，ordinal: int | 主键 (project_id,file_key)；同项目 path 和 ordinal 分别唯一；随项目删除。 |
| project_versions | project_id: FK projects，version_no: bigint，source_revision: bigint，label: text，schema_version: int，environments: jsonb，layouts: jsonb，restored_from_id?: FK project_versions | (project_id,version_no) 唯一；回退来源必须属于同项目。 |
| version_files | version_id: FK project_versions，file_key: text，path: text，content: text，ordinal: int | 与项目文件约束相同，以 version_id 分组。 |
| shares | version_id: FK project_versions，token_digest: text，snapshot: jsonb，revoked_at?: timestamptz | 令牌摘要唯一；按 version_id 索引；不保存明文链接令牌。 |
| templates | owner_id: FK users，source_version_id?: FK project_versions，name: text，snapshot: jsonb，status: PRIVATE/PENDING/PUBLISHED/REJECTED/WITHDRAWN，revision: bigint，previous_id?: FK templates | (status,updated_at,id)、(owner_id,updated_at,id)；来源删除时置空，副本独立。 |
| template_reviews | template_id: FK templates，reviewer_id: FK users，decision: APPROVE/REJECT/WITHDRAW，reason?: text，reviewed_revision: bigint | (template_id,reviewed_revision) 唯一；驳回或下架必填原因。 |
| components | slug: text，labels: jsonb，category: text，preset: jsonb，enabled: boolean，revision: bigint | slug 唯一；中英文名必填；停用不影响已复制的配置。 |
| admin_events | actor_id: FK users，action: text，target_type: text，target_id: uuid，outcome: text | (actor_id,created_at)；不记录请求体、链接令牌或配置正文。 |

快照中的 files[].text 始终是原文字符串，分享与模板的 JSONB 仅包裹脱敏后的字符串，不将 YAML 映射重建为 JSON 对象。环境中的 fileIds 只能引用本快照内文件，数组顺序就是合并顺序；布局只关联存在的环境。跨行与 JSON 引用由同一写事务验证，读取后按 ordinal 还原文件列表。

## 3. 一致性与生命周期

| 操作 | 事务内必须一起完成 | 拒绝或恢复 |
|---|---|---|
| 更新云项目 | 按所有者、项目 ID、预期 revision 条件更新；替换文件集与环境布局，revision 加一。 | 无权读取返回 404；修订冲突返回 409 和当前修订号，不能覆盖。 |
| 创建版本 | 锁定项目行并核对 revision，分配项目内递增 version_no，复制文件和元数据。 | 任一文件失败整笔回滚，不产生空版本。 |
| 回退 | 校验来源，若当前工作副本尚无对应版本则先存恢复点；复制目标为新工作副本，增加 revision，再写新版本及来源。 | 客户端先处理未上传修改；失败时旧工作副本与版本链不变。 |
| 分享 | 确认版本归属和脱敏预览，保存独立快照。每次读取检查撤销状态和所有者状态。 | 撤销后旧链接无效；不回退到版本原文。 |
| 审核模板 | PRIVATE 或 REJECTED 提交为 PENDING；按修订号审核，写决定与审计记录；通过后 PUBLISHED。 | 同一修订只能处理一次。已发布内容改动生成新副本，审核通过后替换旧版；待审时旧版仍可用。 |
| 删除项目 | 二次确认并核对修订号，清理所属分享、文件、版本，保留独立模板副本。 | 删除提示明确列出仍公开的模板；需要撤下时另行下架。 |
| 停用账号 | 更新状态、失效会话、记录操作；分享读取即时检查状态。 | 禁止停用自身或最后一名有效管理员，私有项目不转交给管理员。 |

## 4. 存储边界与验证

- 仅存变量名称和占位符，不保存原始 .env、AI 密钥、解析缓存或运行时插值结果。会话密钥刷新后重新输入。服务端发现明确敏感项时拒绝上传并只返回位置。检测不等于能识别所有秘密，提交前保留人工预览。
- 初版统计使用项目数、用户数、模板状态聚合，不查询私有文件内容。项目删除不把已发布模板错计为私有项目。
- 迁移顺序：用户与项目 → 文件与版本 → 分享与模板 → 审核、组件和审计。初始组件素材和开发测试账号分离，生产不提供固定默认密码。
- 集成测试至少覆盖：两个浏览器同时保存仅一次成功；回退可恢复原草稿；共享版本删除后链接失效；两个管理员同时审核仅一条记录；项目 A 不能使用项目 B 的版本；换行、注释及扩展字段入库读回一致。

