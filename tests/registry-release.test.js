import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  formatDeprecatedReleaseNotes,
  planOrRunDeprecate,
  planOrRunDistTag,
  planOrRunRecovery,
  readArchive,
  resolvePublishDistTag,
  verifyPublished,
  verifyRollbackTarget,
} from '../scripts/ci/registry-release.mjs'
import { checkCommitAncestry, parseAllowedRefs } from '../scripts/ci/release-check.mjs'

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
    for await (const chunk of create({ cwd: dir, prefix: 'package/', portable: true, gzip: true, noDirRecurse: true }, Object.keys(files))) chunks.push(chunk)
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
  })

  it('selects publish dist-tag explicitly and for maintenance-branch hotfixes', () => {
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: true, mainVersion: '0.2.18' })).toBe('latest')
    expect(resolvePublishDistTag({ version: '0.3.0-rc.1', onMain: true, mainVersion: '0.3.0-rc.1' })).toBe('next')
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: false, mainVersion: '0.3.0' })).toBe('release-0.2')
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: false, mainVersion: '0.2.17' })).toBe('latest')
    expect(resolvePublishDistTag({ version: '0.2.18', onMain: true, explicitTag: 'lts' })).toBe('lts')
    expect(() => resolvePublishDistTag({ version: '0.2.18', explicitTag: '0.2.18' })).toThrow(/invalid dist-tag/)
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

  it('runs a zero-mutation --dry-run dist-tag rollback drill and rejects non-empty NODE_AUTH_TOKEN', async () => {
    const bytes = await archive()
    const runFn = vi.fn()
    const lookupFn = vi.fn().mockResolvedValue(metadata(bytes))
    const fetchFn = vi.fn().mockImplementation((_url, json) => Promise.resolve(json ? evidence(bytes) : bytes))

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
    expect(plan.command).toEqual([
      'npm', 'dist-tag', 'add', `${expected.name}@${expected.version}`, 'latest', '--registry', 'https://registry.npmjs.org',
    ])
    expect(runFn).not.toHaveBeenCalled()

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

  it('runs a zero-mutation --dry-run rollback-and-deprecate drill and guards identical versions', async () => {
    const bytes = await archive()
    const runFn = vi.fn()
    const lookupFn = vi.fn().mockImplementation(spec => {
      if (spec === `${expected.name}@0.2.1`) return Promise.resolve(metadata(bytes))
      if (spec === `${expected.name}@0.2.2`) return Promise.resolve({ name: expected.name, version: '0.2.2' })
      return Promise.resolve(null)
    })
    const fetchFn = vi.fn().mockImplementation((_url, json) => Promise.resolve(json ? evidence(bytes) : bytes))

    const result = await planOrRunRecovery({
      action: 'rollback-and-deprecate',
      targetVersion: '0.2.1',
      brokenVersion: '0.2.2',
      distTag: 'latest',
      reason: 'Regression in 0.2.2; please use 0.2.1',
      dryRun: true,
      env: { NODE_AUTH_TOKEN: '' },
      pkg: samplePkg,
      lookupFn,
      fetchFn,
      runFn,
    })

    expect(result.dryRun).toBe(true)
    expect(result.steps).toHaveLength(2)
    expect(result.steps[0].action).toBe('dist-tag')
    expect(result.steps[1].action).toBe('deprecate')
    expect(runFn).not.toHaveBeenCalled()

    await expect(planOrRunRecovery({
      action: 'rollback-and-deprecate',
      targetVersion: '0.2.1',
      brokenVersion: '0.2.1',
      reason: 'Regression in 0.2.1; please roll back',
      dryRun: true,
      env: { NODE_AUTH_TOKEN: '' },
      pkg: samplePkg,
      lookupFn,
      fetchFn,
      runFn,
    })).rejects.toThrow(/must differ/)

    await expect(planOrRunDeprecate({
      version: '0.2.99',
      reason: 'Missing version should fail closed',
      dryRun: true,
      env: { NODE_AUTH_TOKEN: '' },
      pkg: samplePkg,
      lookupFn,
      runFn,
    })).rejects.toThrow(/missing on npm/)
  })

  it('prepends an idempotent deprecation warning banner to GitHub Release notes without touching assets', () => {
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

    const runFn = vi.fn().mockReturnValue(JSON.stringify({ body: original }))
    const dry = annotateDeprecatedRelease({
      version: '0.2.18',
      reason: 'Regression in 0.2.18; rolled back to 0.2.17',
      targetVersion: '0.2.17',
      dryRun: true,
      repository: 'dreamfarer-space/deepseek-harness-intelligent-ui',
      runFn,
    })
    expect(dry.dryRun).toBe(true)
    expect(runFn).toHaveBeenCalledTimes(1)
    expect(runFn).toHaveBeenCalledWith('gh', ['api', 'repos/dreamfarer-space/deepseek-harness-intelligent-ui/releases/tags/v0.2.18'])
  })
})

describe('release-check maintenance-branch ancestry guard', () => {
  const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

  it('accepts commits on origin/main or origin/release/* and fails closed on unreviewed branches', () => {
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

      // Unreviewed feature branch
      git(dir, ['checkout', '-b', 'feature/unreviewed', mainSha])
      writeFileSync(path.join(dir, 'file.txt'), 'unreviewed\n')
      git(dir, ['add', 'file.txt'])
      git(dir, ['commit', '-m', 'unreviewed'])
      const featureSha = git(dir, ['rev-parse', 'HEAD'])
      git(dir, ['update-ref', 'refs/remotes/origin/feature/unreviewed', featureSha])

      const allowed = parseAllowedRefs(['--allowed-refs', 'origin/main,origin/release/*'])
      expect(allowed).toEqual(['origin/main', 'origin/release/*'])

      expect(checkCommitAncestry(allowed, { cwd: dir, commit: mainSha }).ok).toBe(true)
      expect(checkCommitAncestry(allowed, { cwd: dir, commit: hotfixSha }).ok).toBe(true)
      expect(checkCommitAncestry(['origin/main'], { cwd: dir, commit: hotfixSha }).ok).toBe(false)

      const rejected = checkCommitAncestry(allowed, { cwd: dir, commit: featureSha })
      expect(rejected.ok).toBe(false)
      expect(rejected.error).toMatch(/not reachable/)

      expect(() => parseAllowedRefs(['--allowed-refs', '--bad'])).toThrow(/requires a non-empty/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('release.yml OIDC and injection guardrails', () => {
  it('never interpolates workflow_dispatch inputs inside run blocks and keeps tokenless OIDC', () => {
    const workflow = readFileSync(path.join(repoRoot, '.github/workflows/release.yml'), 'utf8')
    expect(workflow).not.toMatch(/\bNPM_TOKEN\b/)
    expect(workflow).toContain("NODE_AUTH_TOKEN: ''")
    expect(workflow).toContain('npm@11.9.0')
    expect(workflow).toContain('id-token: write')
    expect(workflow).toContain('environment: npm')
    expect(workflow).toContain('workflow_dispatch:')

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
