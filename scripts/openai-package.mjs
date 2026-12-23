import {createHash} from 'node:crypto'
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceDirectory = join(root, 'openai')
const pluginPath = join(sourceDirectory, 'plugin.json')
const mcpPath = join(sourceDirectory, 'mcp.json')
const logoPath = join(root, 'assets/logo.png')
const licensePath = join(root, 'LICENSE')
const outputPath = join(root, 'dist/bloom-openai-plugin.zip')

const PLUGIN_SCHEMA =
  'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
const MCP_URL = 'https://api.usebloom.com/mcp'
const AUTH0_BASE_URL = 'https://production-usebloom.us.auth0.com'
const CHATGPT_CLIENT_ID = 'J8py09ez3QSlEKHn6xsQxgJxy2DfoAId'
const BASE_SCOPES = ['offline_access']
const SCOPES = ['bloom:mcp:read', 'bloom:mcp:write', 'bloom:mcp:edit']

const failures = []
const check = (condition, message) => {
  if (!condition) failures.push(message)
}

const parseJson = (data, path) => {
  try {
    return JSON.parse(data.toString('utf8'))
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${error.message}`)
  }
}

const isSecureUrl = value => {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.hash === ''
    )
  } catch {
    return false
  }
}

const credentialKey = key => {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
  return [
    'secret',
    'clientsecret',
    'accesstoken',
    'refreshtoken',
    'apikey',
    'password',
    'privatekey',
    'authorization',
    'testcredentials',
    'reviewerinstructions',
  ].includes(normalized)
}

const credentialValue =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:^|\s)(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{10,}|(?:^|[^A-Za-z0-9])(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA|ASCA)[A-Z0-9]{16}(?:$|[^A-Za-z0-9])|(?:^|[^A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{20,255}|sk-(?:proj-)?[A-Za-z0-9_-]{20,})(?:$|[^A-Za-z0-9])|https?:\/\/[^/\s:@]+:[^/\s@]+@/i

export const findSecretFailures = (value, path = '$', found = []) => {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      findSecretFailures(item, `${path}[${index}]`, found)
    )
    return found
  }

  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (credentialKey(key)) {
        found.push(`${path}.${key} must not be included in the public package`)
      }
      findSecretFailures(child, `${path}.${key}`, found)
    }
    return found
  }

  if (typeof value === 'string' && credentialValue.test(value)) {
    found.push(`${path} appears to contain a secret`)
  }

  return found
}

export const findPngFailures = logo => {
  const found = []
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (!logo.subarray(0, 8).equals(pngSignature)) {
    return ['assets/logo.png must be PNG']
  }
  if (logo.length > 5 * 1024 * 1024) {
    found.push('assets/logo.png must be at most 5 MiB')
  }

  let offset = 8
  let chunkIndex = 0
  let hasHeader = false
  let hasImageData = false
  let hasEnd = false

  while (offset < logo.length) {
    if (logo.length - offset < 12) {
      found.push('assets/logo.png contains an incomplete PNG chunk')
      break
    }

    const length = logo.readUInt32BE(offset)
    const typeStart = offset + 4
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    const chunkEnd = dataEnd + 4
    if (chunkEnd > logo.length) {
      found.push('assets/logo.png contains a truncated PNG chunk')
      break
    }

    const type = logo.subarray(typeStart, dataStart).toString('ascii')
    const expectedCrc = logo.readUInt32BE(dataEnd)
    const actualCrc = crc32(logo.subarray(typeStart, dataEnd))
    if (actualCrc !== expectedCrc) {
      found.push(`assets/logo.png has an invalid ${type} chunk checksum`)
    }

    if (chunkIndex === 0 && (type !== 'IHDR' || length !== 13)) {
      found.push('assets/logo.png must start with a complete IHDR chunk')
    }
    if (type === 'IHDR' && length === 13) {
      hasHeader = true
      const width = logo.readUInt32BE(dataStart)
      const height = logo.readUInt32BE(dataStart + 4)
      if (width !== height) found.push('assets/logo.png must be square')
      if (width < 48) found.push('assets/logo.png must be at least 48×48')
      if (width > 4096) found.push('assets/logo.png must be at most 4096×4096')
    }
    if (type === 'IDAT' && length > 0) hasImageData = true
    if (type === 'IEND') {
      if (length !== 0) found.push('assets/logo.png has an invalid IEND chunk')
      hasEnd = true
      if (chunkEnd !== logo.length) {
        found.push('assets/logo.png contains data after its IEND chunk')
      }
      break
    }

    offset = chunkEnd
    chunkIndex += 1
  }

  if (!hasHeader) found.push('assets/logo.png is missing its IHDR chunk')
  if (!hasImageData) found.push('assets/logo.png is missing image data')
  if (!hasEnd) found.push('assets/logo.png is missing its IEND chunk')
  return found
}

export const isValidSemver = value =>
  typeof value === 'string' &&
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(
    value
  )

const validatePlugin = (plugin, submission) => {
  check(plugin.$schema === PLUGIN_SCHEMA, 'plugin.json has the wrong $schema')
  check(plugin.name === 'bloom', 'plugin.json name must be bloom')
  check(isValidSemver(plugin.version), 'plugin.json version must be valid SemVer')
  check(
    plugin.author?.name === 'BLOOM APP LIMITED',
    'plugin.json must use the verified developer name'
  )

  const extension = plugin.extensions?.['com.openai']
  const metadata = extension?.interface
  check(Boolean(metadata), 'plugin.json is missing extensions.com.openai.interface')

  const requiredText = [
    'displayName',
    'shortDescription',
    'longDescription',
    'developerName',
    'category',
  ]
  requiredText.forEach(field => {
    check(
      typeof metadata?.[field] === 'string' && metadata[field].trim() !== '',
      `plugin.json interface.${field} is required`
    )
  })
  check(
    (metadata?.displayName?.length ?? Infinity) <= 30,
    'interface.displayName must be at most 30 characters'
  )
  check(
    (metadata?.shortDescription?.length ?? Infinity) <= 30,
    'interface.shortDescription must be at most 30 characters'
  )
  check(
    (metadata?.longDescription?.length ?? Infinity) <= 4000,
    'interface.longDescription must be at most 4000 characters'
  )

  for (const field of [
    'websiteURL',
    'supportURL',
    'privacyPolicyURL',
    'termsOfServiceURL',
  ]) {
    check(isSecureUrl(metadata?.[field]), `interface.${field} must be HTTPS`)
  }

  check(metadata?.logo === './assets/logo.png', 'interface.logo is incorrect')
  check(
    metadata?.composerIcon === './assets/logo.png',
    'interface.composerIcon is incorrect'
  )

  const positive = extension?.review?.test_cases?.positive
  const negative = extension?.review?.test_cases?.negative
  check(positive?.length === 5, 'review must contain exactly five positive cases')
  check(negative?.length === 3, 'review must contain exactly three negative cases')

  for (const [index, testCase] of (positive ?? []).entries()) {
    for (const field of [
      'description',
      'prompt',
      'tools_triggered',
      'expected_behavior',
    ]) {
      check(
        typeof testCase[field] === 'string' && testCase[field].trim() !== '',
        `positive test ${index + 1} is missing ${field}`
      )
    }
  }

  for (const [index, testCase] of (negative ?? []).entries()) {
    for (const field of ['description', 'prompt', 'expected_behavior']) {
      check(
        typeof testCase[field] === 'string' && testCase[field].trim() !== '',
        `negative test ${index + 1} is missing ${field}`
      )
    }
  }

  check(extension?.review?.commerce === false, 'review.commerce must be false')
  check(
    typeof extension?.publication?.release_notes === 'string' &&
      extension.publication.release_notes.trim() !== '',
    'publication.release_notes is required'
  )

  if (submission) {
    check(
      isSecureUrl(extension?.review?.demo_recording_url),
      'review.demo_recording_url must be a reviewer-accessible HTTPS URL'
    )
  }
}

const validateMcp = mcp => {
  check(mcp.$schema === MCP_SCHEMA, 'mcp.json has the wrong $schema')
  check(
    Object.keys(mcp.mcpServers ?? {}).length === 1,
    'mcp.json must contain exactly one server'
  )

  const server = mcp.mcpServers?.bloom
  check(server?.type === 'streamable-http', 'Bloom MCP must use streamable-http')
  check(server?.url === MCP_URL, 'Bloom MCP must use the Production URL')

  const auth = server?.extensions?.['com.openai']?.auth
  check(auth?.type === 'oauth', 'Bloom MCP must use OAuth')
  check(
    auth?.authorizationUrl === `${AUTH0_BASE_URL}/authorize`,
    'OAuth authorizationUrl is incorrect'
  )
  check(
    auth?.tokenUrl === `${AUTH0_BASE_URL}/oauth/token`,
    'OAuth tokenUrl is incorrect'
  )
  check(auth?.resource === MCP_URL, 'OAuth resource identifier is incorrect')
  check(auth?.client?.mode === 'provided', 'OAuth client mode must be provided')
  check(
    auth?.client?.clientId === CHATGPT_CLIENT_ID,
    'OAuth client ID is not the verified Production ChatGPT client'
  )
  check(
    auth?.client?.tokenEndpointAuthMethod === 'none',
    'OAuth client must be public and have no secret'
  )
  check(
    JSON.stringify(auth?.baseScopes) === JSON.stringify(BASE_SCOPES),
    'OAuth base scopes must always request offline_access'
  )
  check(
    JSON.stringify(auth?.defaultScopes) === JSON.stringify(SCOPES),
    'OAuth default scopes are incomplete or out of order'
  )
}

export const validate = ({submission = false} = {}) => {
  failures.length = 0
  const source = {
    license: readFileSync(licensePath),
    logo: readFileSync(logoPath),
    mcp: readFileSync(mcpPath),
    plugin: readFileSync(pluginPath),
  }
  const plugin = parseJson(source.plugin, pluginPath)
  const mcp = parseJson(source.mcp, mcpPath)

  failures.push(...findSecretFailures(plugin), ...findSecretFailures(mcp))
  validatePlugin(plugin, submission)
  validateMcp(mcp)
  failures.push(...findPngFailures(source.logo))
  check(source.license.length > 0, 'LICENSE must not be empty')

  if (failures.length > 0) {
    throw new Error(`OpenAI package validation failed:\n- ${failures.join('\n- ')}`)
  }

  return {
    plugin,
    mcp,
    entries: [
      {name: 'LICENSE', data: source.license},
      {name: 'assets/logo.png', data: source.logo},
      {name: 'mcp.json', data: source.mcp},
      {name: 'plugin.json', data: source.plugin},
    ],
  }
}

const crcTable = Array.from({length: 256}, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  }
  return value >>> 0
})

const crc32 = buffer => {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export const createZip = entries => {
  const localParts = []
  const centralParts = []
  let offset = 0
  const dosTime = 0
  const dosDate = (46 << 9) | (1 << 5) | 1 // 2026-01-01 00:00:00

  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const data = entry.data
    const crc = crc32(data)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(data.length, 18)
    localHeader.writeUInt32LE(data.length, 22)
    localHeader.writeUInt16LE(name.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, name, data)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(data.length, 20)
    centralHeader.writeUInt32LE(data.length, 24)
    centralHeader.writeUInt16LE(name.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(offset, 42)
    centralParts.push(centralHeader, name)

    offset += localHeader.length + name.length + data.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralDirectory, end])
}

export const writeArtifactAtomically = (destination, data) => {
  mkdirSync(dirname(destination), {recursive: true})
  const temporaryPath = `${destination}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temporaryPath, data)
    renameSync(temporaryPath, destination)
  } finally {
    rmSync(temporaryPath, {force: true})
  }
}

export const build = ({submission = false, destination = outputPath} = {}) => {
  // validate() reads each source file exactly once and returns those same
  // validated bytes, so the ZIP cannot contain a later, unchecked reread.
  const {entries} = validate({submission})
  const zip = createZip(entries)
  const sha256 = createHash('sha256').update(zip).digest('hex')
  writeArtifactAtomically(destination, zip)
  console.log(`Built ${destination}`)
  console.log(`SHA-256 ${sha256}`)
  return {destination, sha256}
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const command = process.argv[2] ?? 'validate'
  if (command === 'validate') {
    validate()
    console.log('OpenAI package is valid')
  } else if (command === 'submission') {
    validate({submission: true})
    console.log('OpenAI package source is ready for submission')
  } else if (command === 'build') {
    build()
  } else if (command === 'build-submission') {
    build({submission: true})
  } else {
    throw new Error(`Unknown command: ${command}`)
  }
}
