# Compose Studio API 契约

第二阶段评审稿 · [数据字典](05-database.md) · [快照结构](04-system-design.md) · [需求编号](01-requirements.md)

## 1. 约定

前缀 /api/v1，JSON 字段用 lowerCamelCase。路径中的 {id} 为当前资源 UUID。浏览器与服务端同源，使用服务端会话；写请求校验 CSRF 令牌，登录和退出后重新获取。请求日志不记录敏感正文、令牌、密码或分享链接。下表为设计契约，尚未部署。

- 成功：读取和更新返回 200，创建返回 201，退出、删除和撤销返回 204。单个资源直接返回对象，列表返回 {items,nextCursor}。列表参数 cursor、limit（默认 20，上限 100），按更新时间和 ID 稳定分页。
- 项目详情为 {id,name,revision,snapshot,updatedAt}，snapshot 见系统设计。项目列表只含摘要。版本号 versionNo 用于展示，versionId 用于引用，revision 用于防止覆盖。
- 对当前项目或模板的修改带 expectedRevision。删除使用查询参数，其他操作使用 JSON 正文。未登录 401，角色不足 403，非本人私有资源或无效分享统一 404。
- 建议初始限制：每个项目最多 50 份源文件，单文件 1 MiB，原文合计 5 MiB，按 UTF-8 计。超限返回 413，不截断内容。无效 YAML 允许本地保存，云端保存需通过结构校验；语法正确但存在端口冲突的项目允许保存及建立诊断样例。

## 2. 端点清单

### 身份与偏好

| 方法与路径 | 请求 | 返回与权限 |
|---|---|---|
| GET /session | 无 | 当前用户摘要或 null、csrfToken；游客可用 |
| POST /users | email、password、displayName | 创建账号，默认 USER，不接受角色参数 |
| POST /session | email、password | 登录，返回用户摘要和新令牌 |
| DELETE /session | 无 | 会话失效 |
| PATCH /me | displayName、locale、theme 中至少一项 | 更新本人偏好，不含 AI 密钥 |

### 项目与版本（本人）

| 方法与路径 | 请求 | 结果 |
|---|---|---|
| GET /projects | q、cursor、limit | 只列当前用户项目 |
| POST /projects | name、snapshot | 新建云项目；本地转云、模板复制均使用此入口 |
| GET /projects/{id} | 无 | 返回完整工作副本 |
| PUT /projects/{id} | expectedRevision、name、snapshot | 原子保存整个工作副本，返回新详情 |
| POST /projects/{id}/copies | name、expectedRevision | 复制当前已保存内容，不复制版本、分享或权限 |
| DELETE /projects/{id} | expectedRevision | 按数据库删除规则清理 |
| GET /projects/{id}/versions | cursor、limit | 按 versionNo 倒序列出摘要 |
| POST /projects/{id}/versions | expectedRevision、label | 从已保存工作副本创建版本 |
| GET /projects/{id}/versions/{versionId} | 无 | 版本及快照，客户端本地比较 |
| POST /projects/{id}/restorations | expectedRevision、versionId、label | 返回 {project,version}，旧版本仍可读 |

### 分享与模板

| 方法与路径 | 请求 | 结果 |
|---|---|---|
| POST /projects/{id}/shares | versionId、snapshot | 校验所有权和脱敏副本，返回 {id,token}，令牌仅此一次返回 |
| GET /projects/{id}/shares | 无 | 本人查看版本、创建时间和撤销状态，不含令牌 |
| POST /share-access | token | 匿名读取返回脱敏快照，不设置登录态；令牌放在前端链接片段中，不进 URL 查询参数 |
| DELETE /shares/{id} | 无 | 本人撤销 |
| GET /templates | scope=public 或 mine、q、cursor、limit | 默认公开列表；mine 需登录 |
| GET /templates/{id} | 无 | 已公开或本人副本；只读 |
| POST /templates | name、snapshot、可选 sourceVersionId、previousId | 本人创建私有副本；不接受直接发布 |
| PUT /templates/{id} | expectedRevision、name、snapshot | 仅本人私有或已驳回副本；已发布内容另建副本 |
| POST /templates/{id}/submissions | expectedRevision | 本人送审，返回新状态 |
| GET /components | category、q | 返回启用组件及中英文标签，游客可用 |

### 管理员

| 方法与路径 | 请求 | 结果 |
|---|---|---|
| GET /admin/users | q、status、cursor、limit | 账号摘要，不含项目内容 |
| PATCH /admin/users/{id} | status | 启用或停用 |
| GET /admin/templates | status、cursor、limit | 审核队列与已发布条目 |
| GET /admin/templates/{id} | 无 | 仅已提交副本和审核历史，不读取关联私有版本 |
| POST /admin/templates/{id}/reviews | expectedRevision、decision、reason | 审核或下架；驳回、下架必填原因 |
| GET /admin/components | q、cursor、limit | 含停用项 |
| POST /admin/components | slug、labels、category、preset | 新建组件 |
| PUT /admin/components/{id} | expectedRevision、labels、category、preset、enabled | 修改或停用 |
| GET /admin/statistics | 无 | 用户、项目数量与各模板状态计数 |

## 3. 走查契约：编辑开发端口后保存

1. GET /projects/{id} 得到 revision 7。用户修改开发覆盖文件，客户端只变更对应文本。预览上传内容，PUT 提交 expectedRevision 7、项目名和完整快照。
2. 成功返回 revision 8。若另一窗口已保存，返回 HTTP 409，示例：

       {
         "code": "PROJECT_REVISION_CONFLICT",
         "message": "云端已有更新，当前草稿仍保留。",
         "currentRevision": 8
       }

3. 客户端取回云端详情并在本地比较，用户选择另存副本或合并后重新提交。禁止直接换成新修订号自动重试。
4. 建立版本请求示例：POST /projects/{id}/versions，正文如下。创建成功返回 id、versionNo、sourceRevision、label、createdAt。

       {"expectedRevision":8,"label":"开发端口改为 8081"}

5. 在独立只读预览确认分享内容后，以版本 ID 和脱敏快照建立分享。匿名访问只能获得该副本，不返回所有者邮箱、私有文件路径或历史。

## 4. 错误与本地能力边界

| 状态 | 代码示例 | 客户端行为 |
|---|---|---|
| 400 / 422 | INVALID_REQUEST / INVALID_SNAPSHOT | 结构错误返回字段路径，定位到对应文件或表单；不回显敏感内容 |
| 401 / 403 | LOGIN_REQUIRED / FORBIDDEN | 保留本地草稿，分别提示登录或权限不足 |
| 404 | NOT_FOUND | 链接失效或资源不可访问，不透露所有者 |
| 409 | PROJECT_REVISION_CONFLICT / REVIEW_CONFLICT | 取回最新状态供比较，不自动覆盖 |
| 413 / 429 | SIZE_LIMIT / RATE_LIMIT | 显示限制或重试时间，允许本地下载 |
| 5xx / 断网 | SERVICE_UNAVAILABLE | 保留编辑状态；创建操作结果不明时先查询，避免重复创建 |

F01–F06 的文件读写、布局、检查、比较与环境求值均在本地完成。F07–F08 通过项目、版本、模板和分享接口实现。F09 默认由浏览器按用户确认的内容直连兼容端点；目标需允许浏览器跨域访问，不能直连时说明原因，不静默转发。生成、解释、诊断、辅助修改均不直接写云项目。F10 使用管理接口；F11 的语言和主题支持本地切换，登录后可保存偏好。

## 5. 实施验收顺序

先跑本地多环境案例，再验证云端保存与双窗口冲突。随后检查跨账号访问、撤销分享与模板审核，最后验证 AI 关闭、请求失败、提案过期三种情况均不修改现有内容。接口自动化测试应使用临时账号与虚构配置。

