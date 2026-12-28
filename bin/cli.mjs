#!/usr/bin/env node
/**
 * `npx deepseek-harness-intelligent-ui <install|uninstall|doctor>` — a thin,
 * build-free wrapper over `dsh plugin --profile <p> add|remove`.
 *
 * It checks the environment first (Node, dsh on PATH and its version against
 * SUPPORTED_DSH_RANGE, pnpm), then lets DSH's own plugin manager do the work.
 * Nothing here is needed at runtime; DSH loads `src/plugin.js` and `client/`.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, release } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { MIN_NODE_VERSION, SUPPORTED_DSH_RANGE, minNodeVersionForDsh, nodeRangeForDsh } from '../src/compat.js'
import { DEFAULTS as INTELLIGENT_UI_DEFAULTS } from '../src/config.js'
import { assertNoSecrets, findLeaks, redact } from '../src/redact.js'
import { RESOURCE_MODE } from '../src/resource-mode.js'

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))

export const USAGE = `Usage: npx ${pkg.name} <command> [options]

Commands:
  install      install this plugin into a DSH profile (default)
  uninstall    remove it from the profile
  doctor       check Node, dsh, pnpm and the profile without changing anything
  diagnose     export a redacted diagnostic JSON bundle for bug reports

Options:
  --profile <name>   DSH profile (default: web)
  --dsh <bin>        dsh executable (default: $DSH_BIN or dsh on PATH)
  --spec <spec>      what to install (default: ${pkg.name}@${pkg.version})
  --out <file>       write diagnose JSON output to a file
  --json             print raw JSON (default for diagnose)
  --dry-run          print the dsh command instead of running it
  -h, --help         show this help
  -v, --version      print the plugin version`

/** @param {string[]} argv */
export function parseArgs(argv) {
  const opts = { command: 'install', profile: 'web', dsh: undefined, spec: undefined, out: undefined, json: false, dryRun: false, help: false, version: false }
  const rest = [...argv]
  let commandSeen = false
  while (rest.length) {
    const a = rest.shift()
    const value = () => {
      const v = rest.shift()
      if (v === undefined || v.startsWith('-')) throw new UsageError(`${a} needs a value`)
      return v
    }
    if (a === '-h' || a === '--help') opts.help = true
    else if (a === '-v' || a === '--version') opts.version = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--json') opts.json = true
    else if (a === '--profile') opts.profile = value()
    else if (a === '--dsh') opts.dsh = value()
    else if (a === '--spec') opts.spec = value()
    else if (a === '--out') opts.out = value()
    else if (a.startsWith('--') && a.includes('=')) rest.unshift(a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1))
    else if (!a.startsWith('-') && !commandSeen) {
      if (!['install', 'uninstall', 'remove', 'doctor', 'diagnose'].includes(a)) throw new UsageError(`unknown command "${a}"`)
      opts.command = a === 'remove' ? 'uninstall' : a
      commandSeen = true
    } else throw new UsageError(`unknown argument "${a}"`)
  }
  if (!/^[\w.-]+$/.test(opts.profile)) throw new UsageError(`invalid profile name "${opts.profile}"`)
  return opts
}

export class UsageError extends Error {}

/** Leading semver in `dsh --version` output, which commander prints bare. */
export function parseVersionOutput(text) {
  const m = /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/.exec(String(text))
  return m ? m[0] : null
}

/** Same rule DSH applies at install time: prereleases participate in ranges. */
export function isSupportedDsh(version) {
  return semver.valid(version) !== null && semver.satisfies(version, SUPPORTED_DSH_RANGE, { includePrerelease: true })
}

/**
 * Check whether `version` satisfies the minimum Node.js version or semver range.
 * Uses strict semver parsing so prereleases (e.g. `24.22.3-rc.1`) and malformed
 * strings (e.g. `garbage24.22.3`, `26.14`) are never silently coerced into passes.
 * @param {string} version
 * @param {string} [requirement]
 */
export function isSupportedNode(version, requirement = MIN_NODE_VERSION) {
  if (typeof version !== 'string') return false
  if (typeof requirement !== 'string' || !requirement.trim()) return false
  const v = semver.valid(version.trim())
  if (!v) return false
  const req = requirement.trim()
  if (semver.valid(req)) return semver.gte(v, req)
  return semver.validRange(req) !== null && semver.satisfies(v, req)
}

/** `$DSH_HOME/profiles/<profile>`, defaulting DSH_HOME to `~/.dsh` like dsh-home-paths. */
export function profileDir(profile, env = process.env) {
  const raw = env.DSH_HOME?.trim()
  const home = !raw ? path.join(homedir(), '.dsh')
    : raw === '~' ? homedir()
    : raw.startsWith('~/') || raw.startsWith('~\\') ? path.join(homedir(), raw.slice(2))
    : path.resolve(raw)
  return path.join(home, 'profiles', profile)
}

/** Pre-0.2 package name; its bundle row has the same id, so both cannot be installed. */
export const LEGACY_NAME = 'dsh-intelligent-ui'

/** The spec the profile's package.json records for a package (default: this plugin), or null. */
export function installedSpec(dir, name = pkg.name) {
  try {
    const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    return manifest.dependencies?.[name] ?? null
  } catch {
    return null
  }
}

/**
 * Run a command and capture its output. `.cmd` shims (dsh, pnpm on Windows)
 * only start through a shell; arguments here are fixed or validated above.
 */
export function defaultRun(cmd, args, { inherit = false, env = process.env } = {}) {
  const win = process.platform === 'win32'
  const r = spawnSync(win ? shellLine(cmd, args) : cmd, win ? [] : args, {
    shell: win,
    stdio: inherit ? 'inherit' : 'pipe',
    encoding: 'utf8',
    env,
  })
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error }
}

/** One cmd.exe command line; quotes anything outside a conservative safe set. */
export function shellLine(cmd, args) {
  const quote = (raw) => {
    const s = String(raw)
    if (/[\r\n\0]/.test(s)) throw new Error('shellLine: arguments cannot contain CR, LF, or NUL characters')
    if (/^[\w@+:./\\-]+$/.test(s)) return s
    const escaped = s
      .replace(/(\\+)(?=["%]|$)/g, '$1$1')
      .replace(/"/g, '""')
      .replace(/%/g, '"^%"')
    return `"${escaped}"`
  }
  return [cmd, ...args].map(quote).join(' ')
}

/**
 * Inspect the environment. Every problem carries the fix a user can apply.
 * @returns {{ ok: boolean, dshVersion: string|null, dir: string, installed: string|null, lines: string[] }}
 */
export function doctor(opts, { run = defaultRun, env = process.env, nodeVersion = process.versions.node } = {}) {
  const lines = []
  let ok = true
  const good = msg => lines.push(`  ok    ${msg}`)
  const bad = (msg, fix) => { ok = false; lines.push(`  FAIL  ${msg}`, `        → ${fix}`) }
  const warn = (msg, fix) => lines.push(`  warn  ${msg}`, ...(fix ? [`        → ${fix}`] : []))

  const isUninstall = opts.command === 'uninstall'
  const dsh = dshBin(opts, env)
  const v = run(dsh, ['--version'], { env })
  const dshVersion = v.status === 0 ? parseVersionOutput(v.stdout) : null
  const minNode = minNodeVersionForDsh(dshVersion)
  const nodeRange = nodeRangeForDsh(dshVersion)

  if (isSupportedNode(nodeVersion, nodeRange)) good(`Node.js ${nodeVersion}`)
  else {
    const parsed = typeof nodeVersion === 'string' ? semver.valid(nodeVersion.trim()) : null
    const dshSuffix = dshVersion && minNode !== MIN_NODE_VERSION ? ` (required by dsh ${dshVersion})` : ''
    const hasCustomRange = nodeRange !== `>=${minNode}`
    const fix = isUninstall
      ? `proceeding with removal anyway; if \`dsh\` fails, switch to Node.js ${hasCustomRange ? `matching ${nodeRange}` : `${minNode} or newer`} and retry`
      : hasCustomRange
        ? `install Node.js matching ${nodeRange} (https://nodejs.org)`
        : `install Node.js ${minNode} or newer (https://nodejs.org)`
    const reportNode = isUninstall ? warn : bad
    if (parsed === null) {
      reportNode(`invalid Node.js version "${nodeVersion}"${dshSuffix}`, fix)
    } else if (semver.lt(parsed, minNode)) {
      reportNode(`Node.js ${nodeVersion} is older than ${minNode}${dshSuffix}`, fix)
    } else {
      reportNode(`Node.js ${nodeVersion} does not satisfy ${nodeRange}${dshSuffix}`, fix)
    }
  }

  if (!dshVersion) {
    bad(`could not run "${dsh} --version"`, 'install DeepSeek Harness: npm install -g @deepseek-ai/dsh (or pass --dsh <path>)')
  } else if (isSupportedDsh(dshVersion)) {
    good(`dsh ${dshVersion} (supported: ${SUPPORTED_DSH_RANGE})`)
  } else if (isUninstall) {
    warn(`dsh ${dshVersion} is outside the supported range ${SUPPORTED_DSH_RANGE}`,
      'proceeding with removal anyway')
  } else {
    bad(`dsh ${dshVersion} is outside the supported range ${SUPPORTED_DSH_RANGE}`,
      `upgrade DSH (npm install -g @deepseek-ai/dsh@latest) or install a plugin release that supports ${dshVersion}; `
      + `\`dsh plugin --profile ${opts.profile} allow-version ${pkg.name}@${pkg.version} --dsh-version ${dshVersion} --accept-risk\` overrides the check at your own risk`)
  }

  const p = run('pnpm', ['--version'], { env })
  if (p.status === 0) good(`pnpm ${String(p.stdout).trim()}`)
  else bad('pnpm was not found (DSH installs plugins with pnpm)', 'run `corepack enable` (bundled with Node.js) or `npm install -g pnpm`')

  const dir = profileDir(opts.profile, env)
  const installed = installedSpec(dir)
  if (!existsSync(dir)) warn(`profile "${opts.profile}" does not exist yet at ${dir}`, 'it is created on first install')
  else if (installed) good(`profile "${opts.profile}" has ${pkg.name} (${installed})`)
  else good(`profile "${opts.profile}" at ${dir}`)
  const legacy = installedSpec(dir, LEGACY_NAME)
  if (legacy && opts.command !== 'uninstall') {
    bad(`profile "${opts.profile}" still has the pre-0.2 package ${LEGACY_NAME} (${legacy}); both insert the "intelligent-ui" row`,
      `remove it first: dsh plugin --profile ${opts.profile} remove ${LEGACY_NAME}`)
  }

  return { ok, dshVersion, dir, installed, lines }
}

function dshBin(opts, env) {
  return opts.dsh || env.DSH_BIN?.trim() || 'dsh'
}

/** Normalize local paths, Windows drive/UNC paths, `.tgz` files, and `file:` specs to forward-slash `file:` specs. */
export function normalizeInstallSpec(spec, { platform = process.platform } = {}) {
  if (typeof spec !== 'string' || !spec) return spec
  if (/^file:/i.test(spec)) return `file:${spec.slice(5).replace(/\\/g, '/')}`
  if (/^[A-Za-z]:[\\/]/.test(spec)) return `file:${path.win32.normalize(spec).replace(/\\/g, '/')}`
  if (/^[A-Za-z][A-Za-z0-9+.-]+:/.test(spec)) return spec
  if (/^\\\\[^\\/]+[\\/][^\\/]+/.test(spec) || (platform === 'win32' && /^\/\/[^\\/]+[\\/][^\\/]+/.test(spec))) {
    return `file:${path.win32.normalize(spec).replace(/\\/g, '/')}`
  }
  if (/\.tgz$/i.test(spec) || /^(?:\.\.?[\\/]|\/)/.test(spec) || existsSync(spec)) {
    const resolved = platform !== 'win32' && spec.startsWith('/')
      ? path.posix.resolve(spec)
      : path.resolve(spec.replace(/\\/g, '/'))
    return `file:${resolved.replace(/\\/g, '/')}`
  }
  return spec
}

/** The dsh invocation for a command, without running it. */
export function planCommand(opts, env = process.env) {
  const dsh = dshBin(opts, env)
  if (opts.command === 'install') {
    const spec = opts.spec ? normalizeInstallSpec(opts.spec) : `${pkg.name}@${pkg.version}`
    return [dsh, ['plugin', '--profile', opts.profile, 'add', spec]]
  }
  if (opts.command === 'uninstall') return [dsh, ['plugin', '--profile', opts.profile, 'remove', pkg.name]]
  return null
}

const SAFE_DIST_TAG_RE = /^(?:latest|next|alpha|beta|rc|canary|stable|experimental)$/i
const SAFE_WORKSPACE_SPEC_RE = /^workspace:(?:\*|\^|~|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/
const SAFE_NPM_ALIAS_RE = /^npm:(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+@(?:[~^]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|latest|next|alpha|beta|rc|canary)$/i
const SAFE_SEMVER_CHARS_RE = /^[0-9A-Za-z^~<>=.*|\s-]+$/
const SAFE_IDENTIFIER_RE = /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]{1,100}$/
const SAFE_YAML_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function sanitizeIdentifier(value) {
  if (typeof value !== 'string') return '[redacted]'
  if (FORBIDDEN_KEYS.has(value) || !SAFE_IDENTIFIER_RE.test(value)) return '[redacted]'
  if (findLeaks(value).length > 0) return '[redacted]'
  return value
}

function sanitizeYamlKey(key) {
  if (typeof key !== 'string') return '[redacted]'
  if (FORBIDDEN_KEYS.has(key) || !SAFE_YAML_KEY_RE.test(key)) return '[redacted]'
  if (findLeaks(key).length > 0) return '[redacted]'
  return key
}

/**
 * Sanitize a single package.json dependency specifier via an allowlist.
 * Keeps safe registry version specifiers; replaces URLs, local paths, and other
 * non-registry specifiers with safe placeholders.
 * @param {unknown} spec
 * @returns {string}
 */
export function sanitizeDependencySpec(spec) {
  if (typeof spec !== 'string') return '[non-string-spec]'
  const trimmed = spec.trim()
  if (!trimmed) return '[empty-spec]'
  if (
    SAFE_DIST_TAG_RE.test(trimmed) ||
    SAFE_WORKSPACE_SPEC_RE.test(trimmed) ||
    SAFE_NPM_ALIAS_RE.test(trimmed) ||
    (SAFE_SEMVER_CHARS_RE.test(trimmed) && (semver.valid(trimmed) !== null || semver.validRange(trimmed) !== null))
  ) {
    return trimmed
  }
  if (/:\/\//.test(trimmed)) return '[redacted-url]'
  if (/^(?:file|link|portal):/i.test(trimmed) || /^(?:\.\.?[\\/]|[\\/]|~[\\/]|[A-Za-z]:[\\/])/.test(trimmed)) {
    return '[local-path]'
  }
  return '[non-registry-spec]'
}

/**
 * Allowlist-serialize a profile's package.json `dependencies` map.
 * @param {unknown} deps
 * @returns {Record<string, string> | null}
 */
export function sanitizeDependencies(deps) {
  if (!deps || typeof deps !== 'object' || Array.isArray(deps)) return null
  const out = {}
  for (const [name, spec] of Object.entries(deps)) {
    const key = FORBIDDEN_KEYS.has(String(name)) ? '[redacted]' : String(name)
    out[key] = sanitizeDependencySpec(spec)
  }
  return out
}

function stripInlineComment(raw) {
  let inSingle = false
  let inDouble = false
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (escaped) { escaped = false; continue }
    if (inDouble && ch === '\\') { escaped = true; continue }
    if (!inDouble && ch === '\'') { inSingle = !inSingle; continue }
    if (!inSingle && ch === '"') { inDouble = !inDouble; continue }
    if (!inSingle && !inDouble && ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trimEnd()
    }
  }
  if (inSingle || inDouble) throw new Error('unterminated quoted string')
  return raw.trimEnd()
}

function parseYamlScalar(raw) {
  const s = stripInlineComment(raw).trim()
  if (s === '') return ''
  if (s === '[]') return []
  if (s === '{}') return Object.create(null)
  if (s.startsWith('"')) {
    if (!s.endsWith('"') || s.length < 2) throw new Error('unterminated double-quoted string')
    return JSON.parse(s)
  }
  if (s.startsWith('\'')) {
    if (!s.endsWith('\'') || s.length < 2) throw new Error('unterminated single-quoted string')
    return s.slice(1, -1).replace(/''/g, '\'')
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return []
    if (/[[{}]/.test(inner)) throw new Error('nested flow collection unsupported')
    return inner.split(',').map(part => parseYamlScalar(part))
  }
  if (/^[&*!|>%{}\[\]]/.test(s)) throw new Error('unsupported yaml syntax')
  if (s === 'true') return true
  if (s === 'false') return false
  if (s === 'null' || s === '~') return null
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) return Number(s)
  if (/[{}[\]]/.test(s)) throw new Error('unsupported flow syntax')
  return s
}

function splitKeyValue(text) {
  let inSingle = false
  let inDouble = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (escaped) { escaped = false; continue }
    if (inDouble && ch === '\\') { escaped = true; continue }
    if (!inDouble && ch === '\'') { inSingle = !inSingle; continue }
    if (!inSingle && ch === '"') { inDouble = !inDouble; continue }
    if (!inSingle && !inDouble && ch === ':' && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      const rawKey = text.slice(0, i).trim()
      if (!rawKey) throw new Error('empty mapping key')
      const key = (rawKey.startsWith('"') || rawKey.startsWith('\'')) ? String(parseYamlScalar(rawKey)) : rawKey
      if (key === '<<') throw new Error('merge key unsupported')
      return { key, rest: text.slice(i + 1).trim() }
    }
  }
  return null
}

function parseSafeYamlSubset(rawText) {
  const rawLines = rawText.split(/\r?\n/)
  const tokens = []
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    if (/^\t/.test(line)) throw new Error('tabs in indentation unsupported')
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (/^(?:%YAML|%TAG|---|\.\.\.)(?:\s|$)/.test(trimmed)) throw new Error('yaml directive unsupported')
    const indent = line.length - line.trimStart().length
    if (/\t/.test(line.slice(0, indent))) throw new Error('mixed tab indentation unsupported')
    tokens.push({ indent, text: trimmed })
  }
  if (tokens.length === 0) return []

  let pos = 0

  function parseBlock(minIndent) {
    if (pos >= tokens.length || tokens[pos].indent < minIndent) return null
    const indent = tokens[pos].indent
    if (tokens[pos].text === '-' || tokens[pos].text.startsWith('- ')) {
      return parseSequence(indent)
    }
    return parseMapping(indent)
  }

  function parseSequence(seqIndent) {
    const items = []
    while (pos < tokens.length && tokens[pos].indent === seqIndent) {
      const t = tokens[pos].text
      if (t !== '-' && !t.startsWith('- ')) break
      pos++
      const afterDash = t === '-' ? '' : t.slice(2).trim()
      if (!afterDash || afterDash.startsWith('#')) {
        if (pos < tokens.length && tokens[pos].indent > seqIndent) {
          items.push(parseBlock(seqIndent + 1))
        } else {
          items.push(null)
        }
        continue
      }
      const kv = splitKeyValue(afterDash)
      if (kv) {
        const obj = Object.create(null)
        const itemIndent = seqIndent + 2
        if (kv.rest === '' || kv.rest.startsWith('#')) {
          if (pos < tokens.length && tokens[pos].indent > seqIndent) {
            obj[kv.key] = parseBlock(seqIndent + 1)
          } else {
            obj[kv.key] = null
          }
        } else {
          obj[kv.key] = parseYamlScalar(kv.rest)
        }
        if (pos < tokens.length && tokens[pos].indent >= itemIndent) {
          const siblingIndent = tokens[pos].indent
          const restMap = parseMapping(siblingIndent)
          Object.assign(obj, restMap)
        }
        items.push(obj)
      } else {
        items.push(parseYamlScalar(afterDash))
      }
    }
    return items
  }

  function parseMapping(mapIndent) {
    const obj = Object.create(null)
    while (pos < tokens.length && tokens[pos].indent === mapIndent) {
      const t = tokens[pos].text
      if (t === '-' || t.startsWith('- ')) break
      const kv = splitKeyValue(t)
      if (!kv) throw new Error('expected mapping entry')
      pos++
      if (kv.rest === '' || kv.rest.startsWith('#')) {
        if (pos < tokens.length && tokens[pos].indent > mapIndent) {
          obj[kv.key] = parseBlock(mapIndent + 1)
        } else {
          obj[kv.key] = null
        }
      } else {
        obj[kv.key] = parseYamlScalar(kv.rest)
      }
    }
    return obj
  }

  const root = parseBlock(0)
  if (pos !== tokens.length) throw new Error('unexpected trailing yaml content')
  return root
}

function sanitizeOriginUrl(value) {
  if (typeof value !== 'string') return '[redacted]'
  try {
    const u = new URL(value.trim())
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return '[redacted]'
    if (u.pathname !== '/' && u.pathname !== '') return '[redacted]'
    return u.origin
  } catch {
    return '[redacted]'
  }
}

function sanitizeIntelligentUiConfigValue(key, value) {
  if (typeof value === 'boolean' || typeof value === 'number' || value === null) return value
  if (key === 'cdnAllowlist' || key === 'openLinkAllowedOrigins' || key === 'mediaAllowedOrigins') {
    return Array.isArray(value) ? value.map(sanitizeOriginUrl) : '[redacted]'
  }
  if (key === 'mapTileUrl') {
    if (typeof value !== 'string') return '[redacted]'
    const trimmed = value.trim()
    if (!trimmed) return ''
    try {
      const u = new URL(trimmed)
      if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return '[redacted-url]'
      return u.pathname && u.pathname !== '/' ? `${u.origin}/[redacted-path]` : u.origin
    } catch {
      return '[redacted-url]'
    }
  }
  if (key === 'mapTileAttribution') {
    return typeof value === 'string' ? value.slice(0, 120) : '[redacted]'
  }
  return '[redacted]'
}

function summarizePluginEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error('invalid plugin entry')
  }
  const out = {}
  if (typeof entry.id === 'string') {
    out.id = sanitizeIdentifier(entry.id)
  }
  if (typeof entry.name === 'string') {
    out.name = sanitizeIdentifier(entry.name)
  }
  if (typeof entry.disabled === 'boolean') {
    out.disabled = entry.disabled
  }
  const isIntelligentUi = entry.id === 'intelligent-ui' || entry.name === pkg.name || entry.name === LEGACY_NAME
  if (entry.config && typeof entry.config === 'object' && !Array.isArray(entry.config)) {
    out.configKeys = Object.keys(entry.config).map(sanitizeYamlKey)
    const safeConfig = {}
    for (const [k, v] of Object.entries(entry.config)) {
      const safeKey = sanitizeYamlKey(k)
      if (isIntelligentUi && Object.hasOwn(INTELLIGENT_UI_DEFAULTS, k)) {
        safeConfig[safeKey] = sanitizeIntelligentUiConfigValue(k, v)
      } else {
        safeConfig[safeKey] = '[redacted]'
      }
    }
    out.config = safeConfig
  }
  return out
}

/**
 * Parse `cordis.patch.yml` / `cordis.patch.yaml` via a zero-dependency YAML subset
 * parser and emit only allowlisted plugin metadata. Fails closed to a safe metadata
 * summary if the file uses unsupported YAML syntax or cannot be parsed.
 * @param {string} rawText
 * @param {string} fileName
 */
export function summarizeCordisPatch(rawText, fileName = 'cordis.patch.yml') {
  const meta = {
    file: fileName,
    bytes: Buffer.byteLength(rawText, 'utf8'),
    lines: rawText.split(/\r?\n/).length,
  }
  try {
    const parsed = parseSafeYamlSubset(rawText)
    if (!Array.isArray(parsed)) {
      return { status: 'unparsed', ...meta, reason: 'unsupported-root-structure' }
    }
    const entries = parsed.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('non-object patch entry')
      }
      if (Array.isArray(item.insert)) {
        return { action: 'insert', entries: item.insert.map(summarizePluginEntry) }
      }
      if (Object.hasOwn(item, 'id') || Object.hasOwn(item, 'name') || Object.hasOwn(item, 'config')) {
        return summarizePluginEntry(item)
      }
      return { action: 'other', keys: Object.keys(item).map(sanitizeYamlKey) }
    })
    return { status: 'parsed', ...meta, entries }
  } catch {
    return { status: 'unparsed', ...meta, reason: 'unsupported-yaml-syntax' }
  }
}

/**
 * Build a privacy-redacted diagnostic bundle suitable for attaching to GitHub issues.
 * Uses allowlist serialization for profile manifests and cordis patches, strips API keys,
 * tokens, URL credentials and local home paths, and fails closed if any leak remains.
 */
export function diagnose(opts, { run = defaultRun, env = process.env, nodeVersion = process.versions.node, home = homedir(), _redact = redact, _findLeaks = findLeaks } = {}) {
  const report = doctor(opts, { run, env, nodeVersion })
  const pnpmRes = run('pnpm', ['--version'], { env })
  const pnpmVersion = pnpmRes.status === 0 ? String(pnpmRes.stdout).trim() : null

  let profileDependencies = null
  try {
    const manifest = JSON.parse(readFileSync(path.join(report.dir, 'package.json'), 'utf8'))
    if (manifest && typeof manifest.dependencies === 'object' && manifest.dependencies) {
      profileDependencies = sanitizeDependencies(manifest.dependencies)
    }
  } catch { /* profile manifest absent or unreadable */ }

  let cordisPatch = null
  for (const candidate of ['cordis.patch.yml', 'cordis.patch.yaml']) {
    const file = path.join(report.dir, candidate)
    if (!existsSync(file)) continue
    try {
      cordisPatch = summarizeCordisPatch(readFileSync(file, 'utf8'), candidate)
      break
    } catch { /* unreadable */ }
  }

  const rawLegacy = installedSpec(report.dir, LEGACY_NAME)
  const safeInstalled = report.installed ? sanitizeDependencySpec(report.installed) : null
  const safeLegacy = rawLegacy ? sanitizeDependencySpec(rawLegacy) : null
  const safeLines = report.lines.map((line) => {
    let out = line
    if (report.installed && safeInstalled && report.installed !== safeInstalled) {
      out = out.split(report.installed).join(safeInstalled)
    }
    if (rawLegacy && safeLegacy && rawLegacy !== safeLegacy) {
      out = out.split(rawLegacy).join(safeLegacy)
    }
    return out
  })

  // Collect exact values of secret-like environment variables so redact() strips them if echoed anywhere
  const secretValues = Object.entries(env || {})
    .filter(([k, v]) => typeof v === 'string' && v.length >= 8 && /(?:KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE)/i.test(k))
    .map(([, v]) => v)

  const rawBundle = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    plugin: {
      name: pkg.name,
      version: pkg.version,
      resourceMode: RESOURCE_MODE,
      minNodeVersion: MIN_NODE_VERSION,
      supportedDshRange: SUPPORTED_DSH_RANGE,
    },
    environment: {
      node: nodeVersion,
      platform: process.platform,
      arch: process.arch,
      osRelease: release(),
      ci: Boolean(env?.CI),
    },
    envFlags: {
      hasDshHome: Boolean(env?.DSH_HOME?.trim()),
      hasDshBin: Boolean(env?.DSH_BIN?.trim()),
      hasDeepSeekApiKey: Boolean(env?.DEEPSEEK_API_KEY?.trim()),
      hasChromePath: Boolean(env?.CHROME_PATH?.trim()),
    },
    doctor: {
      ok: report.ok,
      profile: opts.profile,
      profileDir: report.dir,
      profileExists: existsSync(report.dir),
      dshVersion: report.dshVersion,
      requiredNodeVersion: minNodeVersionForDsh(report.dshVersion),
      requiredNodeRange: nodeRangeForDsh(report.dshVersion),
      pnpmVersion,
      installed: safeInstalled,
      legacyInstalled: safeLegacy,
      lines: safeLines,
    },
    profile: {
      dependencies: profileDependencies,
      cordisPatch,
    },
    selfCheck: { zeroSecretLeaks: false },
  }

  const sanitized = _redact(rawBundle, secretValues, { home })
  const candidateJson = JSON.stringify(sanitized, null, 2)
  const leaks = _findLeaks(candidateJson, secretValues, { checkHomePath: true, home })
  sanitized.selfCheck = { zeroSecretLeaks: leaks.length === 0 }
  const json = JSON.stringify(sanitized, null, 2)
  if (leaks.length > 0) {
    throw new Error(`Refusing to write the report: it still contains a credential (${leaks.join(', ')}).`)
  }
  assertNoSecrets(json, secretValues, { checkHomePath: true, home })
  return { bundle: sanitized, json }
}

/**
 * @param {string[]} argv
 * @returns {number} exit code
 */
export function main(argv, { run = defaultRun, env = process.env, log = console.log, error = console.error, nodeVersion, home, _redact, _findLeaks } = {}) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (e) {
    if (!(e instanceof UsageError)) throw e
    error(`${pkg.name}: ${e.message}\n\n${USAGE}`)
    return 2
  }
  if (opts.help) { log(USAGE); return 0 }
  if (opts.version) { log(pkg.version); return 0 }

  if (opts.command === 'diagnose') {
    try {
      const { json } = diagnose(opts, {
        run,
        env,
        ...(nodeVersion ? { nodeVersion } : {}),
        ...(home ? { home } : {}),
        ...(_redact ? { _redact } : {}),
        ...(_findLeaks ? { _findLeaks } : {}),
      })
      if (opts.out) {
        const target = path.resolve(opts.out)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, `${json}\n`, 'utf8')
        log(`Wrote redacted diagnostic bundle to ${opts.out}`)
      } else {
        log(json)
      }
      return 0
    } catch (e) {
      error(`${pkg.name}: ${e instanceof Error ? e.message : String(e)}`)
      return 1
    }
  }

  log(`${pkg.name} ${pkg.version} — checking environment (profile: ${opts.profile})`)
  const report = doctor(opts, { run, env, ...(nodeVersion ? { nodeVersion } : {}) })
  for (const line of report.lines) log(line)
  if (opts.command === 'doctor') return report.ok ? 0 : 1
  if (opts.command === 'uninstall' && !report.installed) {
    log(`\n${pkg.name} is not installed in profile "${opts.profile}"; nothing to do.`)
    return 0
  }
  if (!report.ok) {
    error('\nFix the problems above, then run this command again.')
    return 1
  }

  const [cmd, args] = planCommand(opts, env)
  log(`\n> ${cmd} ${args.join(' ')}`)
  if (opts.dryRun) return 0
  const r = run(cmd, args, { inherit: true, env })
  if (r.status !== 0) {
    error(`\n${pkg.name}: dsh exited with ${r.status ?? r.error?.message}. See its output above.`)
    return 1
  }
  log(opts.command === 'install'
    ? `\nInstalled. Restart DSH (\`dsh ${opts.profile}\`) to load the plugin.`
    : `\nRemoved. Restart DSH (\`dsh ${opts.profile}\`) to unload the plugin.`)
  return 0
}

function defaultResolvePath(p) {
  if (typeof realpathSync.native === 'function') {
    try {
      return realpathSync.native(p)
    } catch {
      return realpathSync(p)
    }
  }
  return realpathSync(p)
}

/** True when this file is the process entry (directly, via npx or a .bin symlink). */
export function isEntry(
  argv1 = process.argv[1],
  metaUrl = import.meta.url,
  { platform = process.platform, resolvePath = defaultResolvePath } = {},
) {
  if (!argv1) return false
  try {
    const selfFile = metaUrl.startsWith('file:') ? fileURLToPath(metaUrl) : metaUrl
    const entryPath = resolvePath(argv1)
    const selfPath = resolvePath(selfFile)
    if (platform === 'win32') return entryPath.toLowerCase() === selfPath.toLowerCase()
    return entryPath === selfPath
  } catch {
    return false
  }
}

if (isEntry()) process.exitCode = main(process.argv.slice(2))
