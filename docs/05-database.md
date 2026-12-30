# PostgreSQL 数据设计：实例状态与恢复

[系统设计](04-system-design.md) · [API 契约](06-api.md) · [验收场景](07-acceptance.md)

## 1. 数据归属

4.1 的 [V1 迁移](../apps/api/src/main/resources/db/migration/V1__instance.sql) 建立实例设置和目录关联。偏好只在迁移时初始化；启动时按 mount_key 同步目录名称和模式，不删除离线关联。未声明的记录不对外提供访问。[V2 迁移](../apps/api/src/main/resources/db/migration/V2__mounted_projects.sql) 为挂载项目建立索引。[V3 迁移](../apps/api/src/main/resources/db/migration/V3__edit_leases.sql) 建立编辑租约。下表其余字段和表为后续设计。

V2 的 `projects` 保存 UUID、物理目录键和创建时间；Linux 目录键由文件系统提供（设备和 inode），不发给浏览器。相同物理目录的多个入口共用 ID，权限每次按当前挂载核对。`project_entries` 用根目录 ID 和相对路径定位入口，另存项目 ID、候选文件名数组、最近修改时间与扫描可见性 `present`。完整扫描才标记不再出现的入口，不删除记录；离线不改索引。文件正文、变量值和只读会话的组合不入库。

每个自托管实例维护自己的数据库。挂载目录是已保存文件的依据；数据库用于目录索引、工作区状态、可恢复草稿、历史和实例偏好。临时导入只保存允许持久化的内容，不建立指向上传设备的磁盘路径。项目没有账号所有者，获得实例访问权的设备共享数据。

    工作目录 ── 项目入口 ── 项目 ── 编辑租约、当前草稿、文件基线
                             ├── 保存批次 ── 文件结果
                             ├── 快照 ── 快照文件
                             └── AI 对话 ── 脱敏消息
    实例 ── 偏好、资源库、备份策略、备份记录

V1 中 `instance_settings.id` 是固定为 1 的 smallint，`workspace_roots.id` 为 UUID，两表均无时间戳列。后续表默认用 UUID 主键；除联合主键表外记录 created_at，可变记录增加 updated_at，时间为 timestamptz，API 统一 UTC。FK 表示外键，问号表示可空，修订号为递增 bigint。JSONB 字段须通过快照或相应资源的结构校验。

## 2. 工作空间和编辑状态

| 表 | 主要列 | 约束与用途 |
|---|---|---|
| workspace_roots | mount_key: text，name: text，mode: RO/RW | mount_key 唯一，对应部署声明。库中可记录显示名和更严格限制，不能授权新宿主路径。可用性实时判断。 |
| projects | kind: IMPORTED/MOUNTED，name: text，physical_key?: text，revision: bigint，metadata: jsonb | 已绑定的物理项目键唯一；未绑定的导入项目无物理键。metadata 含环境、布局、文件关联、检查与保护设置，不含变量值。 |
| project_entries | root_id: FK workspace_roots，relative_path: text，project_id: FK projects，excluded: boolean | 主键 (root_id,relative_path)。多个入口可指向同一项目。移除时标记排除，手动恢复；离线不删除关联。 |
| project_files | project_id: FK projects，file_key: text，path: text，disk_revision?: text，kind: text | 主键 (project_id,file_key)，同项目规范路径唯一。记录已知文件及其基线，不把索引当成文件正文。 |
| edit_leases | project_id: FK projects，generation，root_id，relative_path，holder_ref?，tab_id，device，last_active，expires_at，requested_until? | 每个物理项目一行。holder_ref 是随机 UUID，不保存会话 ID 或租约凭证。释放后保留记录、清空引用并递增代次。过期按下一空闲代次处理。 |
| project_drafts | project_id: FK projects，base_files: jsonb，snapshot: jsonb，dirty_files: jsonb，pending: jsonb，accepted_risks: jsonb，omissions: jsonb | 项目主键。基线记录文件版本和可安全保留的比较依据；保存脱敏快照、未写回文件、待应用组及排除位置。pending 只表示受保护变更；accepted_risks 默认为空数组。 |
| save_batches | project_id: FK projects，request_id: uuid，base_revision: bigint，recovery_id?: FK snapshots，state: text，results: jsonb | (project_id,request_id) 唯一。记录预期路径、前后版本与逐文件结果，不存请求正文。按项目和状态查找中断批次。 |
| recycle_entries | project_id: FK projects，original_path: text，storage_key: text，deleted_at: timestamptz | 只记录可回收的已选配置文件。内容放在受控位置，不能复制凭据或业务数据。还原必须重新检查权限和同名文件。 |

工作目录和文件操作按入口复核权限。入口的只读属性不能被项目别名、编辑租约或数据库中的旧配置覆盖。项目列表按目录和最近更新时间分页，名称不作标识。

### 一般错误的确认记录

`project_drafts.accepted_risks` 只保留本项目仍有效的确认。每项含唯一的 `riskId`、`code`、`environmentId` 和按错误类型限定的非敏感 `facts`，用于[判断是否仍为同一错误](04-system-design.md#save-risks)。不存诊断原文、行号、真实变量值或密钥。依赖会话值的确认仅在浏览器内存中维护。

草稿更新可移除已修复或已变化的记录，不能新增确认。即使已无未写回文件，也保留仍有效的记录。记录不属于 WorkspaceSnapshot，不随复制、模板、项目包或历史回退转移。

## 3. 历史、资源和实例设置

| 表 | 主要列 | 约束与用途 |
|---|---|---|
| snapshots | project_id: FK projects，kind: VERSION/CHECKPOINT/RECOVERY，source_revision: bigint，version_no?: bigint，label: text，version_tag?: text，description?: text，reason?: text，restored_from_id?: FK snapshots，schema_version: int，metadata: jsonb | 按 (project_id,created_at,id) 查历史。正式版本序号在项目内唯一，展示标签另存。恢复来源必须属于同一项目。 |
| snapshot_files | snapshot_id: FK snapshots，file_key: text，path: text，content: text，ordinal: int | 主键 (snapshot_id,file_key)，同快照 path 和 ordinal 分别唯一。按 ordinal 还原文件列表，不用解析对象反向生成 YAML。 |
| templates | name: text，category: text，description: text，tags: jsonb，stack: jsonb，snapshot: jsonb，parameters: jsonb，instructions: text，favorite: boolean，use_count: bigint，revision: bigint | 内置或实例内独立脱敏副本。参数可定义提示、类型、校验及非敏感默认值。成功创建项目后才增加使用次数。 |
| components | slug: text，labels: jsonb，category: text，origin: BUILTIN/CUSTOM，preset: jsonb，revision: bigint | slug 唯一，内置组件有中英文名称；实例组件可复制和维护，删除不改已建项目。 |
| instance_settings | 单例键，revision: bigint，preferences: jsonb，providers: jsonb，recovery_policy: jsonb，backup_policy: jsonb | 语言、主题、面板偏好、非敏感接口与模型配置、计划和保留数量。不存访问密码、AI 密钥或带凭据的 URL。 |
| conversations | project_id: FK projects，title: text，revision: bigint | 按项目和更新时间查找。临时对话不入库。 |
| messages | conversation_id: FK conversations，ordinal: int，speaker: text，redacted_text: text | 主键 (conversation_id,ordinal)。只存脱敏对话，不默认存请求附带源码。清空对话同时清理消息。 |
| backup_jobs | kind: MANUAL/SCHEDULED/PRE_RESTORE，format_version: int，state: text，storage_key?: text，finished_at?: timestamptz，reason_code?: text | 清单和结果与受控备份文件分离；按时间查看。失败原因不含配置正文。 |

草稿、版本、模板和项目包共享[快照结构](04-system-design.md)。`fileIds` 只能引用该快照内的文件，数组顺序就是合并顺序；布局、保护规则与变量关联只能引用存在的环境。引用在同一写事务内校验。明确敏感项不进入数据库，无法确认时保留会话原稿并显示遗漏，不假报完整保存。

## 4. 并发与失败处理

V5 增加 save_batches。写前独立提交 PREPARED，recovery 仅含通过安全检查的目标原件与版本，results 保存目标路径、文件键和预期版本。每项目至多一笔未决批次。回读整批无误后，SAVED 与草稿清除、项目修订递增共同提交；写入异常且已确认撤回本次替换时记 ROLLED_BACK。中断或不能安全回退时保留 PREPARED，阻止后续写回。

| 操作 | 数据库负责 | 文件系统边界与恢复 |
|---|---|---|
| 取得或接管编辑权 | 在同一事务内锁定 projects 行（FOR NO KEY UPDATE），再检查入口、会话、标签、代次和数据库时钟。受保护操作通过 EditLeases.whileHeld 持锁至事务结束，接管请求不撤销活跃租约。 | 不是宿主机文件锁。接管后重新读取磁盘和可恢复草稿，未传递会话敏感值。 |
| 保存草稿 | 核对预期项目修订和租约，更新草稿、元数据和项目修订，作为一笔事务。 | 不改项目文件或磁盘基线。原会话晚到的响应不清除新编辑。 |
| 保存项目 | 先持久化准备记录及安全恢复依据。整批成功时在同一事务更新文件版本、草稿状态、项目修订、批次结果和已确认风险。失败或回退不新增确认。 | 在文件层重新检查每个目标。若中断则核对实际版本，区分未写、已写、已回退、需手动恢复。禁止仅因数据库回滚就宣布文件已恢复。 |
| 创建历史 | 核对项目修订，在同一事务写入快照及全部安全文件。正式版本分配递增序号；失败不留空版本。 | 记录的是明确选定的工作状态，不表示已写回磁盘。不可把未确认变更发布为正式版本。 |
| 完整回退 | 先保护当前状态，再将所选内容变为工作副本并创建新正式版本，记录来源。任一环节失败保留原状态和历史。 | 需完成差异和保护确认，真实写回仍走项目保存。局部恢复只产生一组编辑。 |
| 移除与删除 | 移除记入发现排除规则；文件删除按确认清单记录实际回收结果。 | 移除不清空文件；不能因根目录失联级联删除。回收失败不得自动改为永久删除。 |

草稿、保存和恢复的并发写使用 expectedRevision；同一基线的两个竞争修改最多一个成功。多文件保存部分失败时保留未完成批次及相关恢复点，直到实际状态核对清楚再允许继续保存。

<a id="retention"></a>
## 5. 历史保留与实例迁移

普通保存不自动生成正式版本。真实文件写回、回退、跨环境批量应用、大范围 AI 修改及重要冲突替换前保护现有状态。已有相同可恢复内容可复用，不重复创建自动恢复点。手动检查点可命名、删除；自动恢复点显示原因、时间和差异，可手动删除或升为正式版本。

| 自动恢复点年龄 | 默认保留策略 |
|---|---|
| 不满 24 小时 | 最近 20 个 |
| 满 24 小时、不满 7 天 | 每天最后一个 |
| 满 7 天至 30 天 | 每周最后一个 |
| 超过 30 天 | 清理 |
| 手动检查点与正式版本 | 不自动清理 |

新恢复点成功后才清理旧记录。保留未完成批次及恢复来源依赖，清理不得破坏版本链。空间不足提示处理，不擅自清除手动记录或草稿。保留策略在实例设置调整，不按用户分配配额。

**实例备份与项目恢复点独立。** 支持手动、定时和恢复前备份；自动任务可关闭，频率、执行时间、保留份数及部署允许的备份目录可配置。按保留份数清理成功的定时备份，不用项目恢复点规则清理实例备份。

1. 生成一致的实例数据副本，包含安全草稿、历史、偏好、资源库、脱敏对话和目录关联。排除连接秘密、访问密码、密钥、真实变量值、活动租约、会话和旧备份包，默认不复制挂载目录的原始文件。项目包不含对话，不能用项目包代替实例备份。
2. 恢复前检查格式、引用和目录映射，先备份当前实例。不能完成保护或存在未解决的保存批次时停止切换。恢复失败时保留原实例可用状态。
3. 在新部署声明的权限内重新关联挂载。原租约无效，重新取得编辑权。路径缺失或磁盘内容与历史不同，保留离线或冲突状态，不直接覆盖。

V1–V3 已建立实例设置、目录、挂载项目入口和租约。V4 增加 projects.revision 和 project_drafts（project_id、snapshot、updated_at）。当前源码草稿将文件基线、修改清单和排除位置合存在 [snapshot](06-api.md#source-draft)，撤销全部文件修改后删除草稿行，项目修订仍递增。上表的独立字段、保护与风险记录待后续保存任务扩展。后续迁移顺序拟为：文件索引与草稿扩展 → 快照及文件 → 保存和回收记录 → 资源库、对话、备份任务。内置样例不含真实凭据。
