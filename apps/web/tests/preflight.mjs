import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const web = fileURLToPath(new URL('../', import.meta.url))

// Compiler messages can quote arbitrary source literals. Only keep locations
// in the repository and a short description from a known diagnostic code.
const reasons = {
  2304: '找不到名称', 2307: '找不到模块或类型声明', 2322: '赋值类型不兼容',
  2339: '类型上不存在该属性', 2345: '参数类型不兼容', 2554: '参数数量不匹配',
  2769: '没有匹配的重载', 7006: '参数隐式为 any', 1005: '缺少语法标记'
}

export function diagnostics({ stdout, stderr }) {
  const messages = new Set()
  for (const line of [stdout, stderr].join('\n').replaceAll('\\', '/').split(/\r?\n/)) {
    const match = line.match(/(?:^|\s|\/)(?:apps\/web\/)?((?:src|packages\/compose-core\/src)\/[\w./-]+\.tsx?)\((\d+),(\d+)\): error TS(\d+):/)
    if (!match) continue
    const [, file, row, column, code] = match
    if (file.includes('..')) continue
    const path = file.startsWith('src/') ? 'apps/web/' + file : file
    messages.add(path + ':' + row + ':' + column + ' TS' + code + ' ' + (reasons[code] ?? '请在本地查看编译器详情'))
    if (messages.size === 8) break
  }
  return [...messages].join('\n')
}

export function preflight(run = spawnSync) {
  const engine = run('docker', ['version', '--format', '{{.Server.Os}}'], { encoding: 'utf8', timeout: 15000 })
  if (engine.error || engine.status !== 0 || engine.stdout.trim() !== 'linux') {
    throw Error('Docker 引擎不可用。请启动 Docker、切到 Linux 容器并检查 docker version 的 Server 后重试。')
  }
  const types = run(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false'],
    { cwd: web, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
  if (types.status !== 0 || types.error) {
    const detail = diagnostics(types)
    throw Error('前端类型检查失败。' + (detail ? '\n' + detail :
      '请检查 npm run setup 是否完成，并在 apps/web 执行 npm exec --no -- tsc --noEmit。'))
  }
}

export function verifyInputs() {
  preflight()
  console.log('Docker engine and web typecheck OK')
  for (const [stage, args] of [
    ['preflight tests', ['--test', 'apps/web/tests/preflight.test.mjs', 'apps/web/tests/failure.test.mjs']],
    ['compose-core', [process.env.npm_execpath, 'run', 'test:core']],
    ['Compose comparison', ['--test', 'packages/compose-core/tests/compose.config.mjs']]
  ]) {
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
    if (result.status !== 0 || result.error) throw Error(stage + ' failed')
  }
}
