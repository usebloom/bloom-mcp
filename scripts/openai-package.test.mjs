import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import test from 'node:test'
import {
  build,
  findPngFailures,
  findSecretFailures,
  isValidSemver,
  validate,
  writeArtifactAtomically,
} from './openai-package.mjs'

test('requires complete SemVer without coercion or leading zeroes', () => {
  assert.equal(isValidSemver('1.0.0'), true)
  assert.equal(isValidSemver('1.2.3-beta.1+build.4'), true)
  assert.equal(isValidSemver(['1.0.0']), false)
  assert.equal(isValidSemver('01.0.0'), false)
  assert.equal(isValidSemver('1.0'), false)
  assert.equal(isValidSemver('1.0.0-01'), false)
})

test('rejects credential keys without blocking OAuth metadata keys', () => {
  const failures = findSecretFailures({
    clientSecret: 'value',
    'client-secret': 'value',
    secret: 'value',
    private_key: 'value',
    Authorization: 'value',
    tokenUrl: 'https://example.com/oauth/token',
    authorizationUrl: 'https://example.com/authorize',
    tokenEndpointAuthMethod: 'none',
  })

  assert.equal(failures.length, 5)
})

test('rejects common credential value formats', () => {
  const failures = findSecretFailures({
    bearer: 'Bearer abcdefghijklmnopqrstuvwxyz',
    basic: 'Basic dXNlcjpwYXNzd29yZA==',
    aws: 'AKIAIOSFODNN7EXAMPLE',
    github: `ghp_${'a'.repeat(36)}`,
    openai: `sk-proj-${'a'.repeat(24)}`,
    credentialUrl: 'https://user:password@example.com/path',
  })

  assert.equal(failures.length, 6)
})

test('rejects a PNG signature without complete image data', () => {
  const signatureOnly = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const failures = findPngFailures(signatureOnly)

  assert.ok(failures.includes('assets/logo.png is missing image data'))
  assert.ok(failures.includes('assets/logo.png is missing its IEND chunk'))
})

test('accepts the packaged Bloom logo', () => {
  const logo = readFileSync(resolve('assets/logo.png'))
  assert.deepEqual(findPngFailures(logo), [])
})

test('validates the current package source', () => {
  assert.doesNotThrow(() => validate())
})

test('atomically replaces only the requested artifact', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bloom-openai-atomic-'))
  const destination = join(directory, 'plugin.zip')
  const sibling = join(directory, 'keep.txt')

  try {
    writeFileSync(destination, 'old')
    writeFileSync(sibling, 'keep')
    writeArtifactAtomically(destination, Buffer.from('new'))

    assert.equal(readFileSync(destination, 'utf8'), 'new')
    assert.equal(readFileSync(sibling, 'utf8'), 'keep')
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})

test('builds identical artifacts from the exact validated bytes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'bloom-openai-build-'))
  const destination = join(directory, 'bloom-openai-plugin.zip')
  const sibling = join(directory, 'keep.txt')

  try {
    writeFileSync(sibling, 'keep')
    const first = build({destination})
    const firstBytes = readFileSync(destination)
    const second = build({destination})

    assert.equal(first.sha256, second.sha256)
    assert.deepEqual(firstBytes, readFileSync(destination))
    assert.equal(readFileSync(sibling, 'utf8'), 'keep')
  } finally {
    rmSync(directory, {recursive: true, force: true})
  }
})
