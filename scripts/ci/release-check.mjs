// Release preflight, run locally (`npm run release:check`) and by release.yml.
//   - the tag (if any) is v<package.json version>
//   - client/client.js was rebuilt for this version
//   - CHANGELOG.md has a section for this version
//   - commit ancestry (when --main-ref or --allowed-refs is provided)
//
// Usage: node scripts/ci/release-check.mjs [--tag v1.2.3] [--main-ref origin/main] [--allowed-refs origin/main,origin/release/*] [--notes <out-file>]
//   --tag defaults to $GITHUB_REF_NAME when it starts with "v".
//   --notes writes this version's changelog section (the GitHub Release body).
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { execFileSync } from 'node:child_process'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const MAINTENANCE_PREFIX_RE = /(?:^|\/)release\//
const FULL_MAINTENANCE_REF_RE = /^refs\/(?:remotes\/[^/]+|heads)\/release\/\d+\.\d+$/
const SHORT_MAINTENANCE_REF_RE = /^(?:[^/]+\/)?release\/\d+\.\d+$/

export function isValidMaintenanceRef(ref) {
  if (typeof ref !== 'string') return false
  return ref.startsWith('refs/') ? FULL_MAINTENANCE_REF_RE.test(ref) : SHORT_MAINTENANCE_REF_RE.test(ref)
}

export function parseAllowedRefs(argv = process.argv.slice(2)) {
  const refs = []
  let sawFlag = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--main-ref' || argv[i] === '--allowed-refs') {
      sawFlag = true
      const raw = argv[i + 1]
      if (!raw || raw.startsWith('-')) {
        throw new Error(`${argv[i]} requires a non-empty ref value`)
      }
      i++
      for (const part of raw.split(',')) {
        const trimmed = part.trim()
        if (!trimmed) continue
        if (trimmed.startsWith('-')) throw new Error(`invalid allowed ref pattern: ${trimmed}`)
        refs.push(trimmed)
      }
    }
  }
  if (sawFlag && refs.length === 0) throw new Error('no valid refs supplied to --main-ref / --allowed-refs')
  return [...new Set(refs)]
}

export function resolveAllowedRefs(patterns, cwd = root) {
  const resolved = []
  for (const pattern of patterns) {
    if (!pattern || pattern.startsWith('-')) throw new Error(`invalid allowed ref pattern: ${pattern}`)
    if (/[*?[\]]/.test(pattern)) {
      const refPattern = pattern.startsWith('refs/') ? pattern : `refs/remotes/${pattern}`
      const enforceMaintenanceNaming = MAINTENANCE_PREFIX_RE.test(pattern)
      const out = execFileSync('git', ['for-each-ref', '--format=%(refname)', refPattern], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      for (const line of out.split(/\r?\n/)) {
        const ref = line.trim()
        if (!ref) continue
        if (enforceMaintenanceNaming && !FULL_MAINTENANCE_REF_RE.test(ref)) continue
        resolved.push(ref)
      }
    } else {
      if (MAINTENANCE_PREFIX_RE.test(pattern) && !isValidMaintenanceRef(pattern)) {
        throw new Error(`invalid maintenance branch ref "${pattern}": expected release/<major>.<minor>`)
      }
      resolved.push(pattern)
    }
  }
  return [...new Set(resolved)]
}

export function checkCommitAncestry(patterns, { cwd = root, commit = 'HEAD' } = {}) {
  if (!patterns || patterns.length === 0) return { ok: true, matchedRef: null, checkedRefs: [] }
  const candidates = resolveAllowedRefs(patterns, cwd)
  for (const ref of candidates) {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', commit, ref], { cwd, stdio: 'ignore' })
      return { ok: true, matchedRef: ref, checkedRefs: candidates }
    } catch {
      // Try next allowed ref.
    }
  }
  return {
    ok: false,
    matchedRef: null,
    checkedRefs: candidates,
    error: `release commit is not reachable from any allowed ref (${patterns.join(', ')})`,
  }
}

/** Body of `## [version]` up to the next `## ` heading, or undefined. */
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(l => new RegExp(`^## \\[?${version.replace(/[.+]/g, '\\$&')}\\]?(\\s|$)`).test(l))
  if (start < 0) return undefined
  const end = lines.findIndex((l, i) => i > start && /^## /.test(l))
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n')
}

function main(argv = process.argv.slice(2)) {
  const read = f => readFileSync(path.join(root, f), 'utf8')
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  const pkg = JSON.parse(read('package.json'))
  const errors = []

  if (!semver.valid(pkg.version)) errors.push(`package.json version "${pkg.version}" is not valid semver`)

  const tag = arg('--tag') ?? (process.env.GITHUB_REF_NAME?.startsWith('v') ? process.env.GITHUB_REF_NAME : undefined)
  if (tag !== undefined && tag !== `v${pkg.version}`) errors.push(`tag ${tag} does not match package.json version ${pkg.version} (expected v${pkg.version})`)

  // Release runners fetch full history and allowed branches before supplying this option.
  let allowedRefs = []
  try {
    allowedRefs = parseAllowedRefs(argv)
  } catch (error) {
    errors.push(error.message)
  }
  if (allowedRefs.length > 0) {
    const ancestry = checkCommitAncestry(allowedRefs, { cwd: root })
    if (!ancestry.ok) errors.push(ancestry.error)
  }

  const banner = read('client/client.js').split('\n', 1)[0]
  if (!banner.includes(`${pkg.name} ${pkg.version} `)) errors.push(`client/client.js was built for another version (${banner.slice(0, 80)}…) — run npm run build`)

  // The standalone renderer is a public package export. Assert that a publish
  // cannot succeed while the required prebuilt offline artifact is absent.
  const rendererPath = path.join(root, 'renderer/renderer.js')
  if (!existsSync(rendererPath)) {
    errors.push('renderer/renderer.js is missing — run npm run build and commit it')
  } else {
    const rendererCode = readFileSync(rendererPath, 'utf8')
    const expectedApi = ['DshIntelligentUiRenderer', 'mount', 'render', 'setTheme', 'dispose']
    if (statSync(rendererPath).size < 50_000 || !expectedApi.every(symbol => rendererCode.includes(symbol))) {
      errors.push('renderer/renderer.js is incomplete or does not expose the expected API')
    }
  }

  const notes = changelogSection(read('CHANGELOG.md'), pkg.version)
  if (notes === undefined) errors.push(`CHANGELOG.md has no "## [${pkg.version}]" section`)
  else if (!notes.trim()) errors.push(`CHANGELOG.md section for ${pkg.version} is empty`)

  if (errors.length) {
    for (const e of errors) console.error(`::error::${e}`)
    process.exit(1)
  }
  const out = arg('--notes')
  if (out) writeFileSync(out, `${notes.trim()}\n`)
  console.log(`release ${pkg.name}@${pkg.version} OK${tag ? ` (tag ${tag})` : ''}${semver.prerelease(pkg.version) ? ' — prerelease, npm dist-tag "next"' : ''}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
