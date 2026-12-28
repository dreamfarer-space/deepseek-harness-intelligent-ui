import { readFileSync } from 'node:fs'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'
import { describe, expect, it } from 'vitest'
import { SUPPORTED_CORDIS_RANGE, SUPPORTED_DSH_RANGE, TESTED_DSH_VERSIONS, minNodeVersionForDsh, nodeRangeForDsh } from '../src/compat.js'
import semver from 'semver'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const lockfile = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))

const ORDINARY_NPM_DSH_VERSIONS = [...new Set([
  ...TESTED_DSH_VERSIONS,
  '0.2.3-alpha.1', '0.2.3-alpha.2', '0.2.3-alpha.3', '0.2.3-alpha.4', '0.2.3-rc.1',
  '0.2.4-alpha.1', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0', '0.3.1-alpha.1', '0.3.2-alpha.1',
  '0.4.0-alpha.1', '0.4.0-rc.1', '0.4.0', '0.4.1-alpha.1', '0.4.2-alpha.1',
])]

const GATE_ACCEPTED_DSH_VERSIONS = [...new Set([
  ...TESTED_DSH_VERSIONS,
  '0.2.0-rc.3', '0.2.2-rc.1', '0.2.3-alpha.1', '0.2.3-alpha.2', '0.2.3-alpha.3', '0.2.3-alpha.4',
  '0.2.9', '0.3.0-alpha.1', '0.3.0-rc.1', '0.3.0', '0.3.9',
  '0.4.0-alpha.1', '0.4.0-rc.1', '0.4.0', '0.4.9',
])]

describe('DSH compatibility range', () => {
  it('package.json and package-lock.json dsh and cordis peers match SUPPORTED_DSH_RANGE / SUPPORTED_CORDIS_RANGE', () => {
    const dshPeers = Object.entries(manifest.peerDependencies)
      .filter(([name]) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))
    expect(dshPeers.length).toBeGreaterThan(0)
    for (const [, range] of dshPeers) expect(range).toBe(SUPPORTED_DSH_RANGE)
    expect(manifest.peerDependencies['@deepseek-ai/cordis']).toBe(SUPPORTED_CORDIS_RANGE)
    expect(lockfile.packages?.['']?.peerDependencies).toEqual(manifest.peerDependencies)
  })

  it.each(['4.0.4', '4.0.5-alpha.1', '4.0.6-alpha.1', '4.0.6', '4.1.0-alpha.1', '4.1.0', '4.1.2', '4.2.0-alpha.4', '4.2.0-rc.1', '4.2.0', '4.2.1-alpha.1', '4.2.1', '4.2.2-alpha.3', '4.2.2-alpha.4', '4.3.0-alpha.1', '4.3.0', '4.3.1-alpha.1', '4.4.0-alpha.1'])('ordinary npm peer semver accepts @deepseek-ai/cordis %s', (ver) => {
    expect(semver.satisfies(ver, manifest.peerDependencies['@deepseek-ai/cordis'])).toBe(true)
  })

  it.each(['4.0.3', '5.0.0-0', '5.0.0-alpha.1', '5.0.0'])('peer semver refuses @deepseek-ai/cordis %s', (ver) => {
    expect(semver.satisfies(ver, manifest.peerDependencies['@deepseek-ai/cordis'])).toBe(false)
    expect(semver.satisfies(ver, manifest.peerDependencies['@deepseek-ai/cordis'], { includePrerelease: true })).toBe(false)
  })

  // The real install-time gate DSH runs before it adds a plugin to a profile.
  it.each(ORDINARY_NPM_DSH_VERSIONS)('ordinary npm peer semver accepts DSH %s', (runtime) => {
    expect(semver.satisfies(runtime, SUPPORTED_DSH_RANGE)).toBe(true)
  })

  it.each(['0.1.7-rc.0', '0.5.0-0', '0.5.0-alpha.1', '0.5.0', '1.0.0'])('ordinary npm peer semver refuses DSH %s', (runtime) => {
    expect(semver.satisfies(runtime, SUPPORTED_DSH_RANGE)).toBe(false)
  })

  it.each(GATE_ACCEPTED_DSH_VERSIONS)('DSH %s accepts the plugin', (runtime) => {
    expect(evaluatePluginCompatibility(manifest, {}, runtime)).toBeUndefined()
  })

  it.each(['0.1.5-rc.3', '0.1.6-alpha.2', '0.5.0-0', '0.5.0-alpha.1', '0.5.0', '1.0.0'])('DSH %s refuses the plugin', (runtime) => {
    const issue = evaluatePluginCompatibility(manifest, {}, runtime)
    expect(issue?.exempted).toBe(false)
    expect(Object.keys(issue.requirements ?? issue.peers)).toContain('@deepseek-ai/dsh')
  })

  it('keeps the package installable without a build step', () => {
    expect(manifest.scripts.prepare).toBeUndefined()
    expect(manifest.scripts.postinstall).toBeUndefined()
    expect(manifest.files).toEqual(expect.arrayContaining(['bin', 'src', 'client', 'locale', 'cordis.patch.yml']))
  })

  it('bundle patch and client banner use the package name and version', () => {
    expect(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')).toMatch(new RegExp(`name: ${manifest.name}\\s`))
    const banner = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8').split('\n', 2).join('\n')
    expect(banner).toContain(`${manifest.name} ${manifest.version}`)
    expect(banner).toContain(`id: ${JSON.stringify(manifest.name)}`)
  })

  it('returns the DSH-specific minimum Node.js version and range across DSH 0.1.7–0.4.x', () => {
    expect(minNodeVersionForDsh('0.1.7-rc.2')).toBe('22.13.0')
    expect(minNodeVersionForDsh('0.2.1-rc.5')).toBe('22.13.0')
    expect(minNodeVersionForDsh('0.2.2-alpha.2')).toBe('24.9.0')
    expect(minNodeVersionForDsh('0.2.2-rc.5')).toBe('24.9.0')
    expect(minNodeVersionForDsh('0.2.3-alpha.1')).toBe('24.9.0')
    expect(minNodeVersionForDsh('0.2.3-alpha.2')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.2.3-alpha.4')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.3.0-alpha.1')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.3.0-rc.1')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.3.0-rc.5')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.4.0-alpha.1')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.4.0-alpha.2')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.4.0-alpha.3')).toBe('24.22.3')
    expect(minNodeVersionForDsh('0.4.0-rc.1')).toBe('24.22.3')
    expect(minNodeVersionForDsh(null)).toBe('22.13.0')

    expect(nodeRangeForDsh('0.1.7-rc.2')).toBe('>=22.13.0')
    expect(nodeRangeForDsh('0.2.2-rc.5')).toBe('>=24.9.0')
    expect(nodeRangeForDsh('0.2.3-alpha.1')).toBe('>=24.9.0')
    expect(nodeRangeForDsh('0.2.3-alpha.2')).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRangeForDsh('0.3.0-rc.1')).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRangeForDsh('0.3.0-rc.5')).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRangeForDsh('0.4.0-alpha.1')).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRangeForDsh('0.4.0-alpha.3')).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRangeForDsh('0.4.0-rc.1')).toBe('^24.22.3 || >=26.13.1')
    expect(nodeRangeForDsh(null)).toBe('>=22.13.0')
  })
})
