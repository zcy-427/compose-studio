import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { analyzeTopology, evaluateEnvironment } from '@compose-studio/compose-core'

// Compare declared fields only. Compose adds project-specific names, default
// networks and runtime defaults, including null for absent command/entrypoint.
function projection(services) {
  return Object.fromEntries(Object.entries(services).map(([key, service]) => [key, {
    image: service.image,
    environment: service.environment,
    command: service.command ?? null,
    entrypoint: service.entrypoint ?? null,
    healthcheck: service.healthcheck,
    restart: service.restart,
    ports: service.ports?.map(({ target, host_ip, published, protocol }) =>
      ({ target, host_ip, published, protocol })),
    volumes: service.volumes?.map(({ type, source, target, read_only }) =>
      ({ type, source, target, read_only }))
  }]))
}

// Only these repository fixtures may be passed to the CLI. Never accept input paths.
const root = fileURLToPath(new URL('../../../', import.meta.url))
function compareFixture(paths, profiles = []) {
  const files = paths.map(path => ({ id: path, path, text: readFileSync(root + path, 'utf8') }))
  const result = evaluateEnvironment({ files, environment: { id: 'fixture', fileIds: paths } })
  assert.equal(result.status, 'evaluated')
  const config = execFileSync('docker', [
    'compose', '-p', 'studio-fixture', ...profiles.flatMap(p => ['--profile', p]),
    ...paths.flatMap(path => ['-f', path]), 'config', '--format', 'json', '--no-env-resolution'
  ], {
    cwd: root, encoding: 'utf8',
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ProgramFiles: process.env.ProgramFiles,
      COMPOSE_DISABLE_ENV_FILE: '1'
    }
  })
  return { result, services: JSON.parse(config).services }
}

for (const paths of [
  ['docs/examples/compose.yaml', 'docs/examples/compose.dev.yaml'],
  ['docs/examples/compose.yaml', 'docs/examples/compose.dev.fixed.yaml'],
  ['docs/examples/compose.yaml', 'docs/examples/compose.prod.yaml'],
  ['tests/fixtures/evaluation/base.yaml', 'tests/fixtures/evaluation/dev.yaml'],
  ['tests/fixtures/evaluation/dev.yaml', 'tests/fixtures/evaluation/base.yaml']
]) {
  test('Compose 规范化对照：' + paths.join(' + '), () => {
    const { result, services } = compareFixture(paths)
    assert.deepEqual(projection(result.value.services), projection(services))
  })
}

for (const profile of ['batch', 'debug']) {
  test('Compose 拓扑对照：' + profile, () => {
    const paths = ['tests/fixtures/topology/services.yaml', 'tests/fixtures/topology/overlay.yaml']
    const { result, services } = compareFixture(paths, [profile])
    const { graph, issues } = analyzeTopology(result, [profile])
    assert.deepEqual(issues, [])
    const enabled = graph.services.filter(s => s.enabled).map(s => s.name)
    assert.deepEqual(enabled.sort(), Object.keys(services).sort())
    for (const [name, service] of Object.entries(services)) {
      const active = list => list.filter(e => e.service === name && e.state === 'active')
      // Compose may keep references to optional services outside this profile.
      const targets = Object.keys(service.depends_on ?? {}).filter(t => Object.hasOwn(services, t))
      assert.deepEqual(active(graph.dependencies).map(d => d.target).sort(), targets.sort())
      assert.deepEqual(active(graph.memberships).map(m => m.network).sort(), Object.keys(service.networks).sort())
      const named = (service.volumes ?? []).filter(v => v.type === 'volume' && v.source)
      assert.deepEqual(active(graph.mounts).map(m => [m.volume, m.target, m.readOnly]),
        named.map(v => [v.source, v.target, !!v.read_only]))
    }
  })
}
