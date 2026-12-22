import {
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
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
const SCOPES = ['bloom:mcp:read', 'bloom:mcp:write', 'bloom:mcp:edit']

const failures = []
const check = (condition, message) => {
  if (!condition) failures.push(message)
}

const parseJson = path => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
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

const scanForSecrets = (value, path = '$') => {
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanForSecrets(item, `${path}[${index}]`))
    return
  }

  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      check(
        !/^(client_?secret|access_?token|refresh_?token|api_?key|password|test_credentials|reviewer_instructions)$/i.test(
          key
        ),
        `${path}.${key} must not be included in the public package`
      )
      scanForSecrets(child, `${path}.${key}`)
    }
    return
  }

  if (typeof value === 'string') {
    check(
      !/-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:^|[^a-z])sk-[A-Za-z0-9_-]{20,}/.test(
        value
      ),
      `${path} appears to contain a secret`
    )
  }
}

const validateLogo = () => {
  const logo = readFileSync(logoPath)
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  check(logo.subarray(0, 8).equals(pngSignature), 'assets/logo.png must be PNG')
  check(logo.length <= 5 * 1024 * 1024, 'assets/logo.png must be at most 5 MiB')

  if (logo.length >= 24 && logo.subarray(0, 8).equals(pngSignature)) {
    const width = logo.readUInt32BE(16)
    const height = logo.readUInt32BE(20)
    check(width === height, 'assets/logo.png must be square')
    check(width >= 48, 'assets/logo.png must be at least 48×48')
    check(width <= 4096, 'assets/logo.png must be at most 4096×4096')
  }
}

const validatePlugin = (plugin, submission) => {
  check(plugin.$schema === PLUGIN_SCHEMA, 'plugin.json has the wrong $schema')
  check(plugin.name === 'bloom', 'plugin.json name must be bloom')
  check(
    /^\d+\.\d+\.\d+$/.test(plugin.version),
    'plugin.json version must be semantic'
  )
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
    JSON.stringify(auth?.baseScopes) === JSON.stringify(SCOPES),
    'OAuth scopes are incomplete or out of order'
  )
}

const validate = ({submission = false} = {}) => {
  failures.length = 0
  const plugin = parseJson(pluginPath)
  const mcp = parseJson(mcpPath)

  scanForSecrets(plugin)
  scanForSecrets(mcp)
  validatePlugin(plugin, submission)
  validateMcp(mcp)
  validateLogo()
  check(statSync(licensePath).size > 0, 'LICENSE must not be empty')

  if (failures.length > 0) {
    throw new Error(`OpenAI package validation failed:\n- ${failures.join('\n- ')}`)
  }

  return {plugin, mcp}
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

const createZip = entries => {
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

const build = () => {
  validate()
  const entries = [
    {name: 'LICENSE', data: readFileSync(licensePath)},
    {name: 'assets/logo.png', data: readFileSync(logoPath)},
    {name: 'mcp.json', data: readFileSync(mcpPath)},
    {name: 'plugin.json', data: readFileSync(pluginPath)},
  ]

  rmSync(dirname(outputPath), {recursive: true, force: true})
  mkdirSync(dirname(outputPath), {recursive: true})
  writeFileSync(outputPath, createZip(entries))
  console.log(`Built ${outputPath}`)
}

const command = process.argv[2] ?? 'validate'
if (command === 'validate') {
  validate()
  console.log('OpenAI package is valid')
} else if (command === 'submission') {
  validate({submission: true})
  console.log('OpenAI package is ready for submission')
} else if (command === 'build') {
  build()
} else {
  throw new Error(`Unknown command: ${command}`)
}
