# Compose Studio 实例 API 契约

[数据字典](05-database.md) · [快照结构](04-system-design.md) · [需求编号](01-requirements.md) · [验收场景](07-acceptance.md)

## 1. 接口约定

已实现会话、实例偏好、工作目录列表、挂载项目发现与只读打开、编辑权协调、源码草稿与已有文件的安全批量写回。其余接口为设计基线。浏览器访问自己的 Studio 实例，前缀 `/api/v1`，JSON 使用 lowerCamelCase，时间使用 UTC。下文 `P` 代表 `/projects/{projectId}`。资源 ID 为 UUID；文件和环境用项目内键。方法列中的 `P/…` 均在项目前缀下展开。

- 同源会话使用 CSRF 防护，写请求提交当前令牌。统一密码只在建立访问会话时传入；本机或反向代理模式由部署配置决定。项目列表、文件、历史和备份均检查实例访问。禁止在请求日志记录正文、路径中的敏感值、密码和令牌。
- 读取、更新返回 200，创建 201，无正文成功 204，异步受理 202 并返回任务 ID。列表为 `{items,nextCursor}`；以 cursor 续页，limit 默认 20、上限 100，按指定排序键及 ID 稳定分页。
- 项目权限取决于当前入口、实际挂载和编辑权。请求只引用 rootId、项目入口和相对路径，不接受宿主机绝对路径。挂载项目由服务端解析目标；不能用提交的快照、文件名或项目别名扩大范围。
- 修改已有项目时携带 `expectedRevision` 及当前编辑租约。用 `X-Edit-Lease` 传服务端签发的会话与标签页绑定凭据，服务端验证项目、入口、代次与时效。读取磁盘原文不要求编辑权，恢复实例草稿需要当前租约。获取、续期、接管、释放按租约契约，不递增项目内容修订。
- 建议保留原始输入保护上限：一个配置集 50 份源文件，单份 1 MiB、原文合计 5 MiB，按 UTF-8 计。超限不截断，不把输入限制当作用户配额；不限制工作目录的项目总数。

## 2. 访问、目录和项目

4.1 先调用 `GET /session` 建立会话，`accessMode` 为 `local`、`password` 或 `proxy`。使用同源 Cookie；所有写请求（包括解锁、退出）在 `X-CSRF-TOKEN` 头传入当前 `csrfToken`。退出返回 204，重新访问需获取新会话。代理入口每次请求均校验网关注入的秘密，见[部署说明](../deploy/README.md)。

4.1 的 `PATCH /settings` 仅接受下例两个字段，提交完整偏好。语言为 `zh-CN` 或 `en`，主题为 `light` 或 `dark`，右侧偏好面板为 `expanded` 或 `collapsed`。返回更新后的设置；旧修订返回 409，未知字段或非法选项返回 400。服务配置、备份策略暂为空数组和空对象。

```json
{"expectedRevision":0,"preferences":{"language":"zh-CN","theme":"dark","panel":"expanded"}}
```

`GET /roots` 按部署声明顺序分页，cursor 为从 0 开始的偏移。离线目录保留 ID，`available: false` 时不能操作，界面不展示权限。未声明任何目录返回 `{"items":[],"nextCursor":null}`。

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| GET /session | 无 | accessMode、granted、csrfToken。未解锁时不返回目录或项目内容。 |
| POST /session | password，仅统一密码模式 | 验证后建立访问会话，返回新的会话摘要；无账号注册。 |
| DELETE /session | 当前会话 | 结束访问，旧会话不得继续持锁写入。 |
| GET /settings | 无 | revision、preferences、providers、backupPolicy，排除秘密。 |
| PATCH /settings | expectedRevision、完整的 preferences | 4.1 只更新偏好。接口与保留策略待后续扩展，不能提交密钥、扩大挂载权限或改变访问认证。 |
| GET /roots | 无 | id、name、mode、available，不暴露宿主绝对路径。 |

### 挂载项目发现与只读打开

扫描和打开均使用当前会话与 CSRF 令牌。下例中的入口路径相对根目录，根目录自身为 `""`。

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| POST /roots/{rootId}/scans | 无正文 | 递归更新此根目录的文件名索引。返回 count（含候选目录）、incomplete（有未能遍历的子目录）。 |
| GET /projects | 可选 rootId、q、cursor、limit | 按根目录名、根 ID、相对路径分页。q 按目录名或路径不区分大小写匹配。每项含 id、rootId、relativePath、name、mode、available、candidates、modifiedAt；候选文件名不代表已分配，不预读正文统计服务数。 |
| POST P/open | rootId、relativePath、files | 按登记入口及文件名逐项复核，返回 id、rootId、relativePath、实际 mode 及请求顺序的 files（path、text、diskRevision）。RO 和 RW 均不授予编辑权。 |

例如在开发目录打开 `team/dashboard`，只选择基础和开发覆盖：

```json
{"rootId":"f0016e6a-02ee-48be-a32e-ad161c67dabc","relativePath":"team/dashboard","files":["compose.yaml","compose.dev.yaml"]}
```

选择 1–50 个文件；数量或请求结构无效返回 400。入口失效、目标变化、越界、重复文件、超限或无法安全读取返回 409 `ENTRY_UNAVAILABLE`，不返回部分原文或系统路径。离线入口仍列出，不能打开。移除声明后不再列出或允许打开。

### 后续项目管理设计

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| POST /projects | name、kind、可选 rootId/relativePath、初始安全快照或 templateId 及非敏感参数 | 新建或导入独立工作副本，返回项目详情。发现已有项目时关联其入口，不覆盖原文。模板不合并到既有项目。 |
| GET P | 挂载时指定 rootId 和入口相对路径 | id、name、kind、revision、metadata、入口权限、编辑状态及草稿摘要。 |
| PATCH P | expectedRevision、name 或 metadata | 修改显示名、组合、布局或配置策略；返回新 revision，不直接改名或重写磁盘文件。 |
| POST P/copies | 来源修订、name、可选目标目录和 snapshotId | 从可读项目或历史另建独立副本，检查目标可写及重名。只读来源无需持锁，不能借此改动来源。 |
| PUT /roots/{rootId}/exclusions | relativePath、expectedRevision、excluded | 移除或恢复管理入口。只更改发现记录，不删除物理目录；有未处理编辑时先协调。 |

## 3. 编辑权、草稿与写盘

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| GET P/lease | 查询参数 rootId、relativePath | 返回状态：generation、occupied、device、lastActive、expiresAt、requested。只读入口可查，不返回持有者或凭据。 |
| POST P/leases | 下例请求体，查询参数 takeover 默认 false | 空闲时取得编辑权，返回 200 {lease,status}。占用时 takeover=true 仅通知原会话，返回 202 {lease:null,status}，通知有效 1 分钟。 |
| PUT P/lease | 同下例，使用获准的代次和 X-Edit-Lease 头 | 返回续期后的状态，不改变项目内容或代次。 |
| DELETE P/lease | 同续期 | 释放返回 204，旧凭据立即失效。 |

申请前读取状态，传入刚看到的代次。tabId 为本次工作台打开时生成的 UUID。写请求均携带 CSRF 令牌。

```json
{"entry":{"rootId":"f0016e6a-02ee-48be-a32e-ad161c67dabc","relativePath":"team/dashboard"},"tabId":"33987429-4c90-4fde-b723-71310ec08b3f","generation":0}
```

租约有效期 20 秒，工作台约每 4 秒续期或查询。无用户操作时轮询带 `X-Studio-Background: 1`，不延长密码访问的空闲期限。只有原会话主动结束或租约到期后，申请方才能用新的空闲代次重新申请，并重读所选文件。不同物理入口共用同一个项目 ID 时仍按各自权限处理。只读入口返回 403 READ_ONLY；占用返回 409 LEASE_BUSY；代次、会话、标签页、入口或凭证不匹配返回 409 LEASE_LOST。断连后停止编辑，保留本地副本。

<a id="source-draft"></a>
### 挂载项目源码草稿

下列请求均携带 `X-Edit-Lease`。同一物理项目共用草稿，获准后先重读原件再恢复。只读查看始终显示原件。

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| GET P/draft | 查询参数 rootId、relativePath、tabId、generation | revision 与 snapshot；无草稿时 snapshot 为 null。 |
| POST P/draft/open | claim、baseFiles | 返回同 GET。工作台开始编辑时核对所选文件，在本次租约下固定基线。 |
| POST P/draft/comparisons | claim、expectedRevision、baseFiles | 只读。返回 comparisonId、files（path、text、diskRevision），已删除项后两字段为 null。 |
| PUT P/draft | claim（同续期请求体）、expectedRevision、snapshot、可选 resolution | 返回 revision 和 omissions（含排除行的路径列表）。在租约事务中复查修订及磁盘基线；不写盘。 |

snapshot.baseFiles 按打开顺序列出 path 和 diskRevision（原件字节的版本）；files 仅列变更文件。以开发文件第四行的端口字符串尚未闭合为例：

```json
{"baseFiles":[{"path":"compose.dev.yaml","diskRevision":"示例版本"}],"files":[{"path":"compose.dev.yaml","overlayFor":null,"lines":[0,1,2,"      - \"127.0.0.1:8081:80",4]}]}
```

按 LF 分行，保留 CR 和末尾空行。整数从 0 起引用同文件基线行；字符串限可确认安全的结构、端口、镜像等行；null 表示排除，恢复时插入 `# <omitted>`。新覆盖层用 overlayFor 指明环境，不允许引用原件行。files 为空即清除草稿。格式、路径、正文或引用不合法返回 400 INVALID_DRAFT；旧修订返回 409 REVISION_CONFLICT，基线不同返回 409 BASE_CHANGED。失败均保留旧草稿。下表描述后续保存所需扩展。

### 已实现：整批写回已有文件

手动保存先 PUT 最新草稿。snapshot 增加 scopes，例如 `[{"paths":["compose.yaml","compose.dev.yaml"],"guarded":false}]`。每项列出环境的合并顺序与保护开关，合计覆盖全部基线文件，不传变量值。缺少 scopes 的旧稿可恢复，但不能直接写盘。

`POST P/saves` 使用相同的 claim、租约和 CSRF 头。除下例的请求字段外，正文必传 claim；文件键为打开时的 f 加候选序号。baseFiles 必须与草稿修改清单逐项匹配。三类确认数组目前仅支持空数组。实例从原件和冻结草稿还原内容，独立复查 YAML 和受影响的组合。成功返回各目标的 fileId、path、state 和 diskRevision。

实例在环境求值前逐份检查待写原文。语法错误返回 422 YAML_SYNTAX_ERROR，整批不写入。`issues` 列出各错误文件的首处位置，行列从 1 开始。顶层保留第一项以兼容旧客户端。例如：

```json
{"code":"YAML_SYNTAX_ERROR","fileId":"f1","line":4,"column":9,"issues":[{"fileId":"f1","line":4,"column":9}]}
```

目标不全返回 409 MODIFICATION_SET_MISMATCH，基线变化返回 409 BASE_CHANGED。保护、风险、检查不完整或无法安全恢复时均不写入。未完成批次或重复请求返回 409 SAVE_ALREADY_EXISTS；结果不明时保留恢复依据，先核对磁盘，不自动重试。

### 明确解决磁盘冲突

草稿阶段的 BASE_CHANGED、写前的 DISK_CONFLICT 和外部删除 FILE_DELETED 均返回 409，已定位的文件附 path。新覆盖层目标已存在返回 TARGET_EXISTS，不读取同名文件内容。越界、只读、入口不可用、旧修订、失锁和内容不完整不能用确认数组放行。

比较后按新基线编码整个草稿。在 PUT 正文中同时传入例如 `"resolution":{"comparisonId":"33333333-3333-4333-8333-333333333333","decisions":[{"path":"compose.dev.yaml","choice":"merge"}]}`。变动路径逐一选择 disk、local 或 merge；删除路径只能选 delete（从组合中移除，不删文件）或 restore（以 null 版本声明预期不存在）。比较绑定会话、入口、租约、项目修订和观察到的全部版本。选择不全、仅改版本、过期比较或二次外改均不推进基线。重新检查通过后用新 requestId 提交剩余修改；恢复已删除文件使用排他创建。

### 完整文件、草稿和写盘设计

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| GET P/files | 入口、可选目录或变化游标 | 文件树或变化清单，含 fileId、path、kind、diskRevision 和异常状态；不自动返回内容。 |
| GET P/files/{fileId} | 入口及文件键 | 明确打开获准文件，返回 path、text、diskRevision。敏感变量文件仅经用户主动选择后按会话处理，不缓存、记录或纳入快照。 |
| GET P/draft | 无 | 当前安全快照、baseFiles、dirtyFiles、pending、acceptedRisks、omissions 和项目修订。 |
| PUT P/draft | expectedRevision、snapshot、baseFiles、dirtyFiles、pending、omissions、可选 retiredRiskIds | 仅存安全草稿，返回 revision 和排除提示。接受语法未完成的安全文本；校验快照结构、路径和引用。retiredRiskIds 仅撤销失效的风险确认，不能授予确认。不会写入真实文件。 |
| POST P/saves | expectedRevision、requestId、baseFiles、confirmations、risks、confirmedRiskIds | 服务器核对已冻结草稿的完整修改集、租约、保护结果、原稿完整性和磁盘版本；返回批次结果及逐文件新版本。不存在单文件保存入口。 |
| GET P/saves/{requestId} | 保存请求 ID | 返回批次状态、revision、各文件结果和可用的恢复点。网络中断先查询。 |
| POST P/file-removals | expectedRevision、逐项确认的 fileId 和 diskRevision | 限明确选择的可删配置文件，优先回收；返回结果与可恢复条目。不能递归删除项目。 |
| GET P/recycle | 无 | 本项目可恢复的条目及原相对路径。 |
| POST P/recycle/{id}/restorations | expectedRevision、确认目标 | 检查可写及路径冲突后还原，不覆盖同名文件。 |

**保存前置条件**：客户端先提交最新安全草稿，等待确认修订，再提交保存批次。现有文件必须提供上次读取的 diskRevision，新建文件显式声明预期不存在。服务端以草稿与基线核对实际改动，不接受只提交部分修改的请求。保护确认绑定到具体变更和受影响环境；尚未确认、会话值被排除导致无法忠实写回、目标失锁或外部修改均不能静默跳过。

### 保存时的两类确认

- `confirmations` 仅用于受保护差异，按变更组和受影响环境核对。未确认返回 `PROTECTION_PENDING`，即使风险已确认也不能写盘。
- `risks` 是浏览器对冻结修订和受影响环境检查后得到的全部一般错误，包含此前已确认的项。可持久化项采用[确认记录](05-database.md)的四个字段；依赖会话值的项只传随机 riskId、code、environmentId 和 `sessionOnly: true`，不传求值结果。仅缺少必需变量、警告和未验证项不列入。
- `confirmedRiskIds` 列出本次明确接受的风险标识，另含会话内仍有效的确认标识。服务端按项目匹配已存记录，标识和事实均一致才可复用。缺少确认返回 409 和待确认标识，不写盘。确认后以新 requestId 重提；修订或输入有变化则先重算。若本批错误已修复，随草稿提交 retiredRiskIds；不因其他环境未参与检查而删除其记录。整批成功后仅记入可持久化的确认。
- 三个数组均必传，无项用 `[]`。服务端独立检查待写 YAML 语法，不接受用风险确认绕过。快照结构校验只检查封装及内部引用，不以 Compose 服务引用无效为由拒存草稿。

### 示例：手动保存开发端口

1. 在可写入口取得租约，读取项目 revision 7。开发覆盖文件的键为 f0，磁盘版本 d3。把 8080 改为 8081，其他文件无变化，生产无影响。`PUT P/draft` 成功返回 revision 8，此时磁盘仍为 d3。
2. `Ctrl + S` 触发 `POST P/saves`，请求携带编辑租约和 CSRF 令牌。此例只有一份文件变动：

       {
         "expectedRevision": 8,
         "requestId": "11111111-1111-4111-8111-111111111111",
         "baseFiles": [{"fileId":"f0","path":"compose.dev.yaml","diskRevision":"d3"}],
         "confirmations": [],
         "risks": [],
         "confirmedRiskIds": []
       }

3. 成功示例（200）：

       {
         "requestId":"11111111-1111-4111-8111-111111111111",
         "state":"SAVED","revision":9,
         "results":[{"fileId":"f0","path":"compose.dev.yaml","state":"WRITTEN","diskRevision":"d4"}]
       }

4. 若外部编辑器先改了文件，则在写前返回 409。例如：

       {
         "code":"DISK_CONFLICT","currentRevision":8,
         "conflicts":[{"fileId":"f0","expected":"d3","actual":"d5"}],
         "message":"开发覆盖文件已在外部修改，草稿仍保留。"
       }

5. 取回磁盘文本，三方比较并明确选择，更新草稿和基线后建立新批次。禁止直接替换版本号自动重试。同一 requestId 只对应同一次请求，内容不同拒绝复用。中断后按批次查询 PREPARED、WRITING、SAVED、ROLLED_BACK 或 RECOVERY_REQUIRED；部分失败列出逐项结果，不返回虚假成功。

### 反例：改动后仍有端口冲突

沿用修订 8，假设只在开发文件添加注释，api 和 web 仍同时占用 8080。此前未确认过此冲突，保存请求的 `risks` 包含下列一项：

    {
      "riskId":"22222222-2222-4222-8222-222222222222",
      "code":"PORT_CONFLICT","environmentId":"dev",
      "facts":{"services":["api","web"],"hostIp":"127.0.0.1","published":8080,"protocol":"tcp"}
    }

若 `confirmedRiskIds` 为空且没有其他阻塞项，返回 409，磁盘仍为 d3：

    {
      "code":"RISK_CONFIRMATION_REQUIRED","currentRevision":8,
      "pendingRiskIds":["22222222-2222-4222-8222-222222222222"]
    }

用户选择“仍然保存”后，将上述标识放入 `confirmedRiskIds`，换用新 requestId 再提交。成功后只改镜像时，`risks` 仍含该项，`confirmedRiskIds` 可为空。若先修复再撤销，草稿提交时用 `retiredRiskIds` 注销旧标识，复发项必须使用新标识。

## 4. 历史与 Git

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| GET P/snapshots | kind、cursor、limit | 按创建时间倒序返回检查点、正式版本和恢复点摘要。 |
| POST P/snapshots | expectedRevision、kind、label、可选 versionTag、description 或 reason | 返回 id、kind、sourceRevision、createdAt，正式版本另有 versionNo。自动恢复点也可由保存流程创建。 |
| GET P/snapshots/{id} | 无 | 返回安全快照和来源，用于差异预览或局部恢复。 |
| POST P/snapshots/{id}/promotions | expectedRevision、label、说明 | 从恢复点创建正式版本。 |
| DELETE P/snapshots/{id} | expectedRevision 查询参数 | 仅可删未被恢复流程依赖的检查点或恢复点，不能改写正式历史。 |
| POST P/restorations | expectedRevision、snapshotId、label、确认信息 | 完整回退，返回新工作副本修订与新正式版本。局部恢复走普通编辑与草稿流程。 |
| GET P/git/status | 入口 | 返回仓库是否可用、当前分支和文件状态。 |
| GET P/git/history | fileId、cursor、limit | 授权文件的本地提交历史。 |
| GET P/git/files/{fileId} | 本地提交标识 | 返回授权范围内历史文本，浏览器与工作副本或另一版本比较。无远端和 Git 写操作。 |

## 5. 资源库、对话与实例备份

资源库、设置和备份属于实例。项目对话单独校验对话修订，不改配置修订，写入仍需项目编辑权。实例备份与恢复任务共用任务查询入口。

| 方法与路径 | 请求 | 返回与约束 |
|---|---|---|
| GET /templates | q、category、stack、favorite、sort | 按技术栈交集筛选；支持收藏、创建时间、更新时间、使用次数。 |
| GET /templates/{id} | 无 | 脱敏配置、预览所需元数据、说明和参数定义。 |
| POST /templates | name、category、snapshot、parameters、说明 | 从预览确认的安全快照创建实例模板。 |
| PATCH /templates/{id} | expectedRevision、favorite 或模板修改 | 更新收藏或修订，已有项目不跟随修改。 |
| GET /components | q、category | 返回内置和实例自定义组件及适用预设。 |
| POST /components | name、category、preset | 添加、复制或导入单个脱敏组件。 |
| PUT /components/{id}、DELETE /components/{id} | expectedRevision，更新另带预设 | 编辑或删除自定义组件；删除用查询参数。导出由浏览器生成文件。 |
| GET P/conversations、GET P/conversations/{id} | 列表或指定会话 | 只返回已脱敏的历史，不自动附带源码。 |
| POST P/conversations、PATCH P/conversations/{id} | title、可选脱敏消息；更新携带会话记录修订 | 新建、重命名或追加安全消息。临时对话不调用。 |
| DELETE P/conversations/{id}、DELETE P/conversations | 确认范围 | 删除单条会话或清空项目对话。 |
| GET /backups、POST /backups | 列表或手动创建 | 返回备份记录或任务 ID；定时任务使用相同数据边界。 |
| GET /backups/{id}、GET /backups/{id}/download | 任务 ID | 状态或成功生成的备份文件。 |
| POST /backups/inspections | 备份 ID 或上传的备份包 | 返回检查标识、格式兼容性、缺失映射与冲突，不切换实例。 |
| POST /backup-restorations | 检查标识、目录映射、明确确认 | 先生成恢复前备份，再恢复实例状态；不覆盖工作目录。返回可查询的任务 ID。 |

环境求值、差异、变量表、只读预览、文件包生成和基础快速修复在浏览器完成。AI 由浏览器按确认内容直连用户选择的兼容端点，不存在代发密钥、自动执行建议或向第三方同步项目数据的接口。

## 6. 异常契约

| HTTP 状态 | 代码示例 | 工作台响应 |
|---|---|---|
| 400 / 422 | INVALID_REQUEST、INVALID_SNAPSHOT | 显示字段位置和结构错误；不回显敏感正文，不判定为 Compose 写盘策略。 |
| 422 | YAML_SYNTAX_ERROR | 返回 issues（fileId、line、column，行列从 1 开始），整批未写入；修复语法后再保存。 |
| 409 | RISK_CONFIRMATION_REQUIRED | 展示 pendingRiskIds 对应的一般错误，允许返回修改或确认后重新提交。 |
| 401 / 403 | ACCESS_REQUIRED、READ_ONLY、OUTSIDE_ROOT | 提示解锁或只读原因；保留会话稿，禁止越界。 |
| 404 | NOT_FOUND | 刷新资源状态，不泄露宿主路径。 |
| 409 | REVISION_CONFLICT、DISK_CONFLICT、LEASE_LOST、PROTECTION_PENDING | 分别重新比较、检查占用或确认差异；不得强制覆盖。 |
| 413 | SIZE_LIMIT | 指出超限内容，不截断或假报成功。 |
| 5xx / 断连 | ROOT_UNAVAILABLE、RECOVERY_REQUIRED、SERVICE_UNAVAILABLE | 保留会话原稿；已提交的写操作先核对批次结果，再恢复或重试。 |
