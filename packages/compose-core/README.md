# Compose 配置引擎

在仓库根目录使用 Node.js 24，首次执行 `npm ci --prefix packages/compose-core`，之后执行 `npm run test:core`。已执行根目录 `npm run setup` 时可直接测试。

## 按环境求值

从本包目录调用[公开入口](src/index.ts)。每次只选择一个环境，按 `fileIds` 从左到右合并。不在列表中的文件不参与求值。

```ts
import { evaluateEnvironment } from '@compose-studio/compose-core'

const result = evaluateEnvironment({
  files: [
    { id: 'base', path: 'compose.yaml', text: 'services: {api: {image: "demo:stable"}}' },
    { id: 'dev', path: 'compose.dev.yaml', text: 'services: {api: {image: "demo:$TAG"}}' }
  ],
  environment: { id: 'dev', fileIds: ['base', 'dev'], variables: { manual: { TAG: 'stable' } } },
  common: { file: { TAG: 'shared' } },
  localRevision: 7,
  variableGeneration: 2
})
const image = result.sources.find(s => s.pathSegments.at(-1) === 'image')
```

两层镜像都是 `demo:stable`，但 `image.chain` 依次指向基础文件的常量和开发文件的变量引用。每一层的 `ref` 保留原文件路径段、修订和位置，`bindings` 标明变量名、作用域、输入方式、值状态和引用区间。别名途径见 `via`。列表合并后按新下标查 `sources`，再用 `ref.pathSegments` 找原下标。

- 变量查找顺序：环境手动值 → 环境文件值 → 公共手动值 → 公共文件值。`file` 是调用方已提供的值，不是文件路径。环境 `manual` 中的 `null` 表示跳过该环境的文件值，直接继承公共范围；空字符串是已提供的值。容器 `environment` 与 `env_file` 不作为插值来源。
- 每层先按 [Compose 插值规则](https://docs.docker.com/reference/compose-file/interpolation/)处理值，再[合并](https://docs.docker.com/reference/compose-file/merge/)。映射按键覆盖，普通序列追加；命令、入口和健康检查命令整体替换。端口按地址、容器端口、发布端口和协议匹配，挂载按容器目标匹配。长短写法统一为对象，保留原顺序。端口匹配字段有未解析变量（`binding.unresolved`）时，单独保留插值后的条目，不用它覆盖已知映射。
- `evaluated` 返回当前会话的 `value`。普通变量未提供时替换为空串并报告 `VARIABLE_UNSET`。必需变量缺失时返回 `error` 和 `REQUIRED_VARIABLE_MISSING`，位置指向原引用，即使它后来被覆盖。未知标签、需要外部解析的 `include`、`extends` 或不支持的结构返回 `unverified`。非成功状态均不返回部分结果。
- 最多选择 50 份文件，原文合计不超过 5 MiB（UTF-8）。插值嵌套最多 64 层，变量替换值累计不超过 5 × 1024² 个 UTF-16 单元。超限返回 `rejected`。生效值可能含会话秘密，不能直接记录、持久化或导出。

[求值测试](tests/evaluation.test.mjs)覆盖优先级、顺序、诊断与来源。[规范化对照](tests/compose.config.mjs)仅对仓库受控样例运行 `docker compose config`，比较声明的字段，不启动服务。求值不代表已检查依赖或端口冲突。

## 切换 profiles，检查依赖

将同一份求值结果交给 `analyzeTopology`，无需重新读文件。下面的 `web` 需要 `api`，但只有启用 `dev` 后这条依赖才生效。

```ts
import { analyzeTopology, evaluateEnvironment } from '@compose-studio/compose-core'

const text = 'services: {web: {depends_on: [api]}, api: {profiles: [dev]}}'
const result = evaluateEnvironment({
  files: [{ id: 'base', path: 'compose.yaml', text }],
  environment: { id: 'local', fileIds: ['base'] }
})
const off = analyzeTopology(result)          // INACTIVE_DEPENDENCY
const on = analyzeTopology(result, ['dev']) // web → api
```

不声明 profiles 的服务始终启用。其他服务命中任一所选 profile 即启用，`['*']` 启用全部。按 [Compose 的 profiles 规则](https://docs.docker.com/reference/compose-file/profiles/)，引用不会自动启用目标。未启用的服务保留在 `graph.services`，其 `enabled` 为 `false`。

| 集合 | 表示的关系 |
|---|---|
| `graph.dependencies` | [启动依赖](https://docs.docker.com/compose/how-tos/startup-order/)，区分 `depends_on`、`links`、`volumes_from` 和 `network_mode: service:…`。保留条件、是否必要及重启选项。 |
| `graph.memberships` | 服务所加入的网络。无显式网络或网络模式时标记隐式 `default`。共同入网不产生依赖。 |
| `graph.mounts` | 服务到命名卷的挂载、容器目标和读写方式。目录绑定与匿名卷仍可在求值结果中查看。 |

只取 `state === 'active'` 即可显示生效关系。其余状态分别表示来源未启用（`source-inactive`）、目标服务未启用（`target-inactive`）或目标不存在（`missing`）。仅检查已启用服务的引用；可选依赖缺失不报必要依赖错误。

求值失败时 `graph` 为 `null`。拓扑有错时保留节点和边，按 `issues` 中的 `ref` 与 `related` 定位主位置和关联位置。长写法指向引用键名（来源中的 `keyRef`）。`DEPENDENCY_CYCLE` 给出首尾相同的 `cycle` 路径；可确定双方没有共同网络时，`NO_SHARED_NETWORK` 只提示风险，不断言运行时一定无法通信。见[拓扑测试](tests/topology.test.mjs)。

## 预览关系变更

`inspectMounts(evaluation)` 保留命名卷、绑定、匿名卷和 tmpfs 的来源区间与权限。相同服务的重复容器目标标记为 `duplicate`。绑定源只代表路径文字，未检查宿主机。

```ts
import { previewRelation } from '@compose-studio/compose-core'

const candidate = previewRelation(project, {
  action: 'add', kind: 'dependency', service: 'web', name: 'api',
  condition: 'service_started', required: true, restart: false,
  file: { id: 'dev', path: 'compose.dev.yaml' }
})
```

`kind` 为 `dependency`、`network` 或 `mount`。网络和命名卷用 `declare` 独立声明，服务关系使用 `add`、`update` 或 `remove`。挂载按 `path` 指定容器目标，修改和解除时用 `previous` 标识原目标。共享文件须显式传 `shared: true`。新建关系按全部 profiles 检查环，已有环不会被自动改写。

引擎从选定原文件读取关系集合，不用合并结果重写文件。逐环境核对预期变化后返回 `{ file, range, affected }`。遇到不安全的别名、变量、关系内注释或无法解除的继承关系时返回 `undefined`，调用方保留原文。见[关系测试](tests/relations.test.mjs)。

## 定位宿主端口冲突

把同一环境的求值结果和所选 profiles 传给 `analyzePorts`。端口**合并**要区分容器端口，**冲突检查**只比较不同启用服务的宿主地址、发布端口和协议。

```ts
import { analyzePorts, evaluateEnvironment } from '@compose-studio/compose-core'

const text = `services:
  web: {ports: ["127.0.0.1:8080:80"]}
  api: {profiles: [dev], ports: ["127.0.0.1:8080:3000"]}`
const result = evaluateEnvironment({
  files: [{ id: 'base', path: 'compose.yaml', text }],
  environment: { id: 'local', fileIds: ['base'] }
})
const off = analyzePorts(result)          // clear
const on = analyzePorts(result, ['dev']) // conflict
const conflict = on.issues.find(i => i.code === 'PORT_CONFLICT')
const locations = conflict ? [conflict.ref, ...conflict.related] : []
```

- `conflict`：每个冲突端点只报一条 `PORT_CONFLICT`。`facts` 包含 `services`、`hostIp`、`published` 和 `protocol`。每个位置都带服务名，指向生效的短写条目或长写的 `published` 值。涉及变量时标记 `sessionOnly: true`，不要记录、持久化或外发求值事实。
- `unverified`：没有明确冲突，但地址省略或为通配地址、发布端口为区间、变量未确定等情况仍需核实。按 `PORT_UNVERIFIED.reason` 和 `ref` 查看原因与原文；若另有明确冲突，这些未验证项也会保留。求值失败时返回原求值诊断。
- `clear`：当前配置未发现冲突。仅声明容器端口不占用指定宿主端口。引擎不探测宿主机实际占用。

[端口测试](tests/ports.test.mjs)中，开发环境的两个位置分别指向[基础文件](../../docs/examples/compose.yaml#L5)和[开发覆盖](../../docs/examples/compose.dev.yaml#L4)。换成[修复覆盖](../../docs/examples/compose.dev.fixed.yaml#L4)或[生产覆盖](../../docs/examples/compose.prod.yaml)后冲突消失。

## 跨环境增量诊断

每个编辑会话创建一个 `createDiagnostics()`。首次检查全部环境，当前环境排在最前。下面先得到开发环境的端口冲突，此时生产还在检查，整体仍是 `pending`。

```ts
import { createDiagnostics, runDiagnosticJob } from '@compose-studio/compose-core'

const checks = createDiagnostics()
const project = {
  files: [
    { id: 'base', path: 'compose.yaml', text: 'services: {web: {ports: ["127.0.0.1:8080:80"]}}' },
    { id: 'dev', path: 'compose.dev.yaml', text: 'services: {api: {ports: ["127.0.0.1:8080:80"]}}' }
  ],
  environments: [{ id: 'prod', fileIds: ['base'] }, { id: 'dev', fileIds: ['base', 'dev'] }],
  environmentId: 'dev', localRevision: 1, variableGeneration: 0
}
const first = checks.start(project)
const dev = checks.accept(runDiagnosticJob(first.job!))!
const all = checks.accept(runDiagnosticJob(dev.job!))!
// dev.snapshot：dev 为 error，prod 为 pending；all.snapshot：prod 为 clear，整体为 error
```

输入改变即调用 `start`，不用等上一轮结束。环境 ID 须唯一，`environmentId` 必须在列表中。每个环境可设置 `profiles` 和 `variables`；公共变量放在 `common`。手动全检传 `checks.start(project, { full: true })`。

1. 展示返回的 `snapshot`。若有 `job`，交给 Worker 调用 `runDiagnosticJob(job)`，一次只派发一个环境。
2. 将回复传给 `checks.accept`。返回 `undefined` 表示迟到、重复或不匹配，不更新界面，也不取代当前任务。否则展示新快照，继续处理其中的 `job`，直到没有任务。
3. 离开项目调用 `checks.clear()` 释放输入与缓存，并使未返回的任务失效。任务含原文和显式变量，诊断可能含会话事实，均不记录或持久化。

增量检查只复用文件顺序、原文、profiles 及实际变量绑定均未变的已验证结果。变量在合并前跟踪，后层覆盖不会抹掉前层的缺值诊断。未完成和未验证的环境会重新检查。

快照按 `pending`、`unverified`、`error`、`warning`、`clear` 的优先级汇总，各环境的 `issues` 保留实际严重程度与位置。求值失败时返回 `unverified`，保留原始错误，不提供旧图或回写依据。修改仍须走下方预览。见[增量与全检对照测试](tests/diagnostics.test.mjs)。

## 预览一次局部修改

将开发环境的 `api` 发布端口改为 8081。传入项目的**全部环境**，从当前求值结果中选生效字段，从原文件截取预期文本（短写端口包含整段映射和引号）。

```ts
import { evaluateEnvironment, previewEdit } from '@compose-studio/compose-core'

const files = [
  { id: 'base', path: 'compose.yaml', text: 'services: {api: {image: demo}}' },
  { id: 'dev', path: 'compose.dev.yaml', text: 'services: {api: {ports: ["127.0.0.1:8080:80"]}}' }
]
const environments = [{ id: 'dev', fileIds: ['base', 'dev'] }, { id: 'prod', fileIds: ['base'] }]
const project = { files, environments, environmentId: 'dev', localRevision: 7, variableGeneration: 2 }
const dev = evaluateEnvironment({ ...project, environment: environments[0] })
const field = dev.sources.find(s =>
  JSON.stringify(s.pathSegments) === '["services","api","ports",0,"published"]')
if (field) {
  const { fileId, start, end } = field.chain[0].ref
  const expectedText = files.find(f => f.id === fileId)!.text.slice(start, end)
  const preview = previewEdit(project, { field, expectedText, value: 8081 })
  if (preview.status === 'ready') preview.file.text // 仅开发覆盖变为 "127.0.0.1:8081:80"
}
```

`ready` 返回候选文件和单处 `edit`，不修改输入或写盘。引擎重新求值每个使用该文件的环境，核对字段、来源与变量绑定。`impacts` 分别列出文件是否变化（`fileChanged`）和生效值变化路径（`changedPaths`）。生产不使用开发文件，结果为 `false` 和 `[]`。候选稿只供当前会话使用，修订或变量代次变化后须重新预览。

`blocked` 不返回候选稿。按 `action` 处理：

- `refresh`：来源、修订、区间或旧文本已变，按最新原文重新选择。
- `choose-source`：多来源时从 `sources` 选定 `source`，同时更新预期文本。默认只改当前环境；只有用户选择修改共享文件后才传 `scope: 'shared'`。
- `edit-code`：只支持可直接替换的单行标量和长短写法的数字发布端口。共享别名、变量表达式、无法核实的环境或超出预期的变化须转代码编辑。即使已选来源，若会追加或合并端口映射也会拒绝。见[预览测试](tests/preview.test.mjs)。

若共享镜像需要单独覆盖，调用 `previewImageOverride(project, edit, { id, path })`。只接受单一直接来源的 `services.<服务>.image`。目标须为当前环境的独占末层，或由调用方确认名称并分配新 ID 的新文件。成功返回候选 `file` 及新值的 `ref`，调用方负责原子地加入新文件与环境关联。无法验证仅镜像变化时返回 `undefined`，保留原稿。不能用此方法追加端口来模拟替换。

## 服务与运行属性

从当前工作副本生成候选文件。以下操作只在开发层添加一个服务，不修改输入：

```ts
import { previewService } from '@compose-studio/compose-core'

const result = previewService(project, {
  name: 'worker', field: 'create', value: 'demo:v1',
  target: { id: 'dev', path: 'compose.dev.yaml' }
})
```

`field` 可选 `create`、`rename`、`image`、`addPort`（如 `8123:80`）、`context`、`dockerfile`、`restart`、`healthcheck`（命令或 JSON 命令数组）、`interval`、`timeout`、`retries`、`cpus`、`mem_limit`、`profiles`（逗号分隔）。直接修改已有宿主机端口仍用 `previewEdit`。

调用方确认写入目标，只有明确选择共享文件时传 `shared: true`。引擎按原文区间插入或替换，逐环境核对预期变化。成功返回 `{ file, range, affected }`，分别为候选文件、新定位区间、受影响环境 ID。新文件由调用方与当前环境一并关联。重名、输入无效或不能无损写入时返回 `undefined`，不产生部分结果。见[往返测试](tests/service.test.mjs)。

## 单文件 YAML 分析

```ts
import { analyzeSource } from '@compose-studio/compose-core'

const file = { id: 'dev', path: 'compose.dev.yaml', text: 'services: {api: {image: "nginx"}}\n' }
const result = analyzeSource(file, 7)
const image = result.references.find(ref => ref.pathSegments.at(-1) === 'image')
if (image) result.file.text.slice(image.start, image.end) // '"nginx"'
```

第二个参数是本地修订号，默认 0。所有结果都保留文件标识、相对路径、完整原文和修订号。原文只供当前会话使用，不要记录或持久化整个结果。

| `status` | 使用方式 |
|---|---|
| `parsed` | 可按 `references` 定位文档中的值。仅表示 YAML 已解析，不代表 Compose 配置有效。 |
| `syntax-error` | 从 `issues[0]` 读取 `YAML_SYNTAX_ERROR` 和位置。缺少闭引号时定位到起始引号。 |
| `unverified` | 多文档、未知标签、未定义别名、复杂键、空文档或解析警告。多文档不返回首段索引。 |
| `rejected` | 超出限制或遇到循环别名。分别返回 `YAML_SIZE_LIMIT`、`YAML_DEPTH_LIMIT` 或 `YAML_ALIAS_LIMIT`。 |

只有 `parsed` 返回索引。路径中的字符串表示键，数字表示从 0 开始的序号。别名定位到引用本身，不展开成目标的字段。区间 `[start, end)` 和诊断 `offset` 按原文 UTF-16 从 0 计；行、列从 1 计。标量区间包含引号，不含行尾注释。

单文件最多 1 MiB（UTF-8），从根节点到值最多 128 层，整份文档最多 100 次别名引用（计入传递展开）。分析只读取传入文本，不加载外部文件、插值或执行配置。见[受控夹具](../../tests/fixtures/yaml/annotated.yaml)和[接口测试](tests/source.test.mjs)。
