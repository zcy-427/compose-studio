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
- 每层先按 [Compose 插值规则](https://docs.docker.com/reference/compose-file/interpolation/)处理值，再[合并](https://docs.docker.com/reference/compose-file/merge/)。映射按键覆盖，普通序列追加；命令、入口和健康检查命令整体替换。端口按地址、容器端口、发布端口和协议匹配，挂载按容器目标匹配。长短写法统一为对象，保留原顺序。
- `evaluated` 返回当前会话的 `value`。普通变量未提供时替换为空串并报告 `VARIABLE_UNSET`。必需变量缺失时返回 `error` 和 `REQUIRED_VARIABLE_MISSING`，位置指向原引用，即使它后来被覆盖。未知标签、需要外部解析的 `include`、`extends` 或不支持的结构返回 `unverified`。非成功状态均不返回部分结果。
- 最多选择 50 份文件，原文合计不超过 5 MiB（UTF-8）。插值嵌套最多 64 层，变量替换值累计不超过 5 × 1024² 个 UTF-16 单元。超限返回 `rejected`。生效值可能含会话秘密，不能直接记录、持久化或导出。

[求值测试](tests/evaluation.test.mjs)覆盖优先级、顺序、诊断与来源。[规范化对照](tests/compose.config.mjs)仅对仓库受控样例运行 `docker compose config`，比较声明的字段，不启动服务。求值不代表已检查依赖或端口冲突。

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
