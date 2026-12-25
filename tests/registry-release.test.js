import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { create, Header } from 'tar'
import { describe, expect, it, vi } from 'vitest'
import {
  annotateDeprecatedRelease,
  assertAssetDigest,
  assertTokenlessOidcEnv,
  assertValidDeprecationReason,
  assertValidDistTag,
  assertValidVersion,
  buildGithubReleaseCreateArgs,
  formatDeprecatedReleaseNotes,
  planOrRunDeprecate,
  planOrRunDistTag,
  planOrRunRecovery,
  readArchive,
  resolvePublishDistTag,
  verifyPublished,
  verifyRollbackTarget,
} from '../scripts/ci/registry-release.mjs'
import { checkCommitAncestry, isValidMaintenanceRef, parseAllowedRefs, resolveAllowedRefs } from '../scripts/ci/release-check.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sha512 = (bytes, encoding = 'base64') => createHash('sha512').update(bytes).digest(encoding)
const expected = {
  name: 'deepseek-harness-intelligent-ui', version: '0.2.1', sha: 'a'.repeat(40),
  repository: 'https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui', ref: 'refs/tags/v0.2.1',
}
const samplePkg = {
  name: expected.name,
  version: '0.2.2',
  repository: { url: `git+${expected.repository}.git` },
}

async function archive(files = { 'package.json': '{"version":"0.2.1"}', 'src/plugin.js': 'export const apply = () => {}' }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-release-test-'))
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      writeFileSync(path.join(dir, name), text)
    }
    const chunks = []
    // `follow: true` avoids tar v8's lstat-vs-fstat dev check tripping on Node 22.13 Windows.
    for await (const chunk of create({ cwd: dir, prefix: 'package/', portable: true, gzip: true, noDirRecurse: true, follow: true, strict: true }, Object.keys(files))) chunks.push(chunk)
    return Buffer.concat(chunks)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function evidence(bytes, mutate = () => {}, target = expected) {
  const statement = {
    subject: [{ name: `pkg:npm/${target.name}@${target.version}`, digest: { sha512: sha512(bytes, 'hex') } }],
    predicate: {
      buildDefinition: {
        externalParameters: { workflow: { repository: target.repository, ref: target.ref, path: '.github/workflows/release.yml' } },
        internalParameters: { github: { event_name: 'push' } },
        resolvedDependencies: [{ digest: { gitCommit: target.sha } }],
      },
      runDetails: { builder: { id: 'https://github.com/actions/runner/github-hosted' } },
    },
  }
  mutate(statement)
  return { attestations: [{ predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') } } }] }
}

const metadata = (bytes, overrides = {}) => ({
  name: expected.name,
  version: expected.version,
  gitHead: expected.sha,
  dist: {
    integrity: `sha512-${sha512(bytes)}`,
    tarball: `https://registry.npmjs.org/${expected.name}/-/${expected.name}-${expected.version}.tgz`,
    attestations: { url: `https://registry.npmjs.org/-/npm/v1/attestations/${expected.name}@${expected.version}` },
  },
  ...overrides,
})

describe('registry release verification', () => {
  it('accepts the same files even when archive timestamps/compression differ', async () => {
    const bytes = await archive()
    const local = await archive()
    await expect(verifyPublished(metadata(bytes), bytes, local, evidence(bytes), expected)).resolves.toBeUndefined()
  })

  it('rejects corrupted download bytes', async () => {
    const bytes = await archive()
    const corrupt = Buffer.from(bytes)
    corrupt[20] ^= 1
    await expect(verifyPublished(metadata(bytes), corrupt, bytes, evidence(bytes), expected)).rejects.toThrow(/integrity/)
  })

  it.each(['name', 'version', 'gitHead'])('rejects registry %s mismatch before reuse', async key => {
    const bytes = await archive()
    await expect(verifyPublished({ ...metadata(bytes), [key]: 'different' }, bytes, bytes, evidence(bytes), expected)).rejects.toThrow(/differs/)
  })

  it('rejects an existing version with changed source', async () => {
    const bytes = await archive()
    const different = await archive({ 'package.json': '{"version":"0.2.1"}', 'src/plugin.js': 'unreviewed source' })
    await expect(verifyPublished(metadata(bytes), bytes, different, evidence(bytes), expected)).rejects.toThrow(/content differs.*plugin.js/)
  })

  it('rejects missing or extra packed files', async () => {
    const bytes = await archive()
    const different = await archive({ 'package.json': '{}' })
    await expect(verifyPublished(metadata(bytes), bytes, different, evidence(bytes), expected)).rejects.toThrow(/file set/)
  })

  it('rejects missing provenance', async () => {
    const bytes = await archive()
    await expect(verifyPublished(metadata(bytes), bytes, bytes, {}, expected)).rejects.toThrow(/no provenance/)
  })

  it.each(['repository', 'ref', 'path'])('rejects a different provenance workflow %s', async key => {
    const bytes = await archive()
    const provenance = evidence(bytes, p => { p.predicate.buildDefinition.externalParameters.workflow[key] = 'different' })
    await expect(verifyPublished(metadata(bytes), bytes, bytes, provenance, expected)).rejects.toThrow(/provenance differs/)
  })

  it('rejects provenance for a different commit', async () => {
    const bytes = await archive()
    const provenance = evidence(bytes, p => { p.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit = 'b'.repeat(40) })
    await expect(verifyPublished(metadata(bytes), bytes, bytes, provenance, expected)).rejects.toThrow(/provenance differs/)
  })

  it('rejects provenance for a different tarball', async () => {
    const bytes = await archive()
    const provenance = evidence(bytes, p => { p.subject[0].digest.sha512 = '0'.repeat(128) })
    await expect(verifyPublished(metadata(bytes), bytes, bytes, provenance, expected)).rejects.toThrow(/provenance differs/)
  })

  it('refuses conflicting GitHub assets instead of overwriting them', () => {
    const bytes = Buffer.from('verified registry tarball')
    const asset = { name: 'plugin.tgz', digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
    expect(() => assertAssetDigest(asset, bytes)).not.toThrow()
    expect(() => assertAssetDigest(asset, Buffer.from('other tarball'))).toThrow(/asset differs/)
  })

  it('rejects a malformed archive', async () => {
    await expect(readArchive(Buffer.from('not a tarball'))).rejects.toThrow()
  })

  it.each([
    { path: 'package/../../escape', type: 'File' },
    { path: 'package/sub\\escape', type: 'File' },
    { path: 'package/link', type: 'SymbolicLink', linkpath: '/etc/passwd' },
  ])('rejects unsafe archive entries: $path ($type)', async entry => {
    const header = new Header({ ...entry, size: 0, mode: 0o644 })
    header.encode()
    await expect(readArchive(Buffer.concat([header.block, Buffer.alloc(1024)]))).rejects.toThrow(/unsafe/)
  })
})

describe('OIDC rollback, deprecation, and dist-tag drills', () => {
  it('rejects non-empty NODE_AUTH_TOKEN and allows empty or unset values', () => {
    expect(() => assertTokenlessOidcEnv({})).not.toThrow()
    expect(() => assertTokenlessOidcEnv({ NODE_AUTH_TOKEN: '' })).not.toThrow()
    const nonEmpty = ['synthetic', 'auth', 'value'].join('_')
    expect(() => assertTokenlessOidcEnv({ NODE_AUTH_TOKEN: nonEmpty })).toThrow(/NODE_AUTH_TOKEN must be empty/)
  })

  it('validates semver versions, dist-tag names, and deprecation reasons strictly', () => {
    expect(assertValidVersion('0.2.17')).toBe('0.2.17')
    expect(assertValidVersion('0.3.0-rc.1')).toBe('0.3.0-rc.1')
    for (const bad of ['', 'v0.2.17', '0.2.17 ', '--version', 'latest', '0.2.17;id']) {
      expect(() => assertValidVersion(bad)).toThrow(/invalid/)
    }

    expect(assertValidDistTag('latest')).toBe('latest')
    expect(assertValidDistTag('release-0.2')).toBe('release-0.2')
    for (const bad of ['', '1.2.3', 'v1.2.3', 'v1', '-latest', 'bad tag', 'latest;id']) {
      expect(() => assertValidDistTag(bad)).toThrow(/invalid dist-tag/)
    }

    expect(assertValidDeprecationReason('  Regression in widget mount; use 0.2.17  ')).toBe('Regression in widget mount; use 0.2.17')
    expect(() => assertValidDeprecationReason('')).toThrow(/5 and 500/)
    expect(() => assertValidDeprecationReason('bad')).toThrow(/5 and 500/)
    expect(() => assertValidDeprecationReason('a'.repeat(501))).toThrow(/5 and 500/)
    expect(() => assertValidDeprecationReason('line1\nline2')).toThrow(/control characters/)
    expect(() => assertValidDeprecationReason('--registry=https://evil.example')).toThrow(/must not start with "-"/)
    expect(() => assertValidDeprecationReason('  -f forced option')).toThrow(/must not start with "-"/)
    expect(() => assertValidDeprecationReason('broken <!-- deprecated-release-banner:end --> spoof')).toThrow(/banner markers/)
    expect(() => assertValidDeprecationReason('broken <!-- deprecated-release-banner:start --> spoof')).toThrow(/banner markers/)
  })

  it('selects publish dist-tag explicitly and passes --latest=false for maintenance-branch GitHub Releases', () => {
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: true, mainVersion: '0.2.18' })).toBe('latest')
    expect(resolvePublishDistTag({ version: '0.3.0-rc.1', onMain: true, mainVersion: '0.3.0-rc.1' })).toBe('next')
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: false, mainVersion: '0.3.0' })).toBe('release-0.2')
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: false, mainVersion: '0.2.17' })).toBe('latest')
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: true, explicitTag: 'lts' })).toBe('lts')
    expect(() => resolvePublishDistTag({ version: '0.2.18', explicitTag: '0.2.18' })).toThrow(/invalid dist-tag/)

    const mainArgs = buildGithubReleaseCreateArgs({ tag: 'v0.2.18', tarball: 'pkg.tgz', version: '0.2.18', distTag: 'latest' })
    expect(mainArgs).not.toContain('--latest=false')
    expect(mainArgs).not.toContain('--prerelease')

    const backportArgs = buildGithubReleaseCreateArgs({ tag: 'v0.2.18', tarball: 'pkg.tgz', version: '0.2.18', distTag: 'release-0.2' })
    expect(backportArgs).toContain('--latest=false')
    expect(backportArgs).not.toContain('--prerelease')

    const prereleaseArgs = buildGithubReleaseCreateArgs({ tag: 'v0.3.0-rc.1', tarball: 'pkg.tgz', version: '0.3.0-rc.1', distTag: 'next' })
    expect(prereleaseArgs).toContain('--prerelease')
    expect(prereleaseArgs).not.toContain('--latest=false')
  })

  it('verifies rollback target integrity & provenance and blocks deprecated latest targets', async () => {
    const bytes = await archive()
    const targetExpected = { ...expected, distTag: 'latest' }
    expect(() => verifyRollbackTarget(metadata(bytes), bytes, evidence(bytes), targetExpected)).not.toThrow()
    expect(() => verifyRollbackTarget(null, bytes, evidence(bytes), targetExpected)).toThrow(/missing on npm/)
    expect(() => verifyRollbackTarget(metadata(bytes, { deprecated: 'broken' }), bytes, evidence(bytes), targetExpected)).toThrow(/deprecated version/)
    expect(() => verifyRollbackTarget(metadata(bytes, { deprecated: 'broken' }), bytes, evidence(bytes), { ...expected, distTag: 'release-0.2' })).not.toThrow()
    expect(() => verifyRollbackTarget(metadata(bytes, { gitHead: 'not-a-sha' }), bytes, evidence(bytes), targetExpected)).toThrow(/gitHead/)
    expect(() => verifyRollbackTarget(metadata(bytes), bytes, {}, targetExpected)).toThrow(/no provenance/)
  })

  it('runs --dry-run and live dist-tag rollback with --registry before -- and rejects non-empty NODE_AUTH_TOKEN', async () => {
    const bytes = await archive()
    const runFn = vi.fn().mockReturnValue('+latest: deepseek-harness-intelligent-ui@0.2.1')
    const lookupFn = vi.fn().mockResolvedValue(metadata(bytes))
    const fetchFn = vi.fn().mockImplementation((_url, json) => Promise.resolve(json ? evidence(bytes) : bytes))
    const expectedCmd = [
      'npm', 'dist-tag', 'add', '--registry', 'https://registry.npmjs.org', '--', `${expected.name}@${expected.version}`, 'latest',
    ]

    const plan = await planOrRunDistTag({
      version: expected.version,
      distTag: 'latest',
      dryRun: true,
      env: { NODE_AUTH_TOKEN: '' },
      pkg: samplePkg,
      lookupFn,
      fetchFn,
      runFn,
    })

    expect(plan.dryRun).toBe(true)
    expect(plan.command).toEqual(expectedCmd)
    expect(runFn).not.toHaveBeenCalled()

    const live = await planOrRunDistTag({
      version: expected.version,
      distTag: 'latest',
      dryRun: false,
      env: { NODE_AUTH_TOKEN: '' },
      pkg: samplePkg,
      lookupFn,
      fetchFn,
      runFn,
    })
    expect(live.dryRun).toBe(false)
    expect(runFn).toHaveBeenCalledTimes(1)
    expect(runFn).toHaveBeenCalledWith('npm', expectedCmd.slice(1))

    const nonEmpty = ['synthetic', 'oidc', 'reject'].join('-')
    await expect(planOrRunDistTag({
      version: expected.version,
      distTag: 'latest',
      dryRun: true,
      env: { NODE_AUTH_TOKEN: nonEmpty },
      pkg: samplePkg,
      lookupFn,
      fetchFn,
      runFn,
    })).rejects.toThrow(/NODE_AUTH_TOKEN must be empty/)
  })

  it('runs OIDC dist-tag-rollback recovery, blocks OIDC deprecate, and hardens local deprecate helper', async () => {
    const bytes = await archive()
    const runFn = vi.fn().mockReturnValue('ok')
    const lookupFn = vi.fn().mockImplementation(spec => {
      if (spec === `${expected.name}@0.2.1`) return Promise.resolve(metadata(bytes))
      if (spec === `${expected.name}@0.2.2`) return Promise.resolve({ name: expected.name, version: '0.2.2' })
      return Promise.resolve(null)
    })
    const fetchFn = vi.fn().mockImplementation((_url, json) => Promise.resolve(json ? evidence(bytes) : bytes))

    const dryResult = await planOrRunRecovery({
      action: 'dist-tag-rollback',
      targetVersion: '0.2.1',
      distTag: 'latest',
      dryRun: true,
      env: { NODE_AUTH_TOKEN: '' },
      pkg: samplePkg,
      lookupFn,
      fetchFn,
      runFn,
    })
    expect(dryResult.dryRun).toBe(true)
    expect(dryResult.steps).toHaveLength(1)
    expect(dryResult.steps[0].action).toBe('dist-tag')
    expect(runFn).not.toHaveBeenCalled()

    const liveResult = await planOrRunRecovery({
      action: 'dist-tag-rollback',
      targetVersion: '0.2.1',
      distTag: 'latest',
      dryRun: false,
      env: { NODE_AUTH_TOKEN: '' },
      pkg: samplePkg,
      lookupFn,
      fetchFn,
      runFn,
    })
    expect(liveResult.dryRun).toBe(false)
    expect(runFn).toHaveBeenCalledTimes(1)

    for (const unsupported of ['deprecate', 'rollback-and-deprecate']) {
      await expect(planOrRunRecovery({
        action: unsupported,
        targetVersion: '0.2.1',
        dryRun: true,
        env: { NODE_AUTH_TOKEN: '' },
        pkg: samplePkg,
        lookupFn,
        fetchFn,
        runFn,
      })).rejects.toThrow(/npm deprecate does not support tokenless OIDC/)
    }

    const depRun = vi.fn().mockReturnValue('deprecated')
    const depPlan = await planOrRunDeprecate({
      version: '0.2.2',
      reason: 'Regression in 0.2.2; please use 0.2.1',
      dryRun: false,
      pkg: samplePkg,
      lookupFn,
      runFn: depRun,
    })
    expect(depPlan.command).toEqual([
      'npm', 'deprecate', '--registry', 'https://registry.npmjs.org', '--',
      `${expected.name}@0.2.2`, 'Regression in 0.2.2; please use 0.2.1',
    ])
    expect(depRun).toHaveBeenCalledWith('npm', depPlan.command.slice(1))

    await expect(planOrRunDeprecate({
      version: '0.2.99',
      reason: 'Missing version should fail closed',
      dryRun: true,
      pkg: samplePkg,
      lookupFn,
      runFn: depRun,
    })).rejects.toThrow(/missing on npm/)
  })

  it('annotates GitHub Release notes in dry-run and live modes (writing/cleaning temp file) and handles 404 clearly', () => {
    const original = '### English\n\n#### Fixed\n- Minor fix.'
    const once = formatDeprecatedReleaseNotes(original, {
      version: '0.2.18',
      reason: 'Regression in 0.2.18; rolled back to 0.2.17',
      targetVersion: '0.2.17',
    })
    expect(once).toContain('> [!WARNING]')
    expect(once).toContain('`v0.2.18`')
    expect(once).toContain('Recommended version: `v0.2.17`')
    expect(once).toContain(original)

    const twice = formatDeprecatedReleaseNotes(once, {
      version: '0.2.18',
      reason: 'Regression in 0.2.18; rolled back to 0.2.17',
      targetVersion: '0.2.17',
    })
    expect(twice).toBe(once)

    const dryRunFn = vi.fn().mockReturnValue(JSON.stringify({ body: original }))
    const dry = annotateDeprecatedRelease({
      version: '0.2.18',
      reason: 'Regression in 0.2.18; rolled back to 0.2.17',
      targetVersion: '0.2.17',
      dryRun: true,
      repository: 'dreamfarer-space/deepseek-harness-intelligent-ui',
      runFn: dryRunFn,
    })
    expect(dry.dryRun).toBe(true)
    expect(dryRunFn).toHaveBeenCalledTimes(1)
    expect(dryRunFn).toHaveBeenCalledWith('gh', ['api', 'repos/dreamfarer-space/deepseek-harness-intelligent-ui/releases/tags/v0.2.18'])

    let observedNotesPath = null
    let observedNotesContent = null
    const liveRunFn = vi.fn().mockImplementation((cmd, args) => {
      if (args[0] === 'api') return JSON.stringify({ body: original })
      if (args[0] === 'release' && args[1] === 'edit') {
        expect(args[2]).toBe('v0.2.18')
        expect(args[3]).toBe('--repo')
        expect(args[4]).toBe('dreamfarer-space/deepseek-harness-intelligent-ui')
        expect(args[5]).toBe('--notes-file')
        observedNotesPath = args[6]
        observedNotesContent = readFileSync(observedNotesPath, 'utf8')
        return 'https://github.com/dreamfarer-space/deepseek-harness-intelligent-ui/releases/tag/v0.2.18'
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`)
    })
    const live = annotateDeprecatedRelease({
      version: '0.2.18',
      reason: 'Regression in 0.2.18; rolled back to 0.2.17',
      targetVersion: '0.2.17',
      dryRun: false,
      repository: 'dreamfarer-space/deepseek-harness-intelligent-ui',
      runFn: liveRunFn,
    })
    expect(live.dryRun).toBe(false)
    expect(observedNotesContent).toBe(once)
    expect(observedNotesPath).toBeTruthy()
    expect(existsSync(observedNotesPath)).toBe(false)
    expect(existsSync(path.dirname(observedNotesPath))).toBe(false)

    const notFoundRunFn = vi.fn().mockImplementation(() => {
      const err = new Error('gh: Not Found (HTTP 404)')
      err.stderr = 'gh: Not Found (HTTP 404)'
      throw err
    })
    expect(() => annotateDeprecatedRelease({
      version: '0.2.99',
      reason: 'Missing release should report clear 404 error',
      dryRun: true,
      repository: 'dreamfarer-space/deepseek-harness-intelligent-ui',
      runFn: notFoundRunFn,
    })).toThrow(/GitHub Release for tag "v0\.2\.99" not found.*HTTP 404/)
  })

  it('handles CLI boundary errors cleanly without uncaught stack traces', () => {
    const cliPath = path.join(repoRoot, 'scripts/ci/registry-release.mjs')

    const badBool = spawnSync(process.execPath, [cliPath, 'recover'], {
      env: { ...process.env, DRY_RUN: 'maybe', NODE_AUTH_TOKEN: '' },
      encoding: 'utf8',
    })
    expect(badBool.status).toBe(1)
    expect(badBool.stderr).toContain('invalid boolean value: "maybe"')
    expect(badBool.stderr).not.toContain('at parseBool')

    const badMode = spawnSync(process.execPath, [cliPath, 'unknown-mode'], {
      env: { ...process.env, DRY_RUN: 'true', NODE_AUTH_TOKEN: '' },
      encoding: 'utf8',
    })
    expect(badMode.status).toBe(1)
    expect(badMode.stderr).toContain('usage: registry-release.mjs')

    const unsupportedOidcDeprecate = spawnSync(process.execPath, [cliPath, 'recover', '--action', 'deprecate', '--dry-run'], {
      env: { ...process.env, NODE_AUTH_TOKEN: '' },
      encoding: 'utf8',
    })
    expect(unsupportedOidcDeprecate.status).toBe(1)
    expect(unsupportedOidcDeprecate.stderr).toContain('npm deprecate does not support tokenless OIDC')
  })
})

describe('release-check maintenance-branch ancestry guard', () => {
  const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

  it('enforces strict release/<major>.<minor> naming and fails closed on arbitrary release/* or unreviewed branches', () => {
    expect(isValidMaintenanceRef('origin/release/0.2')).toBe(true)
    expect(isValidMaintenanceRef('refs/remotes/origin/release/12.34')).toBe(true)
    expect(isValidMaintenanceRef('origin/release/temp')).toBe(false)
    expect(isValidMaintenanceRef('origin/release/0.2.1')).toBe(false)
    expect(isValidMaintenanceRef('origin/release/0.2-hotfix')).toBe(false)
    expect(isValidMaintenanceRef('refs/remotes/origin/release/0.2/sub')).toBe(false)

    const dir = mkdtempSync(path.join(tmpdir(), 'ui-release-ancestry-'))
    try {
      git(dir, ['init', '-b', 'main'])
      writeFileSync(path.join(dir, 'file.txt'), 'base\n')
      git(dir, ['add', 'file.txt'])
      git(dir, ['commit', '-m', 'base'])
      const mainSha = git(dir, ['rev-parse', 'HEAD'])
      git(dir, ['update-ref', 'refs/remotes/origin/main', mainSha])

      // Maintenance branch release/0.2 with a hotfix commit not on main
      git(dir, ['checkout', '-b', 'release/0.2'])
      writeFileSync(path.join(dir, 'file.txt'), 'hotfix\n')
      git(dir, ['add', 'file.txt'])
      git(dir, ['commit', '-m', 'hotfix'])
      const hotfixSha = git(dir, ['rev-parse', 'HEAD'])
      git(dir, ['update-ref', 'refs/remotes/origin/release/0.2', hotfixSha])

      // Arbitrary release/temp branch (must be rejected even when origin/release/* is enabled)
      git(dir, ['checkout', '-b', 'release/temp', mainSha])
      writeFileSync(path.join(dir, 'file.txt'), 'temp\n')
      git(dir, ['add', 'file.txt'])
      git(dir, ['commit', '-m', 'temp'])
      const tempSha = git(dir, ['rev-parse', 'HEAD'])
      git(dir, ['update-ref', 'refs/remotes/origin/release/temp', tempSha])

      // Unreviewed feature branch
      git(dir, ['checkout', '-b', 'feature/unreviewed', mainSha])
      writeFileSync(path.join(dir, 'file.txt'), 'unreviewed\n')
      git(dir, ['add', 'file.txt'])
      git(dir, ['commit', '-m', 'unreviewed'])
      const featureSha = git(dir, ['rev-parse', 'HEAD'])
      git(dir, ['update-ref', 'refs/remotes/origin/feature/unreviewed', featureSha])

      const allowed = parseAllowedRefs(['--allowed-refs', 'origin/main,origin/release/*'])
      expect(allowed).toEqual(['origin/main', 'origin/release/*'])

      const resolved = resolveAllowedRefs(allowed, dir)
      expect(resolved).toContain('refs/remotes/origin/release/0.2')
      expect(resolved).not.toContain('refs/remotes/origin/release/temp')

      expect(checkCommitAncestry(allowed, { cwd: dir, commit: mainSha }).ok).toBe(true)
      expect(checkCommitAncestry(allowed, { cwd: dir, commit: hotfixSha }).ok).toBe(true)
      expect(checkCommitAncestry(['origin/main'], { cwd: dir, commit: hotfixSha }).ok).toBe(false)
      expect(checkCommitAncestry(allowed, { cwd: dir, commit: tempSha }).ok).toBe(false)

      const rejected = checkCommitAncestry(allowed, { cwd: dir, commit: featureSha })
      expect(rejected.ok).toBe(false)
      expect(rejected.error).toMatch(/not reachable/)

      expect(() => resolveAllowedRefs(['origin/release/temp'], dir)).toThrow(/invalid maintenance branch ref/)
      expect(() => parseAllowedRefs(['--allowed-refs', '--bad'])).toThrow(/requires a non-empty/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('release.yml OIDC and injection guardrails', () => {
  it('enforces tokenless OIDC, npm@11.21.3, refs/heads/main, dry-run isolation, origin/main default, and zero inputs.* shell interpolation', () => {
    const workflow = readFileSync(path.join(repoRoot, '.github/workflows/release.yml'), 'utf8')
    expect(workflow).not.toMatch(/\bNPM_TOKEN\b/)
    expect(workflow).toContain("NODE_AUTH_TOKEN: ''")
    expect(workflow).toContain('npm@11.21.3')
    expect(workflow).not.toContain('npm@11.9.0')
    expect(workflow).toContain('id-token: write')
    expect(workflow).toContain('environment: npm')
    expect(workflow).toContain('workflow_dispatch:')
    expect(workflow).not.toContain('rollback-and-deprecate')
    expect(workflow).not.toMatch(/^\s+-\s+deprecate\s*$/m)
    expect(workflow).toContain('--allowed-refs origin/main\n')
    expect(workflow).not.toContain('--allowed-refs origin/main,origin/release/*')

    // Parse top-level job blocks under jobs: to verify per-job security boundaries.
    const jobsMatch = workflow.split(/^jobs:\s*$/m)[1]
    expect(jobsMatch).toBeTruthy()
    const jobBlocks = new Map()
    let currentJob = null
    for (const line of jobsMatch.split(/\r?\n/)) {
      const m = /^  ([a-z0-9-]+):\s*$/.exec(line)
      if (m) {
        currentJob = m[1]
        jobBlocks.set(currentJob, [])
      } else if (currentJob) {
        jobBlocks.get(currentJob).push(line)
      }
    }

    for (const dispatchJob of ['recover-dry-run', 'recover', 'annotate-release-dry-run', 'annotate-deprecated-release']) {
      const body = jobBlocks.get(dispatchJob)?.join('\n') ?? ''
      expect(body, `${dispatchJob} must exist`).toBeTruthy()
      expect(body, `${dispatchJob} must restrict to refs/heads/main`).toContain("github.ref == 'refs/heads/main'")
    }

    const recoverDryRun = jobBlocks.get('recover-dry-run').join('\n')
    expect(recoverDryRun).not.toContain('environment: npm')
    expect(recoverDryRun).not.toContain('id-token: write')

    const annotateDryRun = jobBlocks.get('annotate-release-dry-run').join('\n')
    expect(annotateDryRun).not.toContain('environment: npm')
    expect(annotateDryRun).not.toContain('id-token: write')
    expect(annotateDryRun).not.toContain('contents: write')

    // Extract every run: scalar/block and ensure no inputs.* interpolation appears inside shell scripts.
    const lines = workflow.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)(?:-\s*)?run:\s*(.*)$/.exec(lines[i])
      if (!m) continue
      const indent = m[1].length + (lines[i].trimStart().startsWith('-') ? 2 : 0)
      const inline = m[2].trim()
      if (inline && !inline.startsWith('|') && !inline.startsWith('>')) {
        expect(inline).not.toMatch(/\$\{\{\s*(?:github\.event\.)?inputs\./)
        continue
      }
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') continue
        const curIndent = lines[j].length - lines[j].trimStart().length
        if (curIndent <= indent) break
        expect(lines[j]).not.toMatch(/\$\{\{\s*(?:github\.event\.)?inputs\./)
      }
    }
  })
})
