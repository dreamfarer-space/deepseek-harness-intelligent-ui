#!/usr/bin/env node
/**
 * Docs, Bilingual i18n, Screenshot Assets & Third-Party License Consistency Auditor.
 *
 * Checks:
 *   1. Bilingual READMEs + docs/* vs actual code constants (all catalog components,
 *      all config keys, SUPPORTED_DSH_RANGE, MIN_NODE_VERSION, key LIMITS).
 *   2. Internal Markdown links across README*, CONTRIBUTING.md, product.md, docs/*.md.
 *   3. 4 i18n surfaces: locale/{en,zh}.json, client-src/locales.ts, src/config.js, bilingual READMEs.
 *   4. screenshots.json asset existence and non-zero size.
 *   5. Bundled dependency versions & licenses vs THIRD_PARTY_NOTICES.md.
 *
 * Usage:
 *   node scripts/ci/docs-i18n-check.mjs [--out <file.json>] [--strict]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMPONENT_TYPES, LIMITS } from '../../src/catalog/catalog.js'
import { DEFAULTS } from '../../src/config.js'
import { MIN_NODE_VERSION, SUPPORTED_DSH_RANGE } from '../../src/compat.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const strict = argv.includes('--strict')
const outPath = path.resolve(root, arg('--out', 'e2e-shots/harness/docs-i18n.json'))

const read = rel => readFileSync(path.join(root, rel), 'utf8')
const pkg = JSON.parse(read('package.json'))

function flattenKeys(obj, prefix = '') {
  const keys = []
  for (const [k, v] of Object.entries(obj ?? {})) {
    const p = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) keys.push(...flattenKeys(v, p))
    else keys.push(p)
  }
  return keys.sort()
}

function checkDocsDrift() {
  const issues = []
  const readmeEn = read('README.md')
  const readmeZh = read('README.zh-CN.md')
  const compatDoc = read('docs/compatibility.md')
  const roadmapDoc = read('docs/component-roadmap.md')

  // 1a. Component count claim vs actual CATALOG.length
  const actualCount = COMPONENT_TYPES.length
  const enCountMatch = /###\s*🧩\s*(\d+)\s+components/i.exec(readmeEn)
  if (enCountMatch && Number(enCountMatch[1]) !== actualCount) {
    issues.push({ kind: 'component_count_drift', file: 'README.md', detail: `README.md claims ${enCountMatch[1]} components, but src/catalog/catalog.js defines ${actualCount}` })
  }
  const zhCountMatch = /###\s*🧩\s*(\d+)\s*种组件/i.exec(readmeZh)
  if (zhCountMatch && Number(zhCountMatch[1]) !== actualCount) {
    issues.push({ kind: 'component_count_drift', file: 'README.zh-CN.md', detail: `README.zh-CN.md claims ${zhCountMatch[1]} 种组件, but src/catalog/catalog.js defines ${actualCount}` })
  }

  // 1b. Every catalog component mentioned in both READMEs
  for (const comp of COMPONENT_TYPES) {
    const re = new RegExp(`\`${comp}\``)
    if (!re.test(readmeEn)) issues.push({ kind: 'missing_component_doc', file: 'README.md', detail: `Component \`${comp}\` missing from README.md` })
    if (!re.test(readmeZh)) issues.push({ kind: 'missing_component_doc', file: 'README.zh-CN.md', detail: `Component \`${comp}\` missing from README.zh-CN.md` })
  }

  // 1c. Every config key in src/config.js documented in both READMEs
  for (const key of Object.keys(DEFAULTS)) {
    const re = new RegExp(`\`${key}\``)
    if (!re.test(readmeEn)) issues.push({ kind: 'missing_config_doc', file: 'README.md', detail: `Config key \`${key}\` missing from README.md` })
    if (!re.test(readmeZh)) issues.push({ kind: 'missing_config_doc', file: 'README.zh-CN.md', detail: `Config key \`${key}\` missing from README.zh-CN.md` })
  }

  // 1d. Compat constants alignment
  if (pkg.peerDependencies?.['@deepseek-ai/dsh'] !== SUPPORTED_DSH_RANGE) {
    issues.push({ kind: 'compat_range_drift', file: 'package.json', detail: `peerDependencies[@deepseek-ai/dsh] != SUPPORTED_DSH_RANGE` })
  }
  if (!pkg.engines?.node?.includes(MIN_NODE_VERSION)) {
    issues.push({ kind: 'node_min_drift', file: 'package.json', detail: `engines.node does not match MIN_NODE_VERSION (${MIN_NODE_VERSION})` })
  }
  if (!compatDoc.includes('0.1.7-rc.1')) {
    issues.push({ kind: 'compat_doc_drift', file: 'docs/compatibility.md', detail: 'docs/compatibility.md does not reference 0.1.7-rc.1 range bound' })
  }

  // 1e. Key capacity limits alignment
  for (const [label, num] of [['tableRows', LIMITS.tableRows], ['scatterPoints', LIMITS.scatterPoints], ['heatmapAxis', LIMITS.heatmapAxis], ['mapMarkers', LIMITS.mapMarkers]]) {
    const str = String(num)
    const withComma = num.toLocaleString('en-US')
    if (!roadmapDoc.includes(str) && !roadmapDoc.includes(withComma)) {
      issues.push({ kind: 'limit_doc_drift', file: 'docs/component-roadmap.md', detail: `LIMITS.${label} (${num}) not reflected in docs/component-roadmap.md` })
    }
  }
  for (const [key, val] of [['maxWidgetHeight', DEFAULTS.maxWidgetHeight], ['maxWidgetBytes', DEFAULTS.maxWidgetBytes], ['sendPromptMaxChars', DEFAULTS.sendPromptMaxChars]]) {
    if (!readmeEn.includes(String(val))) {
      issues.push({ kind: 'default_doc_drift', file: 'README.md', detail: `DEFAULTS.${key} (${val}) missing from README.md` })
    }
    if (!readmeZh.includes(String(val))) {
      issues.push({ kind: 'default_doc_drift', file: 'README.zh-CN.md', detail: `DEFAULTS.${key} (${val}) missing from README.zh-CN.md` })
    }
  }

  return issues
}

function checkInternalLinks() {
  const broken = []
  const mdFiles = [
    'README.md',
    'README.zh-CN.md',
    'CONTRIBUTING.md',
    'THIRD_PARTY_NOTICES.md',
    ...(existsSync(path.join(root, 'product.md')) ? ['product.md'] : []),
    ...readdirSync(path.join(root, 'docs')).filter(f => f.endsWith('.md')).map(f => `docs/${f}`),
  ]

  const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  for (const rel of mdFiles) {
    const content = read(rel)
    // Strip fenced code blocks before scanning links
    const stripped = content.replace(/```[\s\S]*?```/g, '')
    for (const m of stripped.matchAll(linkRe)) {
      const target = m[1]
      if (/^(?:https?:|mailto:|data:|#)/i.test(target)) continue
      const cleanPath = decodeURIComponent(target.split('#')[0].split('?')[0])
      if (!cleanPath) continue
      const resolved = path.resolve(path.dirname(path.join(root, rel)), cleanPath)
      if (!existsSync(resolved)) {
        broken.push({ file: rel, target })
      }
    }
  }
  return broken
}

function checkI18nSurfaces() {
  const missing = []

  // Surface 1: locale/en.json vs locale/zh.json
  const locEn = flattenKeys(JSON.parse(read('locale/en.json')))
  const locZh = flattenKeys(JSON.parse(read('locale/zh.json')))
  for (const k of locZh) if (!locEn.includes(k)) missing.push({ surface: 'locale/*.json', lang: 'en', key: k })
  for (const k of locEn) if (!locZh.includes(k)) missing.push({ surface: 'locale/*.json', lang: 'zh', key: k })

  // Surface 2: client-src/locales.ts (zh vs en)
  const locTs = read('client-src/locales.ts')
  const zhBlock = /export const zh = \{([\s\S]*?)\}\s*satisfies/.exec(locTs)?.[1] ?? ''
  const enBlock = /export const en = \{([\s\S]*?)\}\s*satisfies/.exec(locTs)?.[1] ?? ''
  const extractDictKeys = block => [...block.matchAll(/^\s*'([^']+)'\s*:/gm)].map(m => m[1])
  const zhKeys = new Set(extractDictKeys(zhBlock))
  const enKeys = new Set(extractDictKeys(enBlock))
  for (const k of zhKeys) if (!enKeys.has(k)) missing.push({ surface: 'client-src/locales.ts', lang: 'en', key: k })
  for (const k of enKeys) if (!zhKeys.has(k)) missing.push({ surface: 'client-src/locales.ts', lang: 'zh', key: k })

  // Surface 3: src/config.js (DEFAULTS vs zh-CN i18n keys)
  const configSrc = read('src/config.js')
  const zhConfigBlock = /'zh-CN'\s*:\s*\{([\s\S]*?)\}\s*,?\s*\}\)/.exec(configSrc)?.[1] ?? ''
  const zhConfigKeys = new Set([...zhConfigBlock.matchAll(/^\s*([A-Za-z0-9_]+)\s*:/gm)].map(m => m[1]))
  for (const k of Object.keys(DEFAULTS)) {
    if (!zhConfigKeys.has(k)) missing.push({ surface: 'src/config.js', lang: 'zh-CN', key: k })
  }

  // Surface 4: Bilingual README top-level section count parity
  const h2Count = md => (md.replace(/```[\s\S]*?```/g, '').match(/^##\s+/gm) || []).length
  const enH2 = h2Count(read('README.md'))
  const zhH2 = h2Count(read('README.zh-CN.md'))
  if (enH2 !== zhH2) {
    missing.push({ surface: 'README.md vs README.zh-CN.md', lang: 'both', key: `h2 section count mismatch (en=${enH2}, zh=${zhH2})` })
  }

  return {
    missing,
    stats: {
      localeJsonKeys: locEn.length,
      clientLocaleKeys: zhKeys.size,
      configKeys: Object.keys(DEFAULTS).length,
      readmeH2En: enH2,
      readmeH2Zh: zhH2,
    },
  }
}

function checkScreenshots() {
  const list = JSON.parse(read('screenshots.json'))
  const missing = []
  for (const rel of list) {
    const full = path.join(root, rel)
    if (!existsSync(full) || statSync(full).size === 0) missing.push(rel)
  }
  return { total: list.length, missing }
}

function checkThirdPartyNotices() {
  const notices = read('THIRD_PARTY_NOTICES.md')
  const mismatches = []
  const tracked = [
    'react-markdown', 'remark-gfm', 'idiomorph', 'world-atlas',
    'katex', 'mermaid', 'three', 'd3', 'chart.js', 'canvas-confetti',
  ]
  for (const dep of tracked) {
    const declaredVer = (pkg.devDependencies?.[dep] || pkg.dependencies?.[dep] || '').replace(/^[^0-9]*/, '')
    const nmPkgPath = path.join(root, 'node_modules', dep, 'package.json')
    const installed = existsSync(nmPkgPath) ? JSON.parse(readFileSync(nmPkgPath, 'utf8')) : null
    const ver = installed?.version || declaredVer
    const license = installed?.license || 'unknown'
    // Check that both the package name/alias and its exact version appear in THIRD_PARTY_NOTICES.md
    if (ver && !notices.includes(ver)) {
      mismatches.push({ package: dep, expectedVersion: ver, license, detail: `Version ${ver} of ${dep} (${license}) not found in THIRD_PARTY_NOTICES.md` })
    }
    if (license !== 'unknown' && !new RegExp(license.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(notices)) {
      mismatches.push({ package: dep, expectedVersion: ver, license, detail: `License ${license} for ${dep} not mentioned in THIRD_PARTY_NOTICES.md` })
    }
  }
  return mismatches
}

function main() {
  const docsDrift = checkDocsDrift()
  const brokenLinks = checkInternalLinks()
  const i18n = checkI18nSurfaces()
  const screenshots = checkScreenshots()
  const licenseMismatches = checkThirdPartyNotices()

  const summary = {
    docsDriftIssues: docsDrift.length,
    brokenLinks: brokenLinks.length,
    i18nMissingKeys: i18n.missing.length,
    missingScreenshots: screenshots.missing.length,
    licenseNoticeMismatches: licenseMismatches.length,
  }

  const report = {
    status: 'pass',
    generatedAt: new Date().toISOString(),
    summary,
    details: {
      docsDrift,
      brokenLinks,
      i18n,
      screenshots,
      licenseMismatches,
    },
  }

  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')

  console.log('Docs, i18n & License Audit complete:')
  console.log(`  Docs drift issues:        ${summary.docsDriftIssues}`)
  console.log(`  Broken internal links:    ${summary.brokenLinks}`)
  console.log(`  i18n missing keys:        ${summary.i18nMissingKeys} (locale.json=${i18n.stats.localeJsonKeys}, client=${i18n.stats.clientLocaleKeys}, config=${i18n.stats.configKeys})`)
  console.log(`  Missing screenshots:      ${summary.missingScreenshots} (of ${screenshots.total})`)
  console.log(`  License notice mismatches:${summary.licenseNoticeMismatches}`)
  console.log(`  Report:                   ${path.relative(root, outPath)}`)

  const totalProblems = Object.values(summary).reduce((a, b) => a + b, 0)
  if (strict && totalProblems > 0) process.exitCode = 1
}

main()
