// Linux release-runner helper. Never executes files from a downloaded package.
// publish: publish only if absent, then verify and retain the registry tarball.
// verify: compare the registry package with this checkout and its provenance.
// github-asset: create/reuse an identical release attachment, never overwrite it.
// dist-tag: verify target version integrity & provenance, then update a dist-tag.
// deprecate: validate arguments and deprecate a published version.
// recover: run workflow_dispatch recovery actions from validated env/CLI inputs.
// annotate-release: prepend a deprecation warning banner to a GitHub Release without touching assets.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Parser } from 'tar'
import semver from 'semver'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const registry = 'https://registry.npmjs.org'
// Registry propagation can exceed five minutes right after a publish.
const WAIT_ATTEMPTS = 30
const WAIT_INTERVAL_MS = 20_000
const DIST_TAG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/
const GIT_SHA_RE = /^[0-9a-f]{40}$/
const BANNER_START = '<!-- deprecated-release-banner:start -->'
const BANNER_END = '<!-- deprecated-release-banner:end -->'
const VALID_RECOVERY_ACTIONS = new Set(['dist-tag-rollback'])

const digest = (data, algorithm = 'sha512', encoding = 'base64') => createHash(algorithm).update(data).digest(encoding)
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const normalizeRepoUrl = url => String(url ?? '').replace(/^git\+/, '').replace(/\.git$/, '')

/** Enforce tokenless npm OIDC Trusted Publishing (NODE_AUTH_TOKEN must be empty or unset). */
export function assertTokenlessOidcEnv(env = process.env) {
  if (env?.NODE_AUTH_TOKEN !== undefined && String(env.NODE_AUTH_TOKEN).length > 0) {
    throw new Error('NODE_AUTH_TOKEN must be empty for tokenless npm OIDC Trusted Publishing')
  }
}

export function assertValidVersion(version, label = 'version') {
  if (typeof version !== 'string' || version.length === 0 || version !== version.trim() || version.startsWith('-')) {
    throw new Error(`invalid ${label}: "${String(version ?? '')}"`)
  }
  if (semver.valid(version) !== version) {
    throw new Error(`invalid ${label}: "${version}" must be exact semver (X.Y.Z)`)
  }
  return version
}

export function assertValidDistTag(tag) {
  if (typeof tag !== 'string' || !DIST_TAG_RE.test(tag)) {
    throw new Error(`invalid dist-tag: "${String(tag ?? '')}"`)
  }
  if (semver.valid(tag) !== null || semver.validRange(tag) !== null) {
    throw new Error(`invalid dist-tag: "${tag}" must not be a valid semver version or range`)
  }
  return tag
}

export function assertValidDeprecationReason(reason) {
  if (typeof reason !== 'string') throw new Error('deprecation reason is required')
  const trimmed = reason.trim()
  if (trimmed.length < 5 || trimmed.length > 500) {
    throw new Error('deprecation reason must be between 5 and 500 characters')
  }
  if (trimmed.startsWith('-')) {
    throw new Error('deprecation reason must not start with "-"')
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error('deprecation reason must not contain control characters')
  }
  if (trimmed.includes(BANNER_START) || trimmed.includes(BANNER_END)) {
    throw new Error('deprecation reason must not contain release banner markers')
  }
  return trimmed
}

export function resolvePublishDistTag({ version, onMain = true, mainVersion, explicitTag } = {}) {
  const validVersion = assertValidVersion(version, 'version')
  if (explicitTag !== undefined && explicitTag !== '') {
    return assertValidDistTag(explicitTag)
  }
  if (semver.prerelease(validVersion)) return 'next'
  if (!onMain && mainVersion && semver.valid(mainVersion) && semver.lt(validVersion, mainVersion)) {
    return `release-${semver.major(validVersion)}.${semver.minor(validVersion)}`
  }
  return 'latest'
}

/** Parse regular package files in memory; reject links, traversal and duplicates. */
export function readArchive(bytes) {
  return new Promise((resolve, reject) => {
    const files = new Map()
    let total = 0
    const parser = new Parser({ strict: true, maxDecompressionRatio: 100 })
    parser.on('error', reject)
    parser.on('entry', entry => {
      const name = entry.path
      if (entry.type === 'Directory' && name === 'package/') { entry.resume(); return }
      if (entry.type !== 'File' || !name.startsWith('package/') || name.includes('\\')
        || name.split('/').some(p => p === '..' || p === '.' || p === '') || files.has(name)) {
        parser.abort(new Error(`unsafe or duplicate archive entry: ${name}`))
        return
      }
      total += entry.size
      if (total > 10_000_000) { parser.abort(new Error('archive exceeds release size limit')); return }
      const chunks = []
      files.set(name, null)
      entry.on('data', chunk => chunks.push(chunk))
      entry.on('end', () => files.set(name, Buffer.concat(chunks)))
    })
    parser.on('end', () => resolve(files))
    parser.end(bytes)
  })
}

export function verifyProvenance(provenance, bytes, expected) {
  const statement = provenance?.attestations?.find(a => a.predicateType === 'https://slsa.dev/provenance/v1')?.bundle?.dsseEnvelope?.payload
  if (!statement) throw new Error('registry package has no provenance statement')
  const attestation = JSON.parse(Buffer.from(statement, 'base64').toString('utf8'))
  const definition = attestation.predicate?.buildDefinition
  const workflow = definition?.externalParameters?.workflow
  const dependency = definition?.resolvedDependencies?.find(d => d.digest?.gitCommit === expected.sha)
  if (workflow?.repository !== expected.repository || workflow?.ref !== expected.ref || workflow?.path !== '.github/workflows/release.yml'
    || !dependency || definition?.internalParameters?.github?.event_name !== 'push'
    || attestation.predicate?.runDetails?.builder?.id !== 'https://github.com/actions/runner/github-hosted'
    || !attestation.subject?.some(s => s.name === `pkg:npm/${expected.name}@${expected.version}` && s.digest?.sha512 === digest(bytes, 'sha512', 'hex'))) {
    throw new Error('registry provenance differs from release source/ref/digest')
  }
}

/** Fail closed on a reused version from different contents or a different ref. */
export async function verifyPublished(metadata, bytes, expectedBytes, provenance, expected) {
  if (metadata.name !== expected.name || metadata.version !== expected.version) throw new Error('registry package name/version differs')
  if (metadata.dist?.integrity !== `sha512-${digest(bytes)}`) throw new Error('registry tarball integrity differs')
  if (metadata.gitHead !== expected.sha) throw new Error('registry gitHead differs from release commit')
  const [actual, local] = await Promise.all([readArchive(bytes), readArchive(expectedBytes)])
  if (actual.size !== local.size) throw new Error('registry package file set differs')
  for (const [name, data] of local) {
    if (!actual.get(name)?.equals(data)) throw new Error(`registry package content differs: ${name}`)
  }
  verifyProvenance(provenance, bytes, expected)
}

/** Fail closed before reassigning a dist-tag to a rollback target version. */
export function verifyRollbackTarget(metadata, bytes, provenance, expected) {
  if (!metadata || typeof metadata !== 'object') {
    throw new Error(`rollback target ${expected.name}@${expected.version} is missing on npm`)
  }
  if (metadata.name !== expected.name || metadata.version !== expected.version) {
    throw new Error('registry package name/version differs')
  }
  if (expected.distTag === 'latest' && metadata.deprecated) {
    throw new Error(`refusing to point "latest" dist-tag to deprecated version ${expected.name}@${expected.version}`)
  }
  if (metadata.dist?.integrity !== `sha512-${digest(bytes)}`) {
    throw new Error('registry tarball integrity differs')
  }
  if (!metadata.gitHead || !GIT_SHA_RE.test(metadata.gitHead)) {
    throw new Error(`rollback target ${expected.name}@${expected.version} is missing a valid gitHead`)
  }
  if (expected.sha && metadata.gitHead !== expected.sha) {
    throw new Error('registry gitHead differs from release commit')
  }
  const sha = expected.sha ?? metadata.gitHead
  verifyProvenance(provenance, bytes, { ...expected, sha })
}

export function assertAssetDigest(asset, bytes) {
  if (asset.digest !== `sha256:${digest(bytes, 'sha256', 'hex')}`) throw new Error(`existing release asset differs: ${asset.name}`)
}

export function formatDeprecatedReleaseNotes(existingBody, { version, reason, targetVersion } = {}) {
  const validVersion = assertValidVersion(version, 'broken version')
  const validReason = assertValidDeprecationReason(reason)
  const validTarget = targetVersion ? assertValidVersion(targetVersion, 'target version') : undefined
  const lines = [
    BANNER_START,
    '> [!WARNING]',
    `> **Deprecated release (\`v${validVersion}\`)**: ${validReason}`,
  ]
  if (validTarget) {
    lines.push(`> Recommended version: \`v${validTarget}\``)
  }
  lines.push(BANNER_END)
  const banner = lines.join('\n')
  const cleaned = String(existingBody ?? '')
    .replace(new RegExp(`${BANNER_START}[\\s\\S]*?${BANNER_END}\\s*`, 'g'), '')
    .trimStart()
  return cleaned ? `${banner}\n\n${cleaned}` : `${banner}\n`
}

async function get(url, json = true) {
  const parsed = new URL(url)
  if (parsed.origin !== registry) throw new Error(`unexpected registry URL origin: ${parsed.origin}`)
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'error' })
  if (!response.ok) throw new Error(`registry HTTP ${response.status}: ${url}`)
  const limit = json ? 10_000_000 : 2_000_000
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) { await response.body.cancel().catch(() => {}); throw new Error('registry response exceeds size limit') }
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks)
  return json ? JSON.parse(body.toString('utf8')) : body
}

function lookup(spec) {
  try { return JSON.parse(run('npm', ['view', '--json', '--registry', registry, '--fetch-retries=0', '--', spec])) }
  catch (error) {
    let code
    try { code = JSON.parse(String(error.stdout)).error?.code } catch { /* not a registry error */ }
    if (code === 'E404') return null
    throw error
  }
}

function readPackageJson() {
  return JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
}

export async function planOrRunDistTag({
  version,
  distTag = 'latest',
  dryRun = false,
  env = process.env,
  pkg = readPackageJson(),
  lookupFn = lookup,
  fetchFn = get,
  runFn = run,
} = {}) {
  assertTokenlessOidcEnv(env)
  const validVersion = assertValidVersion(version, 'target version')
  const validTag = assertValidDistTag(distTag)
  const spec = `${pkg.name}@${validVersion}`
  const metadata = await lookupFn(spec)
  if (!metadata) throw new Error(`rollback target ${spec} is missing on npm`)
  if (!metadata.dist?.tarball) throw new Error(`rollback target ${spec} is missing tarball metadata`)
  const bytes = await fetchFn(metadata.dist.tarball, false)
  const provenanceUrl = metadata.dist.attestations?.url ?? `${registry}/-/npm/v1/attestations/${spec}`
  const provenance = await fetchFn(provenanceUrl, true)
  const expected = {
    name: pkg.name,
    version: validVersion,
    repository: normalizeRepoUrl(pkg.repository?.url),
    ref: `refs/tags/v${validVersion}`,
    distTag: validTag,
  }
  verifyRollbackTarget(metadata, bytes, provenance, expected)
  const args = ['dist-tag', 'add', '--registry', registry, '--', spec, validTag]
  if (dryRun) {
    console.log(`[dry-run] verified ${spec} (${metadata.gitHead}); would run: npm ${args.join(' ')}`)
    return { action: 'dist-tag', dryRun: true, spec, distTag: validTag, gitHead: metadata.gitHead, command: ['npm', ...args] }
  }
  console.log(runFn('npm', args))
  return { action: 'dist-tag', dryRun: false, spec, distTag: validTag, gitHead: metadata.gitHead, command: ['npm', ...args] }
}

/** Local interactive 2FA helper: npm deprecate does not support OIDC token exchange. */
export async function planOrRunDeprecate({
  version,
  reason,
  dryRun = false,
  pkg = readPackageJson(),
  lookupFn = lookup,
  runFn = run,
} = {}) {
  const validVersion = assertValidVersion(version, 'broken version')
  const validReason = assertValidDeprecationReason(reason)
  const spec = `${pkg.name}@${validVersion}`
  const metadata = await lookupFn(spec)
  if (!metadata) throw new Error(`version ${spec} is missing on npm`)
  const args = ['deprecate', '--registry', registry, '--', spec, validReason]
  if (dryRun) {
    console.log(`[dry-run] verified ${spec} exists; would run: npm ${args.join(' ')}`)
    return { action: 'deprecate', dryRun: true, spec, reason: validReason, command: ['npm', ...args] }
  }
  console.log(runFn('npm', args))
  return { action: 'deprecate', dryRun: false, spec, reason: validReason, command: ['npm', ...args] }
}

export async function planOrRunRecovery({
  action,
  targetVersion,
  distTag = 'latest',
  dryRun = false,
  env = process.env,
  pkg = readPackageJson(),
  lookupFn = lookup,
  fetchFn = get,
  runFn = run,
} = {}) {
  assertTokenlessOidcEnv(env)
  if (action === 'deprecate' || action === 'rollback-and-deprecate') {
    throw new Error('npm deprecate does not support tokenless OIDC; run "npm deprecate" locally with interactive 2FA and then run "annotate-release" to update GitHub Release notes')
  }
  if (!VALID_RECOVERY_ACTIONS.has(action)) {
    throw new Error(`invalid recovery action "${String(action ?? '')}"; expected one of: ${[...VALID_RECOVERY_ACTIONS].join(', ')}`)
  }
  const steps = [
    await planOrRunDistTag({ version: targetVersion, distTag, dryRun, env, pkg, lookupFn, fetchFn, runFn }),
  ]
  return { action, dryRun, steps }
}

export function annotateDeprecatedRelease({
  version,
  reason,
  targetVersion,
  dryRun = false,
  repository = process.env.GITHUB_REPOSITORY,
  runFn = run,
} = {}) {
  const validVersion = assertValidVersion(version, 'broken version')
  const validReason = assertValidDeprecationReason(reason)
  const validTarget = targetVersion ? assertValidVersion(targetVersion, 'target version') : undefined
  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error(`invalid GITHUB_REPOSITORY: "${String(repository ?? '')}"`)
  }
  const tag = `v${validVersion}`
  let release
  try {
    release = JSON.parse(runFn('gh', ['api', `repos/${repository}/releases/tags/${tag}`]))
  } catch (error) {
    const details = `${String(error?.stderr ?? '')}\n${String(error?.message ?? '')}`
    if (/HTTP 404|Not Found/i.test(details)) {
      throw new Error(`GitHub Release for tag "${tag}" not found in ${repository} (HTTP 404); verify the version tag or create the release first`)
    }
    throw error
  }
  const notes = formatDeprecatedReleaseNotes(release.body ?? '', {
    version: validVersion,
    reason: validReason,
    targetVersion: validTarget,
  })
  if (dryRun) {
    console.log(`[dry-run] would update GitHub Release ${tag} notes (leaving assets intact):\n${notes}`)
    return { action: 'annotate-release', dryRun: true, tag, notes }
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'intelligent-ui-notes-'))
  try {
    const notesFile = path.join(dir, 'release-notes.md')
    writeFileSync(notesFile, notes, 'utf8')
    console.log(runFn('gh', ['release', 'edit', tag, '--repo', repository, '--notes-file', notesFile]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  return { action: 'annotate-release', dryRun: false, tag, notes }
}

async function registryPackage(mode, { distTag } = {}) {
  if (mode === 'publish') assertTokenlessOidcEnv()
  const pkg = readPackageJson()
  const spec = `${pkg.name}@${pkg.version}`
  const targetDistTag = resolvePublishDistTag({ version: pkg.version, explicitTag: distTag })
  const expected = {
    name: pkg.name, version: pkg.version,
    sha: run('git', ['rev-parse', 'HEAD']).trim(),
    repository: normalizeRepoUrl(pkg.repository.url),
    ref: `refs/tags/v${pkg.version}`,
  }
  const packDir = mkdtempSync(path.join(tmpdir(), 'intelligent-ui-release-'))
  try {
    // Build and freshness checks run before this helper in the workflow.
    const [packed] = JSON.parse(run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', packDir]))
    const expectedBytes = readFileSync(path.join(packDir, packed.filename))
    let metadata = lookup(spec)
    if (!metadata && mode === 'publish') {
      console.log(`Publishing ${spec} with dist-tag "${targetDistTag}"`)
      console.log(run('npm', ['publish', '--provenance', '--access', 'public', '--tag', targetDistTag]))
    } else if (metadata) console.log(`${spec} exists; verifying contents and source before reuse`)
    // Registry propagation after `npm publish` is unbounded in practice: 0.2.4
    // took ~4 min and 0.2.8 exceeded 5 min, failing the release after the package
    // was already live. Wait up to 10 min before giving up.
    for (let attempt = 0; !metadata && attempt < WAIT_ATTEMPTS; attempt++) {
      console.log(`Waiting for ${spec} (${attempt + 1}/${WAIT_ATTEMPTS})`)
      await new Promise(resolve => setTimeout(resolve, WAIT_INTERVAL_MS))
      metadata = lookup(spec)
    }
    if (!metadata) throw new Error(`${spec} is not available on npm after ${WAIT_ATTEMPTS} attempts`)
    // The tarball and attestations can lag behind the metadata (0.2.4's tarball
    // 404ed for minutes after the version was listed): retry 404s only.
    const settle = async (url, json) => {
      for (let attempt = 0; ; attempt++) {
        try { return await get(url, json) } catch (error) {
          if (!/registry HTTP 404/.test(error.message) || attempt >= WAIT_ATTEMPTS - 1) throw error
          console.log(`Waiting for ${url} (${attempt + 1}/${WAIT_ATTEMPTS})`)
          await new Promise(resolve => setTimeout(resolve, WAIT_INTERVAL_MS))
        }
      }
    }
    const bytes = await settle(metadata.dist.tarball, false)
    const provenance = await settle(metadata.dist.attestations?.url ?? `${registry}/-/npm/v1/attestations/${spec}`, true)
    await verifyPublished(metadata, bytes, expectedBytes, provenance, expected)
    // Cryptographically verify registry signatures and attestations, in addition
    // to checking the provenance fields above. No downloaded install scripts run.
    const signatureDir = path.join(packDir, 'signatures')
    mkdirSync(signatureDir)
    writeFileSync(path.join(signatureDir, 'package.json'), '{"private":true}')
    run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--registry', registry, spec], signatureDir)
    console.log(run('npm', ['audit', 'signatures', '--registry', registry], signatureDir))
    mkdirSync(path.join(root, 'release-artifacts'), { recursive: true })
    const tarball = path.join('release-artifacts', packed.filename)
    writeFileSync(path.join(root, tarball), bytes)
    if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `TARBALL=${tarball}\n`)
    console.log(`Verified ${spec} against ${expected.sha}; saved ${tarball}`)
  } finally { rmSync(packDir, { recursive: true, force: true }) }
}

export function buildGithubReleaseCreateArgs({ tag, tarball, version, distTag } = {}) {
  const validVersion = assertValidVersion(version, 'version')
  const args = ['release', 'create', tag, tarball, '--title', tag, '--notes-file', 'release-notes.md', '--verify-tag']
  if (semver.prerelease(validVersion)) {
    args.push('--prerelease')
  } else if (distTag !== undefined && distTag !== '' && assertValidDistTag(distTag) !== 'latest') {
    args.push('--latest=false')
  }
  return args
}

function githubAsset({ distTag } = {}) {
  const pkg = readPackageJson()
  const tag = `v${pkg.version}`
  const tarball = process.env.TARBALL
  if (!tarball || !existsSync(path.join(root, tarball))) throw new Error('verified registry tarball is missing')
  const bytes = readFileSync(path.join(root, tarball))
  let release
  try { release = JSON.parse(run('gh', ['api', `repos/${process.env.GITHUB_REPOSITORY}/releases/tags/${tag}`])) }
  catch (error) { if (!/HTTP 404/.test(String(error.stderr))) throw error }
  if (!release) {
    const args = buildGithubReleaseCreateArgs({ tag, tarball, version: pkg.version, distTag })
    console.log(run('gh', args))
    return
  }
  const asset = release.assets.find(a => a.name === path.basename(tarball))
  if (asset) {
    // API digest may be absent on old assets. Verify the bytes in that case.
    if (asset.digest) assertAssetDigest(asset, bytes)
    else {
      const dir = mkdtempSync(path.join(tmpdir(), 'intelligent-ui-asset-'))
      try {
        run('gh', ['release', 'download', tag, '--pattern', asset.name, '--dir', dir])
        if (!readFileSync(path.join(dir, asset.name)).equals(bytes)) throw new Error('existing release asset differs')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
    console.log(`Existing ${asset.name} matches; leaving it intact`)
  } else console.log(run('gh', ['release', 'upload', tag, tarball]))
}

function parseCliFlag(argv, name) {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === '') return fallback
  const normalized = String(value).trim().toLowerCase()
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === 'false' || normalized === '0') return false
  throw new Error(`invalid boolean value: "${value}"`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2]
  const rest = process.argv.slice(3)
  try {
    const dryRun = rest.includes('--dry-run') || parseBool(process.env.DRY_RUN, false)
    if (mode === 'publish' || mode === 'verify') {
      const distTag = parseCliFlag(rest, '--dist-tag') ?? process.env.DIST_TAG
      await registryPackage(mode, { distTag })
    } else if (mode === 'github-asset') {
      const distTag = parseCliFlag(rest, '--dist-tag') ?? (process.env.DIST_TAG || undefined)
      githubAsset({ distTag })
    } else if (mode === 'dist-tag') {
      await planOrRunDistTag({
        version: parseCliFlag(rest, '--version') ?? process.env.TARGET_VERSION,
        distTag: parseCliFlag(rest, '--dist-tag') ?? (process.env.DIST_TAG || 'latest'),
        dryRun,
      })
    } else if (mode === 'deprecate') {
      await planOrRunDeprecate({
        version: parseCliFlag(rest, '--version') ?? process.env.BROKEN_VERSION,
        reason: parseCliFlag(rest, '--reason') ?? process.env.DEPRECATION_REASON,
        dryRun,
      })
    } else if (mode === 'recover') {
      await planOrRunRecovery({
        action: parseCliFlag(rest, '--action') ?? process.env.RECOVERY_ACTION,
        targetVersion: parseCliFlag(rest, '--target-version') ?? process.env.TARGET_VERSION,
        distTag: parseCliFlag(rest, '--dist-tag') ?? (process.env.DIST_TAG || 'latest'),
        dryRun,
      })
    } else if (mode === 'annotate-release') {
      annotateDeprecatedRelease({
        version: parseCliFlag(rest, '--version') ?? process.env.BROKEN_VERSION,
        reason: parseCliFlag(rest, '--reason') ?? process.env.DEPRECATION_REASON,
        targetVersion: parseCliFlag(rest, '--target-version') ?? (process.env.TARGET_VERSION || undefined),
        dryRun,
      })
    } else {
      throw new Error('usage: registry-release.mjs publish|verify|github-asset|dist-tag|deprecate|recover|annotate-release')
    }
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
