import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { evaluateEnvironment } from '@compose-studio/compose-core'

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
for (const paths of [
  ['docs/examples/compose.yaml', 'docs/examples/compose.dev.yaml'],
  ['docs/examples/compose.yaml', 'docs/examples/compose.prod.yaml'],
  ['tests/fixtures/evaluation/base.yaml', 'tests/fixtures/evaluation/dev.yaml'],
  ['tests/fixtures/evaluation/dev.yaml', 'tests/fixtures/evaluation/base.yaml']
]) {
  test('Compose 规范化对照：' + paths.join(' + '), () => {
    const files = paths.map(path => ({ id: path, path, text: readFileSync(root + path, 'utf8') }))
    const result = evaluateEnvironment({ files, environment: { id: 'fixture', fileIds: paths } })
    assert.equal(result.status, 'evaluated')
    const config = execFileSync('docker', [
      'compose', '-p', 'studio-fixture', ...paths.flatMap(path => ['-f', path]),
      'config', '--format', 'json', '--no-env-resolution'
    ], {
      cwd: root, encoding: 'utf8',
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ProgramFiles: process.env.ProgramFiles,
        COMPOSE_DISABLE_ENV_FILE: '1'
      }
    })
    assert.deepEqual(projection(result.value.services), projection(JSON.parse(config).services))
  })
}
