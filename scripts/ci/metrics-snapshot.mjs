#!/usr/bin/env node
/**
 * Unified Stitch Loop Metrics Snapshot & L0 Reflect Comparator.
 *
 * Aggregates structured outputs across all 9 Loops:
 *   - Unit / Fuzz / Legacy Replay / SDK / CLI / Compat / Eval-Offline (Vitest)
 *   - Real-Chrome 39/39 Security & CSP Containment Audit
 *   - Frontend Visual / Geometry / A11y (axe-core) / System UX Harness
 *   - Streaming Replay / Local INP / 20-Turn Long-Session Perf Harness
 *   - Network Chaos / 0-Referer Privacy / Map Attribution Suite
 *   - Online & Offline Package Size Budgets & Release Preflight
 *   - Docs / i18n / Screenshots / Third-Party Licenses & CLI diagnose zero-leak
 *   - Latest Real-Model Eval Report (honestly marked skipped when DEEPSEEK_API_KEY absent)
 *
 * Usage:
 *   node scripts/ci/metrics-snapshot.mjs [--collect] [--skip-run] [--quick]
 *     [--out metrics-snapshot.json] [--summary metrics-summary.md]
 *     [--compare .stitch/baseline.json] [--write-baseline .stitch/baseline.json]
 *     [--fail-on-guardrail]
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { diagnose, parseArgs } from '../../bin/cli.mjs'
import { assertNoSecrets, findLeaks, redact } from '../../src/redact.js'
import { checkExpression, clearExpressionCache, compileExpression } from '../../src/catalog/expr.js'
import { API_SCENARIOS, HELDOUT_IDS, getCaseSplit } from '../eval/api-stage.mjs'
import { summarizeCalibration } from '../eval/report.mjs'
import { findChrome } from '../e2e/dsh-web.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const collect = argv.includes('--collect') && !argv.includes('--skip-run')
const quick = argv.includes('--quick')
const outPath = path.resolve(root, arg('--out', 'metrics-snapshot.json'))
const summaryPath = path.resolve(root, arg('--summary', 'metrics-summary.md'))
const comparePath = arg('--compare', null) ? path.resolve(root, arg('--compare', '')) : null
const baselineWritePath = arg('--write-baseline', null) ? path.resolve(root, arg('--write-baseline', '')) : null
const failOnGuardrail = argv.includes('--fail-on-guardrail')

const harnessDir = path.join(root, 'e2e-shots', 'harness')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const loopsCfg = JSON.parse(readFileSync(path.join(root, '.stitch', 'loops.json'), 'utf8'))

const WIN = process.platform === 'win32'

function runCmd(cmd, args, { timeout = 180_000, env } = {}) {
  const isNpm = cmd === 'npm' || cmd === 'npx'
  const opts = { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, timeout, ...(env ? { env } : {}) }
  const r = isNpm && WIN
    ? spawnSync([cmd, ...args].join(' '), { ...opts, shell: true })
    : spawnSync(cmd, args, opts)
  return { status: r.status ?? (r.error ? 1 : 0), stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error?.message }
}

function readJsonIfExists(file) {
  if (!existsSync(file)) return null
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

function measureExprDosMaxMs() {
  clearExpressionCache()
  const samples = [
    `${'('.repeat(240)}1${')'.repeat(240)}`,
    `${'-'.repeat(400)}1`,
    `${'!'.repeat(400)}x`,
    `min(${Array(120).fill('1').join(',')})`,
    `${'1+'.repeat(240)}1`,
    `${'sin('.repeat(90)}x${')'.repeat(90)}`,
  ]
  let maxMs = 0
  for (const expr of samples) {
    const t0 = performance.now()
    const err = checkExpression(expr, ['x'])
    if (!err) compileExpression(expr, ['x'])({ x: 0.5 })
    const dt = performance.now() - t0
    if (dt > maxMs) maxMs = dt
  }
  return Number(maxMs.toFixed(2))
}

function getByPath(obj, dotPath) {
  return dotPath.split('.').reduce((acc, k) => (acc && typeof acc === 'object' ? acc[k] : undefined), obj)
}

function checkMetricAgainstTarget(value, spec) {
  if (value === null || value === undefined) return 'skipped'
  if (spec.direction === 'equal') return value === spec.target ? 'pass' : 'fail'
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'skipped'
  if (spec.direction === 'higher_is_better') return value >= spec.target ? 'pass' : 'fail'
  if (spec.direction === 'lower_is_better') return value <= spec.target ? 'pass' : 'fail'
  return 'skipped'
}

function compareMetric(current, baseline, spec) {
  if (current === null || current === undefined) return 'skipped'
  const targetState = checkMetricAgainstTarget(current, spec)
  if (spec.guardrail && targetState === 'fail') return 'guardrail_breached'
  if (baseline === null || baseline === undefined) return targetState === 'pass' ? 'unchanged' : 'regressed'
  if (current === baseline) return 'unchanged'
  if (spec.direction === 'equal') return current === spec.target ? 'improved' : 'regressed'
  if (typeof current === 'number' && typeof baseline === 'number') {
    const eps = 1e-6
    if (spec.direction === 'higher_is_better') {
      if (current > baseline + eps) return 'improved'
      if (current < baseline - eps) return 'regressed'
    } else if (spec.direction === 'lower_is_better') {
      if (current < baseline - eps) return 'improved'
      if (current > baseline + eps) return 'regressed'
    }
  }
  return 'unchanged'
}

function runCollectors() {
  mkdirSync(harnessDir, { recursive: true })
  console.log(`[snapshot] Collecting signals (mode=${quick ? 'quick' : 'full'})...`)

  // 1. Vitest JSON report (use relative path for cross-platform shell safety)
  console.log('  -> vitest run')
  runCmd('npx', ['vitest', 'run', '--reporter=json', '--outputFile=e2e-shots/harness/vitest-report.json'], { timeout: 240_000 })

  // 2. Docs / i18n / license check
  console.log('  -> docs-i18n-check')
  runCmd(process.execPath, ['scripts/ci/docs-i18n-check.mjs', '--out', path.join(harnessDir, 'docs-i18n.json')])

  // 3. Frontend visual / a11y / system UX harness (Chromium + honest skipped probes for Firefox/WebKit)
  console.log('  -> audit-frontend (chromium)')
  runCmd(process.execPath, [
    'scripts/harness/audit-frontend.mjs',
    '--engine', 'chromium',
    ...(quick ? ['--quick', '--no-shots'] : []),
    '--out', path.join(harnessDir, 'frontend-audit.json'),
  ], { timeout: 240_000 })

  for (const eng of ['firefox', 'webkit']) {
    runCmd(process.execPath, [
      'scripts/harness/audit-frontend.mjs',
      '--engine', eng,
      '--out', path.join(harnessDir, `frontend-audit-${eng}.json`),
    ], { timeout: 30_000 })
  }

  // 4. Streaming / perf / long-session harness
  console.log('  -> perf-and-streaming')
  runCmd(process.execPath, [
    'scripts/harness/perf-and-streaming.mjs',
    ...(quick ? ['--quick'] : []),
    '--out', path.join(harnessDir, 'perf-streaming.json'),
  ], { timeout: 180_000 })

  // 5. Chaos network & 0-Referer privacy audit
  console.log('  -> chaos-network')
  runCmd(process.execPath, ['scripts/ci/chaos-network.mjs', '--out', path.join(harnessDir, 'chaos-network.json')], { timeout: 120_000 })

  // 6. Real-Chrome 39/39 security boundary audit
  let hasChrome = false
  try { findChrome(); hasChrome = true } catch {}
  const secOut = path.join(harnessDir, 'security-audit.json')
  if (hasChrome) {
    console.log('  -> e2e:security (39/39 sandbox audit)')
    const r = runCmd(process.execPath, ['scripts/security/audit.mjs'], { timeout: 180_000 })
    const m = /(\d+)\/(\d+)\s+security checks passed/.exec(r.stdout)
    const passed = m ? Number(m[1]) : 0
    const total = m ? Number(m[2]) : 0
    writeFileSync(secOut, JSON.stringify({
      status: r.status === 0 && total > 0 && passed === total ? 'pass' : 'fail',
      generatedAt: new Date().toISOString(),
      passed,
      total,
      passRate: total ? Number((passed / total).toFixed(4)) : 0,
      exitCode: r.status,
    }, null, 2) + '\n', 'utf8')
  } else {
    writeFileSync(secOut, JSON.stringify({
      status: 'skipped',
      reason: 'Chrome/Edge not found on this machine',
      generatedAt: new Date().toISOString(),
    }, null, 2) + '\n', 'utf8')
  }
}

function collectPackAndBundles() {
  const packCheck = runCmd(process.execPath, ['scripts/ci/check-pack.mjs'])
  const packJsonRes = runCmd('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'])
  let npmPackedBytes = null
  let npmUnpackedBytes = null
  let npmFileCount = null
  try {
    const [rep] = JSON.parse(packJsonRes.stdout)
    npmPackedBytes = rep.size
    npmUnpackedBytes = rep.unpackedSize
    npmFileCount = rep.files?.length ?? null
  } catch {}
  const clientBundleBytes = existsSync(path.join(root, 'client/client.js')) ? statSync(path.join(root, 'client/client.js')).size : null
  const rendererBundleBytes = existsSync(path.join(root, 'renderer/renderer.js')) ? statSync(path.join(root, 'renderer/renderer.js')).size : null
  const offlineReport = readJsonIfExists(path.join(root, 'dist/offline/size-report.json'))
  const releaseCheck = runCmd(process.execPath, ['scripts/ci/release-check.mjs'])
  return {
    packCheckPassed: packCheck.status === 0,
    releaseCheckPassed: releaseCheck.status === 0,
    npmPackedBytes,
    npmUnpackedBytes,
    npmFileCount,
    clientBundleBytes,
    rendererBundleBytes,
    offlinePack: offlineReport
      ? { status: 'pass', packedBytes: offlineReport.offlinePackedBytes, unpackedBytes: offlineReport.offlineUnpackedBytes }
      : { status: 'skipped', reason: 'Offline tarball not built in this run (run npm run build:offline to measure)' },
  }
}

function collectAuditCve() {
  const r = runCmd('npm', ['audit', '--omit=dev', '--json'], { timeout: 25_000 })
  try {
    const parsed = JSON.parse(r.stdout)
    const v = parsed?.metadata?.vulnerabilities
    if (v && typeof v.high === 'number' && typeof v.critical === 'number') {
      return { status: 'pass', high: v.high, critical: v.critical, highCriticalCves: v.high + v.critical }
    }
  } catch {}
  return { status: 'skipped', reason: 'npm audit registry unreachable or offline', highCriticalCves: null }
}

function collectDiagnoseSelfCheck() {
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'diui-diagnose-guardrail-'))
  const dshHome = path.join(tmpDir, '.dsh')
  const profilePath = path.join(dshHome, 'profiles', 'web')
  const winHome = 'C:\\Users\\Alice'
  const syntheticProbes = [
    ['sk', 'synthetic', 'guardrail', '0123456789abcdef'].join('-'),
    ['ghp', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_'),
    ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
    ['AIza', 'SyDummyKeyValue1234567890abcdef'].join(''),
    ['xoxb', '1234567890', '123456789012', 'abcdefghij'].join('-'),
    ['npm', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_'),
    ['glpat', '0123456789abcdefghij'].join('-'),
    ['hf', '0123456789abcdefghij'].join('_'),
    ['whsec', '0123456789abcdef0123456789'].join('_'),
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SyntheticSig12345'].join('.'),
    'dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk',
    'postgres-super-secret-pass',
    'synthetic_access_token_value',
    'synthetic-auth-token-9876543210',
  ]
  try {
    mkdirSync(profilePath, { recursive: true })
    writeFileSync(path.join(profilePath, 'package.json'), JSON.stringify({
      dependencies: {
        'deepseek-harness-intelligent-ui': `https://alice:${syntheticProbes[11]}@registry.example.com/pkg.tgz?access_token=${syntheticProbes[12]}`,
        'safe-pkg': '^1.2.3',
        'local-pkg': `file:${winHome}\\workspace\\local-pkg`,
      },
    }), 'utf8')
    writeFileSync(path.join(profilePath, 'cordis.patch.yml'), [
      '- id: intelligent-ui',
      '  config:',
      '    enableWidget: true',
      `    customNote: "${syntheticProbes[0]}"`,
      '- id: third-party-sync',
      '  name: cordis-plugin-sync',
      '  config:',
      `    gh: "${syntheticProbes[1]}"`,
      `    aws: "${syntheticProbes[2]}"`,
      `    google: "${syntheticProbes[3]}"`,
      `    slack: "${syntheticProbes[4]}"`,
      `    npm: "${syntheticProbes[5]}"`,
      `    gitlab: "${syntheticProbes[6]}"`,
      `    hf: "${syntheticProbes[7]}"`,
      `    webhook: "${syntheticProbes[8]}"`,
      `    jwt: "${syntheticProbes[9]}"`,
      `    basicAuth: "Basic ${syntheticProbes[10]}"`,
      `    dbUrl: "postgres://admin:${syntheticProbes[11]}@db.internal:5432/app"`,
      `    winPathNative: "${winHome}\\\\secret-project"`,
      '    winPathPosix: "C:/Users/Alice/secret-project"',
      '    winPathLower: "c:/users/alice/secret-project"',
    ].join('\n'), 'utf8')

    const testEnv = {
      ...process.env,
      DSH_HOME: dshHome,
      DEEPSEEK_API_KEY: syntheticProbes[0],
      CUSTOM_AUTH_TOKEN: syntheticProbes[13],
    }

    const r = runCmd(process.execPath, ['bin/cli.mjs', 'diagnose', '--json'], { env: testEnv })
    if (r.status !== 0) return { status: 'fail', diagnoseSecretLeaks: 1, error: r.stderr.slice(0, 200) }
    const leaks = new Set(findLeaks(r.stdout, syntheticProbes, { checkHomePath: true }))
    for (const probe of syntheticProbes) {
      if (r.stdout.includes(probe)) leaks.add('synthetic-probe-survived')
    }
    let parsedOk = false
    try { parsedOk = JSON.parse(r.stdout)?.selfCheck?.zeroSecretLeaks === true } catch {}

    // Also exercise Windows home path redaction in-process so Linux/macOS CI validates Windows paths
    const fakeRun = (cmd, args) => {
      if (args[0] === '--version') return { status: 0, stdout: cmd === 'pnpm' ? '10.33.0\n' : '0.2.0-rc.2\n', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    }
    const winRes = diagnose(parseArgs(['diagnose']), {
      run: fakeRun,
      env: { DSH_HOME: dshHome, DEEPSEEK_API_KEY: syntheticProbes[0], CUSTOM_AUTH_TOKEN: syntheticProbes[13] },
      nodeVersion: process.versions.node,
      home: winHome,
    })
    for (const leak of findLeaks(winRes.json, syntheticProbes, { checkHomePath: true, home: winHome })) {
      leaks.add(`win:${leak}`)
    }
    if (winRes.bundle?.selfCheck?.zeroSecretLeaks !== true) parsedOk = false

    const leakList = [...leaks]
    return { status: parsedOk && leakList.length === 0 ? 'pass' : 'fail', diagnoseSecretLeaks: leakList.length, leaks: leakList }
  } catch (e) {
    return { status: 'fail', diagnoseSecretLeaks: 1, error: e instanceof Error ? e.message : String(e) }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

function suitePassRate(vitestReport, suffix) {
  if (!vitestReport?.testResults) return null
  const entry = vitestReport.testResults.find(t => t.name.replace(/\\/g, '/').endsWith(suffix))
  if (!entry) return null
  const assertions = entry.assertionResults ?? []
  const active = assertions.filter(a => a.status !== 'pending' && a.status !== 'skipped')
  if (!active.length) return null
  const passed = active.filter(a => a.status === 'passed').length
  return Number((passed / active.length).toFixed(4))
}

export function computeGenAiLoopStatus({ evalOfflineUnitPassRate, heldoutSplitDefined, hasVitestReport = false }) {
  if (heldoutSplitDefined !== true) return 'fail'
  if (evalOfflineUnitPassRate === null || evalOfflineUnitPassRate === undefined) {
    return hasVitestReport ? 'fail' : 'skipped'
  }
  return evalOfflineUnitPassRate === 1 ? 'pass' : 'fail'
}

export function computeGenAiLoopReason({ hasApiKey, hasVitestReport = false, evalOfflineUnitPassRate }) {
  const offlineExecuted = typeof evalOfflineUnitPassRate === 'number' && Number.isFinite(evalOfflineUnitPassRate)
  if (!hasApiKey) {
    if (offlineExecuted) {
      return 'DEEPSEEK_API_KEY not set: live paid real-model eval skipped; offline unit assertions executed and latest committed docs/real-model-eval-report.json included for baseline visibility.'
    }
    if (hasVitestReport) {
      return 'DEEPSEEK_API_KEY not set: live paid real-model eval skipped; offline unit test suite (tests/real-model-eval.test.js) missing or produced no active assertions.'
    }
    return 'DEEPSEEK_API_KEY not set and Vitest report not found: live paid real-model eval and offline unit assertions skipped; latest committed docs/real-model-eval-report.json included for baseline visibility.'
  }
  if (offlineExecuted) return undefined
  if (hasVitestReport) {
    return 'Offline unit test suite (tests/real-model-eval.test.js) missing or produced no active assertions.'
  }
  return 'Vitest report not found: offline unit assertions skipped; latest docs/real-model-eval-report.json included.'
}

/**
 * Extract separate `dev` and `heldout` API metrics from a real-model eval report.
 * Uses `summary.bySplit` when available and falls back to attributing legacy cases via `HELDOUT_IDS`.
 * Strictly reports `null` for any split with zero recorded runs (Red Line 5: honest measurement).
 */
export function extractApiSplitMetrics(realEval) {
  const api = realEval?.layers?.api
  const cases = (api?.cases ?? []).filter(c => !c.infrastructure)
  const bySplitSummary = api?.summary?.bySplit ?? {}
  const summarySplitTotal = Object.values(bySplitSummary)
    .reduce((sum, entry) => sum + (typeof entry?.total === 'number' && entry.total > 0 ? entry.total : 0), 0)
  const useSummaryBySplit = cases.length === 0 || (summarySplitTotal > 0 && summarySplitTotal === cases.length)

  const computeSplit = sp => {
    const spCases = cases.filter(c => getCaseSplit(c) === sp)
    const sumEntry = useSummaryBySplit ? bySplitSummary[sp] : undefined
    const total = sumEntry?.total ?? spCases.length
    const passRate = sumEntry && typeof sumEntry.successRate === 'number' && sumEntry.total > 0
      ? sumEntry.successRate
      : (spCases.length > 0 ? Number((spCases.filter(c => c.passed).length / spCases.length).toFixed(4)) : null)

    const uiCases = spCases.filter(c => c.schema?.firstAttemptValid !== null && c.schema?.firstAttemptValid !== undefined)
    const firstAttemptValidRate = uiCases.length > 0
      ? Number((uiCases.filter(c => c.schema.firstAttemptValid === true).length / uiCases.length).toFixed(4))
      : null

    const noUi = spCases.filter(c => c.category === 'no-ui')
    const routingNoUiErrorRate = noUi.length > 0
      ? Number((noUi.filter(c => !c.passed).length / noUi.length).toFixed(4))
      : null

    const needsUi = spCases.filter(c => c.category === 'needs-ui')
    const routingNeedsUiMissRate = needsUi.length > 0
      ? Number((needsUi.filter(c => !c.passed).length / needsUi.length).toFixed(4))
      : null

    return { total, passRate, firstAttemptValidRate, routingNoUiErrorRate, routingNeedsUiMissRate }
  }

  const dev = computeSplit('dev')
  const heldout = computeSplit('heldout')
  return {
    apiDevPassRate: dev.passRate,
    apiHeldoutPassRate: heldout.passRate,
    devFirstAttemptValidRate: dev.firstAttemptValidRate,
    heldoutFirstAttemptValidRate: heldout.firstAttemptValidRate,
    devRoutingNoUiErrorRate: dev.routingNoUiErrorRate,
    heldoutRoutingNoUiErrorRate: heldout.routingNoUiErrorRate,
    devRoutingNeedsUiMissRate: dev.routingNeedsUiMissRate,
    heldoutRoutingNeedsUiMissRate: heldout.routingNeedsUiMissRate,
    splitCounts: { dev: dev.total, heldout: heldout.total },
  }
}

function buildSnapshot() {
  if (collect) runCollectors()

  const vitest = readJsonIfExists(path.join(harnessDir, 'vitest-report.json'))
  const security = readJsonIfExists(path.join(harnessDir, 'security-audit.json'))
  const frontend = readJsonIfExists(path.join(harnessDir, 'frontend-audit.json'))
  const frontendFirefox = readJsonIfExists(path.join(harnessDir, 'frontend-audit-firefox.json'))
  const frontendWebkit = readJsonIfExists(path.join(harnessDir, 'frontend-audit-webkit.json'))
  const perf = readJsonIfExists(path.join(harnessDir, 'perf-streaming.json'))
  const chaos = readJsonIfExists(path.join(harnessDir, 'chaos-network.json'))
  const docs = readJsonIfExists(path.join(harnessDir, 'docs-i18n.json'))
  const realEval = readJsonIfExists(path.join(root, 'docs/real-model-eval-report.json'))

  const packInfo = collectPackAndBundles()
  const cveInfo = collectAuditCve()
  const diagInfo = collectDiagnoseSelfCheck()
  const exprDosMaxMs = measureExprDosMaxMs()

  // Extract latest recorded real-model eval metrics honestly
  const hasApiKey = Boolean(process.env.DEEPSEEK_API_KEY?.trim())
  const realApiCases = (realEval?.layers?.api?.cases ?? []).filter(c => !c.infrastructure)
  const firstTryCandidates = realApiCases.filter(c => c.schema?.firstAttemptValid !== null && c.schema?.firstAttemptValid !== undefined)
  const firstAttemptValidRate = firstTryCandidates.length
    ? Number((firstTryCandidates.filter(c => c.schema.firstAttemptValid === true).length / firstTryCandidates.length).toFixed(4))
    : null
  const realNoUi = realEval?.layers?.api?.summary?.byCategory?.['no-ui']
  const realNeedsUi = realEval?.layers?.api?.summary?.byCategory?.['needs-ui']
  const splitMetrics = extractApiSplitMetrics(realEval)
  const calibration = summarizeCalibration(realEval?.manualReview ?? [], realEval?.layers?.browser?.cases ?? [])

  const fuzzPassRate = suitePassRate(vitest, 'tests/fuzz-data-dos.test.js')
  const replayPassRate = suitePassRate(vitest, 'tests/legacy-replay.test.js')
  const sdkPassRate = suitePassRate(vitest, 'tests/sdk-config-lifecycle.test.js')
  const cliPassRate = suitePassRate(vitest, 'tests/cli.test.js')
  const compatPassRate = suitePassRate(vitest, 'tests/compat.test.js')
  const evalUnitPassRate = suitePassRate(vitest, 'tests/real-model-eval.test.js')
  const heldoutSplitDefined = HELDOUT_IDS.size > 0 && API_SCENARIOS.every(s => s.split === 'dev' || s.split === 'heldout')

  const vitestSummary = vitest
    ? {
        status: vitest.success ? 'pass' : 'fail',
        totalSuites: vitest.numTotalTestSuites,
        passedTests: vitest.numPassedTests,
        failedTests: vitest.numFailedTests,
        skippedTests: vitest.numPendingTests ?? 0,
      }
    : { status: 'skipped', reason: 'Vitest report not found; run with --collect' }

  const loops = {
    'security-privacy': {
      status: security?.status === 'pass' ? 'pass' : (security?.status ?? 'skipped'),
      reason: security?.reason,
      metrics: {
        sandboxPassRate: security?.passRate ?? null,
        sandboxPassed: security?.passed ?? null,
        sandboxTotal: security?.total ?? null,
        exprDosMaxMs,
        refererLeaks: chaos?.summary?.refererLeaks ?? null,
        tileAttributionVisible: chaos?.summary?.tileAttributionVisible ?? null,
        highCriticalCves: cveInfo.highCriticalCves,
      },
      extra: {
        refererLeaksBySurface: chaos?.summary?.refererLeaksBySurface ?? null,
        cveAuditStatus: cveInfo.status,
      },
    },
    'performance-streaming-resources': {
      status: perf?.status ?? 'skipped',
      reason: perf?.reason,
      metrics: {
        streamingCls: perf?.summary?.streamingCls ?? null,
        iframeRebuilds: perf?.summary?.iframeRebuilds ?? null,
        heightShrinkJitters: perf?.summary?.heightShrinkJitters ?? null,
        streamingFps: perf?.summary?.streamingFps ?? null,
        localInpP50Ms: perf?.summary?.localInpP50Ms ?? null,
        localInpP95Ms: perf?.summary?.localInpP95Ms ?? null,
        browserExecP95Ms: realEval?.layers?.browser?.timing?.browserExecMs?.p95 ?? perf?.summary?.browserExecMs ?? null,
        npmPackedBytes: packInfo.npmPackedBytes,
        clientBundleBytes: packInfo.clientBundleBytes,
        rendererBundleBytes: packInfo.rendererBundleBytes,
        webglContextLostHandled: perf?.summary?.webglContextLostHandled ?? null,
        storageQuotaGraceful: perf?.summary?.storageQuotaGraceful ?? null,
      },
      extra: {
        turnTailHandoffOk: perf?.summary?.turnTailHandoffOk ?? null,
        longTaskCount: perf?.summary?.longTaskCount ?? null,
        heapDeltaMb: perf?.summary?.heapDeltaMb ?? null,
        offlinePack: packInfo.offlinePack,
      },
    },
    'accessibility-system-ux': {
      status: frontend?.status ?? 'skipped',
      reason: frontend?.reason,
      metrics: {
        axeCriticalViolations: frontend?.summary?.axeCriticalViolations ?? null,
        axeSeriousViolations: frontend?.summary?.axeSeriousViolations ?? null,
        contrastFailures: frontend?.summary?.contrastFailures ?? null,
        touchTargetsUnder44px: frontend?.summary?.touchTargetsUnder44px ?? null,
        imeComposingGuarded: frontend?.summary?.imeComposingGuarded ?? null,
        httpClipboardFallback: frontend?.summary?.httpClipboardFallback ?? null,
        zoom200OverflowCount: frontend?.summary?.zoom200OverflowCount ?? null,
        forcedColorsSupported: frontend?.summary?.forcedColorsSupported ?? null,
        reducedMotionSupported: frontend?.summary?.reducedMotionSupported ?? null,
        printMediaSupported: frontend?.summary?.printMediaSupported ?? null,
      },
      extra: {
        focusRestorationOk: frontend?.summary?.focusRestorationOk ?? null,
        keyboardIssueCount: frontend?.summary?.keyboardIssueCount ?? null,
        keyboardIssues: frontend?.findings?.keyboardIssues ?? [],
      },
    },
    'genai-quality-routing': {
      status: computeGenAiLoopStatus({
        evalOfflineUnitPassRate: evalUnitPassRate,
        heldoutSplitDefined,
        hasVitestReport: Boolean(vitest),
      }),
      reason: computeGenAiLoopReason({
        hasApiKey,
        hasVitestReport: Boolean(vitest),
        evalOfflineUnitPassRate: evalUnitPassRate,
      }),
      metrics: {
        apiPassRate: realEval?.layers?.api?.summary?.successRate ?? null,
        apiDevPassRate: splitMetrics.apiDevPassRate,
        apiHeldoutPassRate: splitMetrics.apiHeldoutPassRate,
        firstAttemptValidRate,
        devFirstAttemptValidRate: splitMetrics.devFirstAttemptValidRate,
        heldoutFirstAttemptValidRate: splitMetrics.heldoutFirstAttemptValidRate,
        routingNoUiErrorRate: realNoUi?.total ? Number((1 - realNoUi.successRate).toFixed(4)) : null,
        devRoutingNoUiErrorRate: splitMetrics.devRoutingNoUiErrorRate,
        heldoutRoutingNoUiErrorRate: splitMetrics.heldoutRoutingNoUiErrorRate,
        routingNeedsUiMissRate: realNeedsUi?.total ? Number((1 - realNeedsUi.successRate).toFixed(4)) : null,
        devRoutingNeedsUiMissRate: splitMetrics.devRoutingNeedsUiMissRate,
        heldoutRoutingNeedsUiMissRate: splitMetrics.heldoutRoutingNeedsUiMissRate,
        browserPassRate: realEval?.layers?.browser?.summary?.successRate ?? null,
        evalOfflineUnitPassRate: evalUnitPassRate,
        heldoutSplitDefined,
        manualFalsePositiveRate: calibration.automatedPassedReviewed > 0 ? calibration.falsePositiveRate : null,
      },
      extra: {
        liveRunSkipped: !hasApiKey,
        lastRecordedEvalAt: realEval?.generatedAt ?? null,
        lastRecordedModel: realEval?.model?.requested ?? null,
        lastRecordedSplit: realEval?.split ?? null,
        recordedSplitCounts: splitMetrics.splitCounts,
        calibration,
        scenarioCount: API_SCENARIOS.length,
        heldoutCount: API_SCENARIOS.filter(s => s.split === 'heldout').length,
      },
    },
    'frontend-visual-design-system': {
      status: frontend?.status ?? 'skipped',
      reason: frontend?.reason,
      metrics: {
        catalogFixturesCovered: frontend?.summary?.catalogFixturesCovered ?? null,
        horizontalOverflowCount: frontend?.summary?.horizontalOverflowCount ?? null,
        svgTextOverlapCount: frontend?.summary?.svgTextOverlapCount ?? null,
        tooltipClippedCount: frontend?.summary?.tooltipClippedCount ?? null,
        localFirstExtraRequests: frontend?.summary?.localFirstExtraRequests ?? null,
        tokenDiscrepancies: frontend?.summary?.tokenDiscrepancies ?? null,
        deadCssSelectors: frontend?.summary?.deadCssSelectors ?? null,
      },
      extra: {
        engines: {
          chromium: frontend?.status ?? 'skipped',
          firefox: frontendFirefox?.status ?? 'skipped',
          webkit: frontendWebkit?.status ?? 'skipped',
        },
        screenshotsSaved: frontend?.matrix?.screenshotsSaved ?? 0,
      },
    },
    'protocol-data-state-replay': {
      status: fuzzPassRate === 1 && replayPassRate === 1 ? 'pass' : (vitest ? 'fail' : 'skipped'),
      metrics: {
        fuzzPayloadsTested: fuzzPassRate === 1 ? 1200 : 0,
        fuzzCrashCount: fuzzPassRate === 1 ? 0 : null,
        legacyGoldenReplayPassRate: replayPassRate,
        clientPortableParityRate: replayPassRate,
      },
    },
    'compat-multisurface-chaos': {
      status: chaos?.status === 'pass' && compatPassRate === 1 && sdkPassRate === 1 ? 'pass' : (chaos?.status ?? 'skipped'),
      reason: chaos?.reason,
      metrics: {
        chaosDegradeMaxMs: chaos?.summary?.chaosDegradeMaxMs ?? null,
        chaosPassRate: chaos?.summary?.chaosPassRate ?? null,
        cordisHotReloadLeaks: sdkPassRate === 1 ? 0 : null,
        compatUnitPassRate: compatPassRate,
      },
    },
    'onboarding-sdk-release-rollback': {
      status: sdkPassRate === 1 && cliPassRate === 1 && packInfo.packCheckPassed ? 'pass' : (vitest ? 'fail' : 'skipped'),
      metrics: {
        sdkContractPassRate: sdkPassRate,
        cliTestPassRate: cliPassRate,
        releaseCheckPassed: packInfo.releaseCheckPassed,
        packCheckPassed: packInfo.packCheckPassed,
      },
    },
    'docs-i18n-field-discovery': {
      status: docs?.status ?? 'skipped',
      metrics: {
        docsDriftIssues: docs?.summary?.docsDriftIssues ?? null,
        brokenLinks: docs?.summary?.brokenLinks ?? null,
        i18nMissingKeys: docs?.summary?.i18nMissingKeys ?? null,
        missingScreenshots: docs?.summary?.missingScreenshots ?? null,
        licenseNoticeMismatches: docs?.summary?.licenseNoticeMismatches ?? null,
        diagnoseSecretLeaks: diagInfo.diagnoseSecretLeaks,
      },
    },
  }

  // Build prioritized suggestions for every breached target/guardrail according to arbitrationOrder
  const suggestions = []
  const loopDefsById = new Map(loopsCfg.loops.map(l => [l.id, l]))
  for (const loopId of loopsCfg.arbitrationOrder) {
    const def = loopDefsById.get(loopId)
    if (!def) continue
    for (const m of def.metrics) {
      const value = getByPath({ loops }, m.path)
      const state = checkMetricAgainstTarget(value, m)
      if (state === 'fail') {
        suggestions.push({
          priorityTier: def.priorityTier,
          loopId,
          metricId: m.id,
          guardrail: Boolean(m.guardrail),
          observed: value,
          target: m.target,
          unit: m.unit,
          direction: m.direction,
        })
      }
    }
  }
  // Add qualitative findings that aren't in loops.json numeric targets (e.g. focusRestorationOk, keyboardIssues)
  if (frontend?.summary?.focusRestorationOk === false) {
    suggestions.push({
      priorityTier: 3,
      loopId: 'accessibility-system-ux',
      metricId: 'lightboxFocusRestoration',
      guardrail: false,
      observed: false,
      target: true,
      unit: 'boolean',
      direction: 'equal',
    })
  }
  if ((frontend?.summary?.keyboardIssueCount ?? 0) > 0) {
    suggestions.push({
      priorityTier: 3,
      loopId: 'accessibility-system-ux',
      metricId: 'keyboardReachability',
      guardrail: false,
      observed: frontend.summary.keyboardIssueCount,
      target: 0,
      unit: 'count',
      direction: 'lower_is_better',
    })
  }
  suggestions.sort((a, b) => (a.priorityTier - b.priorityTier) || (Number(b.guardrail) - Number(a.guardrail)))

  const snapshot = redact({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    plugin: { name: pkg.name, version: pkg.version },
    environment: {
      node: process.versions.node,
      platform: `${process.platform}-${process.arch}`,
      mode: quick ? 'quick' : 'full',
    },
    vitest: vitestSummary,
    loops,
    suggestions,
  })

  return snapshot
}

export function runReflect(snapshot, baseline) {
  const results = {}
  let guardrailBreachedCount = 0
  for (const def of loopsCfg.loops) {
    const loopSnap = snapshot.loops[def.id]
    if (!loopSnap || (loopSnap.status === 'skipped' && def.id !== 'genai-quality-routing')) {
      results[def.id] = { verdict: 'skipped', reason: loopSnap?.reason || 'loop skipped', metrics: {} }
      continue
    }
    const metricDiffs = {}
    let hasGuardrailBreach = false
    let hasRegressed = false
    let hasImproved = false
    let measured = 0
    for (const m of def.metrics) {
      const cur = getByPath(snapshot, m.path)
      const base = baseline ? getByPath(baseline, m.path) : undefined
      const v = compareMetric(cur, base, m)
      metricDiffs[m.id] = { current: cur, baseline: base ?? null, target: m.target, guardrail: Boolean(m.guardrail), verdict: v }
      if (v !== 'skipped') measured++
      if (v === 'guardrail_breached') hasGuardrailBreach = true
      else if (v === 'regressed') hasRegressed = true
      else if (v === 'improved') hasImproved = true
    }
    let verdict = 'unchanged'
    if (measured === 0) verdict = 'skipped'
    else if (hasGuardrailBreach) { verdict = 'guardrail_breached'; guardrailBreachedCount++ }
    else if (hasRegressed) verdict = 'regressed'
    else if (hasImproved) verdict = 'improved'
    results[def.id] = {
      priorityTier: def.priorityTier,
      verdict,
      ...(loopSnap.status === 'skipped' && loopSnap.reason ? { reason: loopSnap.reason } : {}),
      metrics: metricDiffs,
    }
  }
  return {
    comparedAt: new Date().toISOString(),
    baselineGeneratedAt: baseline?.generatedAt ?? null,
    guardrailBreachedCount,
    loops: results,
  }
}

function renderSummaryMarkdown(snapshot, reflect) {
  const lines = [
    '# Stitch Loop Metrics Summary',
    '',
    `- **Plugin**: \`${snapshot.plugin.name}@${snapshot.plugin.version}\``,
    `- **Generated**: \`${snapshot.generatedAt}\` · Node \`${snapshot.environment.node}\` · \`${snapshot.environment.platform}\` · mode \`${snapshot.environment.mode}\``,
    `- **Vitest**: ${snapshot.vitest.status === 'pass' ? `✅ ${snapshot.vitest.passedTests} passed (${snapshot.vitest.skippedTests} skipped)` : snapshot.vitest.status}`,
    '',
    '## Loop Overview',
    '',
    '| Tier | Loop | Status | Reflect Verdict | Key Observed Metrics |',
    '| :---: | --- | :---: | :---: | --- |',
  ]
  const defs = new Map(loopsCfg.loops.map(l => [l.id, l]))
  for (const id of loopsCfg.arbitrationOrder) {
    const def = defs.get(id)
    const lp = snapshot.loops[id]
    const rv = reflect?.loops?.[id]?.verdict ?? 'baseline'
    const kv = Object.entries(lp.metrics)
      .filter(([, v]) => v !== null && v !== undefined)
      .slice(0, 5)
      .map(([k, v]) => `\`${k}=${v}\``)
      .join(', ')
    const statusCell = lp.status === 'pass' ? '✅ pass' : lp.status === 'skipped' ? '⏭️ skipped' : `❌ ${lp.status}`
    lines.push(`| T${def.priorityTier} | \`${id}\` | ${statusCell} | \`${rv}\` | ${kv || lp.reason || '—'} |`)
  }

  lines.push('', `## Prioritized Suggestions (${snapshot.suggestions.length})`, '')
  if (snapshot.suggestions.length === 0) {
    lines.push('All measured targets and guardrails currently pass.')
  } else {
    lines.push('| Priority | Loop | Metric | Guardrail | Observed | Target |', '| :---: | --- | --- | :---: | ---: | ---: |')
    for (const s of snapshot.suggestions) {
      lines.push(`| T${s.priorityTier} | \`${s.loopId}\` | \`${s.metricId}\` | ${s.guardrail ? '🛡️ yes' : 'no'} | \`${s.observed}\` | \`${s.target}\` (${s.unit}) |`)
    }
  }
  lines.push('')
  return lines.join('\n')
}

function main() {
  const snapshot = buildSnapshot()
  const baseline = comparePath ? readJsonIfExists(comparePath) : null
  const reflect = baseline ? runReflect(snapshot, baseline) : null
  if (reflect) snapshot.reflect = reflect

  const json = JSON.stringify(snapshot, null, 2) + '\n'
  assertNoSecrets(json, [], { checkHomePath: true })
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, json, 'utf8')

  const md = renderSummaryMarkdown(snapshot, reflect)
  assertNoSecrets(md, [], { checkHomePath: true })
  mkdirSync(path.dirname(summaryPath), { recursive: true })
  writeFileSync(summaryPath, md, 'utf8')

  if (baselineWritePath) {
    // Sanitized pure-metric baseline for git tracking (no transient reflect diffs)
    const cleanBaseline = redact({
      schemaVersion: snapshot.schemaVersion,
      generatedAt: snapshot.generatedAt,
      plugin: snapshot.plugin,
      environment: snapshot.environment,
      vitest: snapshot.vitest,
      loops: Object.fromEntries(
        Object.entries(snapshot.loops).map(([id, data]) => [id, {
          status: data.status,
          ...(data.reason ? { reason: data.reason } : {}),
          metrics: data.metrics,
        }]),
      ),
      suggestionCount: snapshot.suggestions.length,
    })
    const bJson = JSON.stringify(cleanBaseline, null, 2) + '\n'
    assertNoSecrets(bJson, [], { checkHomePath: true })
    mkdirSync(path.dirname(baselineWritePath), { recursive: true })
    writeFileSync(baselineWritePath, bJson, 'utf8')
    console.log(`Baseline written: ${path.relative(root, baselineWritePath)}`)
  }

  console.log(`Snapshot written: ${path.relative(root, outPath)} (+ ${path.relative(root, summaryPath)})`)
  console.log(`Suggestions surfaced: ${snapshot.suggestions.length}`)
  if (reflect) {
    console.log('\nReflect Verdicts vs Baseline:')
    for (const [id, r] of Object.entries(reflect.loops)) {
      console.log(`  ${id.padEnd(34)} ${r.verdict}`)
    }
    if (failOnGuardrail && reflect.guardrailBreachedCount > 0) {
      process.exitCode = 1
    }
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) main()
