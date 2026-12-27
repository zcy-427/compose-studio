# 单文件 YAML 分析

在仓库根目录使用 Node.js 24，首次执行 `npm ci --prefix packages/compose-core`，之后执行 `npm run test:core`。已执行根目录 `npm run setup` 时可直接测试。

从本包目录调用[公开入口](src/index.ts)：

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
