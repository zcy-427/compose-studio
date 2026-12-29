# Compose Studio 验收场景与需求追溯

[需求规格](01-requirements.md) · [交互走查](02-product-design.md) · [技术验证](03-architecture.md) · [系统](04-system-design.md) · [数据](05-database.md) · [接口](06-api.md)

<a id="instance-acceptance"></a>
## 已验收：4.1 实例与访问

2026-12-27，[实例与访问](specs/4.1-instance.md)通过验收，四项交付依次合入 `main`。各 PR 的最新提交通过本地验收及 GitHub CI。合入后的[主线复测](https://github.com/zcy-427/compose-studio/actions/runs/52054720962)通过，版本为 [d14303f](https://github.com/zcy-427/compose-studio/commit/d14303f781cbc2018a281030686a364051d01754)。

| 交付 | 实际结果 | 合入与验证 |
|---|---|---|
| [#18 本机启动](https://github.com/zcy-427/compose-studio/issues/18) | 预置镜像、禁止运行时拉取并拦截浏览器外部请求，未授权目录时显示空页。服务断连和数据库不可用可区分，恢复后可重新连接。 | [PR #68](https://github.com/zcy-427/compose-studio/pull/68) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52053264270) |
| [#19 实例访问](https://github.com/zcy-427/compose-studio/issues/19) | 本机、统一密码、反向代理入口均可用。错误密码、未授权的第二个浏览器、退出或过期的会话不能读取受限数据。 | [PR #69](https://github.com/zcy-427/compose-studio/pull/69) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52053527579) |
| [#20 目录权限](https://github.com/zcy-427/compose-studio/issues/20) | 可读的空目录与离线目录状态不同；只读挂载不会因声明读写而提权。重建后保留目录 ID。 | [PR #70](https://github.com/zcy-427/compose-studio/pull/70) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52053884729) |
| [#21 实例偏好](https://github.com/zcy-427/compose-studio/issues/21) | 保留卷重建后，新浏览器读到相同语言、主题和面板状态。缺少 CSRF 令牌或修订过期的写入被拒绝，断连时提示保存未确认。 | [PR #71](https://github.com/zcy-427/compose-studio/pull/71) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52054363912) |

复验入口：[部署与恢复](../deploy/README.md) · [实例测试](../apps/web/tests/instance.mjs) · [任务及前置](specs/README.md#group-12)。#69 合入后的一次主线复测因拉取 PostgreSQL 镜像遇到 HTTP 502 中断，[重跑通过](https://github.com/zcy-427/compose-studio/actions/runs/52053848661)。

<a id="engine-acceptance"></a>
## 已验收：4.2 配置引擎

2026-12-28，[配置引擎（#13）](specs/4.2-compose-engine.md)通过联合验收。[#22–#27](specs/README.md#group-13) 六项均已合入，基线 [ef6a2f4](https://github.com/zcy-427/compose-studio/commit/ef6a2f4026ecfc9aa84d1d14122673d6c14363a3) 的[主线复测](https://github.com/zcy-427/compose-studio/actions/runs/52135580469)通过。

**开发冲突解除，生产生效配置不变。** [联合测试](../packages/compose-core/tests/acceptance.test.mjs)先返回开发环境的一条 `127.0.0.1:8080/tcp` 冲突：web 位于[基础文件](examples/compose.yaml#L5) 5:9，api 位于[开发覆盖](examples/compose.dev.yaml#L4) 4:9。沿 api 的位置找到发布端口，预览改为 8081，容器端口仍为 80，候选全文与[修复样例](examples/compose.dev.fixed.yaml)一致。新一轮开发检查完成时，生产仍在检查；此时提交旧生产结果被拒绝。最新结果与全检一致，生产 api 不发布端口，重启策略仍为 `unless-stopped`。

| 子任务 | 联合复核结果 | 合入与验证 |
|---|---|---|
| [#22 原文与位置](../packages/compose-core/tests/source.test.mjs) | 中文、注释、引号、锚点、扩展和不同换行逐字保留。多文档不截取首段，未知标签和超限输入分开处理。 | [PR #74](https://github.com/zcy-427/compose-studio/pull/74) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52086555872) |
| [#23 环境求值](../packages/compose-core/tests/evaluation.test.mjs) | 核对覆盖次序、命令与挂载合并、变量优先级、空值、继承及相同生效值的不同绑定。 | [PR #75](https://github.com/zcy-427/compose-studio/pull/75) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52088561476) |
| [#24 拓扑](../packages/compose-core/tests/topology.test.mjs) | web 依赖 api，api 挂载 data；共同入网不增加依赖。切换 profiles 后能区分未启用服务、缺失引用与环路。 | [PR #76](https://github.com/zcy-427/compose-studio/pull/76) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52090562234) |
| [#25 端口](../packages/compose-core/tests/ports.test.mjs) | 不同协议、发布端口或仅容器端口相同不误报；地址或变量不明确时保留未验证。 | [PR #77](https://github.com/zcy-427/compose-studio/pull/77) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52092534090) |
| [#26 修改预览](../packages/compose-core/tests/preview.test.mjs) | 旧文本、共享别名、多来源未选定及意外追加或合并映射均不交付候选稿。 | [PR #78](https://github.com/zcy-427/compose-studio/pull/78) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52132780168) |
| [#27 增量诊断](../packages/compose-core/tests/diagnostics.test.mjs) | 共享输入优先检查当前环境。旧修订、旧环境、旧变量代次的回复不覆盖新诊断；求值失败保留原稿，不能沿用旧结果回写。 | [PR #79](https://github.com/zcy-427/compose-studio/pull/79) · [CI](https://github.com/zcy-427/compose-studio/actions/runs/52135126908) |

### 正确性样本与复验

在仓库根目录按[验收说明](../deploy/README.md#verification)执行 `npm run verify`。本地使用 Node.js 24.13.0、Docker Compose 5.1.0，加入联合用例后通过 100 项引擎测试、27 项 Compose 对照（20 项编辑前后对照、5 项多文件对照、2 项拓扑对照）及隔离部署与 Playwright 实例回归。#26 合入后曾有一次实例恢复超时，[同一提交重试通过](https://github.com/zcy-427/compose-studio/actions/runs/52133266841)。

[V01–V20](../packages/compose-core/tests/engine-cases.mjs) 逐项列出输入、目标字段、旧值与新值。20/20 组原文逐字往返，20/20 组候选全文和生效字段变化符合预期，编辑前后均无误报。仅将固定输入和人工指定的修改结果送入 [Compose 规范化对照](../packages/compose-core/tests/compose.config.mjs)，40 份配置的声明字段与生效拓扑均相符；不启动样例服务。

[E01–E10](../packages/compose-core/tests/acceptance.test.mjs) 每组预置一个错误及其位置，标记在分析前移除。实际各报一条预期错误，无额外错误、无漏报。文件、行列和 UTF-16 起始偏移匹配 14/14 处。下表为各自 `compose.yaml` 的行:列，从 1 开始，主位置在前。

| 样本 | 实测诊断 | 位置 |
|---|---|---|
| E01 短写端口争用 | PORT_CONFLICT | 2:31、3:31 |
| E02 缺少服务 | MISSING_SERVICE | 2:36 |
| E03 必需依赖未启用 | INACTIVE_DEPENDENCY | 2:36、3:35 |
| E04 未声明网络 | MISSING_NETWORK | 2:34 |
| E05 未声明命名卷 | MISSING_VOLUME | 2:33 |
| E06 依赖闭环 | DEPENDENCY_CYCLE | 3:36、2:36 |
| E07 必需变量缺失 | REQUIRED_VARIABLE_MISSING | 3:19 |
| E08 缺失闭引号 | YAML_SYNTAX_ERROR | 4:12 |
| E09 重复键 | YAML_SYNTAX_ERROR | 4:5 |
| E10 长短写法端口争用 | PORT_CONFLICT | 2:31、8:20 |

<a id="editor-acceptance"></a>
## 4.3 图文工作台联合验收

[本批任务](specs/README.md#group-14)从临时项目导入走到下载和重开。使用[三文件样例](examples/compose.yaml)复核：从同一条冲突定位到基础文件 5:9 和开发覆盖 4:9，预览将 api 的宿主端口从 8080 改为 8081。确认、撤销、重做后，生产环境两次下载的生效配置逐字节相同。源文件 ZIP 中只有开发覆盖改变，全文匹配[修复样例](examples/compose.dev.fixed.yaml)；重新导入后画布显示 `8081:80`。

| 联合场景 | 实测结果 | 交付 |
|---|---|---|
| 导入与图文定位 | 空白、内置示例、单文件和自选组合可打开。语法错误保留过期图，修正后重新联动。 | [#81](https://github.com/zcy-427/compose-studio/pull/81)、[#82](https://github.com/zcy-427/compose-studio/pull/82) |
| 属性与编辑历史 | 首次新增覆盖可一步撤销。编辑共享文件不重定向；键盘与拖放都能创建服务。 | [#83](https://github.com/zcy-427/compose-studio/pull/83)、[#84](https://github.com/zcy-427/compose-studio/pull/84) |
| 连线与布局 | 检查依赖、网络和挂载。切换 profiles 保留坐标，局部重排不移动锁定节点或选区外的卷。 | [#85](https://github.com/zcy-427/compose-studio/pull/85)、[#90](https://github.com/zcy-427/compose-studio/pull/90) |
| 重构与保护 | 复制组内依赖，按安全子集批量应用。放弃生产差异后保留开发独立修改。 | [#91](https://github.com/zcy-427/compose-studio/pull/91)、[#92](https://github.com/zcy-427/compose-studio/pull/92) |
| 变量与诊断 | 重导入显示 8080、手改 8081、新值 8082。英文深色窄屏用键盘定位到冲突源文，断连恢复后可撤销。 | [#93](https://github.com/zcy-427/compose-studio/pull/93)、[#94](https://github.com/zcy-427/compose-studio/pull/94) |
| 导出与重开 | 未确认保护差异阻止外发。缺必需值不生成生效稿。项目包还原组合、未分配项、profiles、保护、检查设置、移动后的坐标和节点锁定；变量值为空，测试凭据和宿主目录不随包交付。 | [#95](https://github.com/zcy-427/compose-studio/pull/95)、[#39](https://github.com/zcy-427/compose-studio/issues/39) |

[正式工作台测试](../apps/web/tests/temporary.mjs)还核对了越界路径、同名目标、无效文件及节点引用和新版本清单：拒绝后仍能编辑原稿，再用原包正常打开。[脱敏测试](../packages/compose-core/tests/exchange.test.mjs)覆盖命令参数、插值键名和路径替换。复验在仓库根目录运行 `npm run verify`。本批只编辑工作副本，不写回挂载目录。

## 1. 先验证一条完整路径

下文涉及工作台交互、挂载和写盘的项目编辑场景尚未执行。只用临时目录、虚构变量、隔离的测试实例与受控样例，不在用户的项目上做故障注入。

用[基础](examples/compose.yaml)、[开发](examples/compose.dev.yaml)和[生产](examples/compose.prod.yaml)三份输入，分别走临时导入和挂载目录两种入口。[预期修复结果](examples/compose.dev.fixed.yaml)只做对照，不参与发现或导出。

| 检查时点 | 可观察结果 |
|---|---|
| 第一次加载 | 基础文件被复用，两份覆盖不叠加。开发有一条冲突和两个源位置。生产 api 不发布端口，重启策略为 unless-stopped。 |
| 将开发 api 的 8080 改为 8081 | 图、属性、代码联动，冲突消失；撤销重现，重做解除。生产与打开时比较为零差异。 |
| 草稿已保存 | 在挂载副本中直接查看开发文件，仍为 8080。切换设备并接管后可恢复未写回的 8081，不恢复会话中的密钥。 |
| 临时项目导出 | 源文件再导入，开发文件与预期修复文本一致，另两份原文不变。项目包额外恢复布局及组合。上传来源从未被写入。 |
| 挂载项目保存 | 明确保存后重新读取真实文件，只有开发文件发生预期变化。工作目录没有 Studio 数据库或项目包清单，不发生部署。 |

## 2. 两条最容易混淆的边界

**批量编辑可以选子集，项目保存不能选子集。** 选中 10 个服务，若 7 个可直接改、2 个涉及共享变量、1 个无法安全回写，可确认只把 7 个写进工作副本。此后另改一份关联文件，按 `Ctrl + S` 应保存该项目全部已修改文件。若任一文件写前检查失败，不得悄悄只写其余文件。

**放弃受保护变更不等于重载整个项目。** 共享数据库镜像由 16 改为 17，开发专用端口从 8080 改为 8081。放弃前一项后镜像恢复 16，开发端口仍为 8081。若后续端口引用的是刚新增的共享服务，应提示依赖而非自动删除两项。

## 3. 访谈决定与回归条件

编号沿用需求访谈汇总。同一事项前后决定不一致时，以后续决定为准。

| 访谈编号 | 对应需求 | 应补充的验收场景 |
|---|---|---|
| 01–04 | F01、F03、F05 | 单文件直开；多文件确认顺序及未分配文件。首次新增覆盖与修改一次撤销；手写共享文件不被重定向。 |
| 05–08 | F05 | 环境改名保留保护，关闭须确认。注释不触发确认；变量缺失导致影响未知时可先看源文再决定。 |
| 09–11 | F01、F05 | 无法解析仍可警告后导出安全源文，不能生成不可靠生效配置。明文凭据转换前预览，取消转换时保留会话原稿。 |
| 12–16 | F05 | 环境特定值优先，空值不等于继承。批量恢复遇同名文件不猜测。变量原为 8080、会话改 8081、重导入 8082 时人工处理；复制清单排除敏感值。 |
| 17–20 | F02、F03 | 改名更新明确依赖，不把 db-data 一起改名；删除服务保留共享卷。禁止新建环，允许查看旧环；健康检查预设须确认。 |
| 21–23、29 | F02 | 同时加入两个网络的服务可定位；网络不代表调用。全挂载视图和未启用服务可切换。新增节点、切换视图均不移动锁定节点。 |
| 24–28 | F02、F03 | 代码改镜像后拖动节点，撤销先还原位置；跨环境先提示。复制子图内部连线指向副本；批量操作失败不遗留半组编辑。 |
| 30–35 | F04 | 变更共享文件后先显示当前环境诊断，其他环境未完成不判正常。多个引用失效可按共同原因聚合并回看全部位置；安全警告不可忽略，快速修复后复检。 |
| 36–41 | F06 | 变量引用与固定值相同时仅来源和原文有差异。重命名候选可解除；跨环境同步缺少 Redis 和卷时先展示递归依赖；不复制实际数据。 |
| 42–43、46–48 | F07、F10 | 草稿异常恢复，普通保存不产正式版本。局部恢复不改其他资源，完整回退追加历史；检查跨时间窗口清理不会删除手动记录。存储与锁以 81–82 为准。 |
| 53–56、58 | F08 | 模板只建新项目，参数可延后填写，失败不增使用次数。自定义组件去除原项目硬依赖，可跨项目复用。无外网可检索内置资源。 |
| 59–65 | F09 | 关闭 AI 后基础编辑可用。确认前不发送；仅发送用户选择的脱敏上下文。停止、请求失败、提案过期、输出非法或拒绝均不修改项目；临时对话不保存。 |
| 74–78 | F01、F03、F10 | 离线部署实例可使用核心工具。识别嵌套目录和非标准文件，关联 SQL、脚本等只作文本；不自动读取变量文件。 |
| 79–81 | F10 | 未获准访问不能列项目。只读入口不能借可写别名保存。两设备竞争、异常断开、旧租约迟到、接管后旧请求均不能产生双写。 |
| 82–83 | F07、F12 | 新设备可见布局、偏好、脱敏历史，不能读上一个会话的变量或密钥。恢复备份先核对兼容性和目录授权；离线目录不丢项目，真实配置不被恢复覆盖。 |
| 84–87 | F10 | 干净文件外部变动自动刷新，脏文件三方比较；删除与修改冲突要用户决定。移除不删文件，回收不碰数据。Git 只读。全部脏文件一次保存，失败列出逐项结果。 |

<a id="save-cases"></a>
### 项目保存（88–93）

在可写挂载副本上分别构造下列场景。每次同时检查草稿、磁盘原文、诊断与[保存接口](06-api.md)的结果。

| 访谈编号 | 对应需求 | 操作与预期 |
|---|---|---|
| 88 | F04、F10 | 分别制造明确端口冲突、无效服务引用。取消风险确认时磁盘不变；确认后写入全部修改，错误仍显示。漏交所需确认返回 409 RISK_CONFIRMATION_REQUIRED。 |
| 89 | F03、F10 | 删去端口字符串的闭引号，安全草稿可恢复，上次有效图标记为过期，不能写盘。直接提交保存请求也返回 422 YAML_SYNTAX_ERROR 并定位；修复后可重试。 |
| 90 | F04、F05 | 在无其他错误的普通环境中引用 `${DB_PASSWORD:?required}`，不提供值。无风险弹窗，磁盘逐字保留表达式，缺值错误仍在，不能导出生效配置。 |
| 91 | F10 | 修改基础、开发和生产三份文件，只有生产 YAML 语法错误。在开发标签页保存，三份磁盘文件均不变。修复并完成必要确认后一次写入三份。 |
| 92 | F05、F10 | 受保护环境出现新冲突。仅确认差异、仅确认风险均不能写盘；两项完成后可保存。若仅缺变量且影响未知，只需检查原文并确认差异。 |
| 93 | F04、F10 | 确认 8080 冲突并保存。只改镜像或插入注释不再弹窗；新增无效引用只问新增项。双方改为同时占用 8081 时重新确认；修复后复检，再撤销修复，即使中间没保存也须重新确认。 |

**组合反例**：缺变量与明确冲突并存时只确认冲突；再加入语法错误则整批阻止。已确认的风险不能绕过失锁、只读、原稿不完整或磁盘冲突。取消或写入失败不新增确认，重试时仍需处理该风险。受保护环境中，已确认的错误未变但镜像有变化，仍须确认新的差异。

### 旧决定如何处理

- 44–45、49–52、57、66–73：不再设计云项目、账号隔离、分享链接、公开审核和平台后台。用项目包交付、实例访问边界和自托管设置替代。题 73 的管理员初始化方案未采纳。
- 42、43、56、62：保留多项目、单编辑者、自定义组件与脱敏历史的使用能力，持久化和锁的范围按 81–82 升至整个实例。只读或获准编辑取决于入口和租约，不建立个人空间。
- 46、53、87：模板不能替换已有项目，不设置对应恢复点。保存快捷键统一作用于整个项目，不保留旧版单文件语义。

## 4. 恢复与隐私反例

- 在准备写第二份文件时模拟失败。若第一份仍为本批次的版本，尝试安全回退；若外部已再次修改第一份，不得覆盖，并显示需人工恢复的文件。断连重试前能按 requestId 查结果。
- 模拟新备份生成失败、旧格式不兼容、恢复中断和同名目标已存在。不得先删除唯一可用副本、清空当前工作目录或复活旧租约。
- 使用虚构标记分别放入变量文件、内联凭据、AI 密钥和对话。检查草稿、历史、模板、导出、备份、日志和模型上下文。切换设备后要求重新提供敏感值，不把缺失值展示为验证通过。

检查入口及量化目标见[需求规格第 4 节](01-requirements.md)。原型只验证已覆盖的交互，不能替代文件系统、数据库、浏览器和部署联合验收。
