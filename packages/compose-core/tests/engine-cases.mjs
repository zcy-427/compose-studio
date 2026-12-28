// Fixed inputs only. Each expected edit replaces the first marked literal in
// the hand-written YAML, independently of the engine's offsets and merge rules.
const published = ['ports', 0, 'published']
const image = ['image']
const restart = ['restart']
const api = fields => 'services:\n  api:\n    image: nginx:alpine\n    ' + fields + '\n'
const pair = other => api('ports: ["127.0.0.1:8080:80"]') +
  '  web:\n    image: nginx:alpine\n    ports: [' + other + ']\n'

function fixture(name, text, path, before, value, profiles = []) {
  return {
    name, text, path: ['services', 'api', ...path], before, value, profiles,
    expected: text.replace(String(before), String(value))
  }
}

export const valid = [
  fixture('V01 中文注释与锚点继承',
    '# 开发 🧪\nx-base: &base\n  image: nginx:alpine\n\nservices:\n  api:\n    <<: *base\n    ports: ["127.0.0.1:8080:80"] # 保留\n',
    published, '8080', '8081'),
  fixture('V02 单引号和 CRLF', "services:\r\n  api:\r\n    image: 'nginx:alpine'\r\n", image, 'nginx:alpine', 'nginx:stable'),
  fixture('V03 双引号且无末尾换行', 'services: {api: {image: "nginx:alpine"}}', image, 'nginx:alpine', 'nginx:stable'),
  fixture('V04 不同宿主地址', pair('"127.0.0.2:8080:80"'), published, '8080', '8082'),
  fixture('V05 不同发布端口', pair('"127.0.0.1:8081:80"'), published, '8080', '8082'),
  fixture('V06 不同协议', pair('"127.0.0.1:8080:80/udp"'), published, '8080', '8081'),
  fixture('V07 仅容器端口相同', pair('80'), published, '8080', '8081'),
  fixture('V08 长写端口', api('ports: [{host_ip: 127.0.0.1, target: 80, published: "8080"}]'), published, '8080', '9090'),
  fixture('V09 UDP 短写和不同位数', api("ports: ['127.0.0.1:5353:53/udp']"), published, '5353', '10535'),
  fixture('V10 有效服务依赖', api('depends_on: [db]') + '  db: {image: postgres:17}\n', image, 'nginx:alpine', 'nginx:stable'),
  fixture('V11 双网络成员', api('networks: [front, back]\n    restart: always') + 'networks: {front: {}, back: {}}\n',
    restart, 'always', 'unless-stopped'),
  fixture('V12 只读命名卷', api('volumes: ["data:/data:ro"]') + 'volumes: {data: {}}\n', image, 'nginx:alpine', 'nginx:stable'),
  fixture('V13 有序命令参数', api('command: [run, alpha, beta]'), ['command', 1], 'alpha', 'gamma'),
  fixture('V14 自定义入口', api('entrypoint: ["/bin/sh", "-c"]'), ['entrypoint', 0], '/bin/sh', '/bin/ash'),
  fixture('V15 健康检查次数', api('healthcheck: {test: ["CMD", "true"], retries: 3}'), ['healthcheck', 'retries'], 3, 5),
  fixture('V16 显式空值', api('environment: {EMPTY: "", MODE: debug}'), ['environment', 'MODE'], 'debug', 'release'),
  fixture('V17 缺值使用默认值', api('environment: {MODE: "${STUDIO_TEST_MODE:-dev}"}\n    restart: always'),
    restart, 'always', 'unless-stopped'),
  fixture('V18 启用指定 profile', api('profiles: [debug]'), image, 'nginx:alpine', 'nginx:stable', ['debug']),
  fixture('V19 隔离网络', api('network_mode: none\n    restart: always'), restart, 'always', 'unless-stopped'),
  fixture('V20 中文环境值', api('environment: {TITLE: "示例甲"} # 注释'), ['environment', 'TITLE'], '示例甲', '示例乙')
]
