// Report assembly for the real-model evaluation: statistics, redaction and a
// Markdown rendering. Nothing here talks to the network.
import { assertNoSecrets, redact } from '../../src/redact.js'
import { deriveSplitFromCases, getCaseSplit } from './api-stage.mjs'

export { assertNoSecrets, redact }

/** Nearest-rank percentile of the finite numbers in `values` (undefined when empty). */
export function percentile(values, p) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!xs.length) return undefined
  return xs[Math.min(xs.length - 1, Math.max(0, Math.ceil((p / 100) * xs.length) - 1))]
}

/** { n, p50, p95, max } of one timing metric across cases. */
export function timing(values) {
  const xs = values.filter(Number.isFinite)
  return { n: xs.length, p50: percentile(xs, 50), p95: percentile(xs, 95), max: xs.length ? Math.max(...xs) : undefined }
}

/**
 * Pass counts per layer and per category; a case counts once per run.
 * Infrastructure errors (quota, outages) are counted apart: the model was not
 * measured, so they are neither passes nor model failures in the success rate.
 */
export function summarize(all) {
  const cases = all.filter(c => !c.infrastructure)
  const infrastructureErrors = all.length - cases.length
  const byCategory = {}
  const bySplit = {}
  for (const c of cases) {
    const s = (byCategory[c.category] ??= { total: 0, passed: 0 })
    s.total++
    if (c.passed) s.passed++
    if (c.split) {
      const sp = (bySplit[c.split] ??= { total: 0, passed: 0 })
      sp.total++
      if (c.passed) sp.passed++
    }
  }
  for (const s of Object.values(byCategory)) s.successRate = s.total ? +(s.passed / s.total).toFixed(3) : 0
  for (const s of Object.values(bySplit)) s.successRate = s.total ? +(s.passed / s.total).toFixed(3) : 0
  const passed = cases.filter(c => c.passed).length
  const uiCases = cases.filter(c => c.schema && c.schema.firstAttemptValid !== null && c.schema.firstAttemptValid !== undefined)
  const firstAttemptPassed = uiCases.filter(c => c.schema.firstAttemptValid === true).length
  const schema = uiCases.length > 0 ? {
    uiCases: uiCases.length,
    firstAttemptPassed,
    firstAttemptRate: +(firstAttemptPassed / uiCases.length).toFixed(3),
    recovered: uiCases.filter(c => c.schema.recovered === true).length,
    totalRetries: uiCases.reduce((n, c) => n + (c.schema.retries ?? c.schema.invalidCalls ?? 0), 0),
  } : undefined
  return {
    total: cases.length,
    passed,
    failed: cases.length - passed,
    successRate: cases.length ? +(passed / cases.length).toFixed(3) : 0,
    ...(infrastructureErrors ? { infrastructureErrors } : {}),
    ...(schema ? { schema } : {}),
    byCategory,
    ...(Object.keys(bySplit).length ? { bySplit } : {}),
  }
}

/**
 * Human calibration of automated assertions: measures how often a case that
 * automated checks marked `passed` was overturned to `fail` on human inspection.
 * Meta-loop guardrail: falsePositiveRate < 0.03.
 */
export function summarizeCalibration(manualReview = [], cases = []) {
  const caseById = new Map()
  for (const c of cases) caseById.set(c.id, c)
  const reviewed = Array.isArray(manualReview) ? manualReview : []
  let automatedPassedReviewed = 0
  let overturnedToFail = 0
  for (const entry of reviewed) {
    const baseId = String(entry.id || '').split(' ')[0]
    const c = caseById.get(baseId)
    if (!c || !c.passed) continue
    automatedPassedReviewed++
    if (/^fail/i.test(String(entry.verdict || ''))) overturnedToFail++
  }
  const falsePositiveRate = automatedPassedReviewed > 0 ? +(overturnedToFail / automatedPassedReviewed).toFixed(4) : 0
  return {
    reviewedCount: reviewed.length,
    automatedPassedReviewed,
    overturnedToFail,
    falsePositiveRate,
    withinBudget: falsePositiveRate < 0.03,
  }
}

function extractReportBySplit(api) {
  const cases = (api?.cases ?? []).filter(c => !c.infrastructure)
  const summaryBySplit = api?.summary?.bySplit
  if (summaryBySplit && Object.keys(summaryBySplit).length > 0) {
    const out = {}
    let summaryTotal = 0
    for (const [sp, s] of Object.entries(summaryBySplit)) {
      if (s && typeof s.total === 'number' && s.total > 0) {
        out[sp] = {
          total: s.total,
          passed: s.passed,
          successRate: s.successRate ?? +(s.passed / s.total).toFixed(3),
        }
        summaryTotal += s.total
      }
    }
    if (Object.keys(out).length > 0 && (cases.length === 0 || summaryTotal === cases.length)) {
      return out
    }
  }
  const out = {}
  for (const c of cases) {
    const sp = getCaseSplit(c)
    if (!sp) continue
    const entry = (out[sp] ??= { total: 0, passed: 0 })
    entry.total++
    if (c.passed) entry.passed++
  }
  for (const s of Object.values(out)) s.successRate = s.total ? +(s.passed / s.total).toFixed(3) : 0
  return out
}

function inferReportSplit(report, bySplit) {
  const declared = report?.split ?? null
  const cases = (report?.layers?.api?.cases ?? []).filter(c => !c.infrastructure)
  const derived = deriveSplitFromCases(cases)
  const bySplitKeys = Object.keys(bySplit)
  const bySplitDerived = bySplitKeys.length === 1 ? bySplitKeys[0] : (bySplitKeys.length > 1 ? 'all' : null)
  const actual = derived ?? bySplitDerived
  if (declared && actual && declared !== 'all' && actual !== declared) {
    throw new Error(`Report for "${report?.model?.requested ?? 'unknown'}" has corrupted split metadata (declared "${declared}" vs actual "${actual}").`)
  }
  if (declared) return declared
  return actual
}

/**
 * Aggregate multi-model evaluation reports to track cross-model drift (target <= 8%).
 * Rejects cross-split comparisons by default unless `allowMixedSplits: true` is passed,
 * and computes drift per split rather than across mixed totals.
 * @param {readonly any[]} reports
 * @param {{ allowMixedSplits?: boolean }} [options]
 */
export function compareModelReports(reports = [], { allowMixedSplits = false } = {}) {
  const rows = reports.map(r => {
    const api = r?.layers?.api
    const cases = (api?.cases ?? []).filter(c => !c.infrastructure)
    const bySplit = extractReportBySplit(api)
    const split = inferReportSplit(r, bySplit)
    const firstAttempt = cases.filter(c => c.schema?.firstAttemptValid !== null && c.schema?.firstAttemptValid !== undefined)
    const firstAttemptValidRate = firstAttempt.length
      ? +(firstAttempt.filter(c => c.schema.firstAttemptValid === true).length / firstAttempt.length).toFixed(3)
      : null
    const noUi = api?.summary?.byCategory?.['no-ui']
    const needsUi = api?.summary?.byCategory?.['needs-ui']
    return {
      model: r?.model?.requested ?? 'unknown',
      promptVersion: r?.versions?.prompt ?? null,
      split,
      total: api?.summary?.total ?? 0,
      successRate: api?.summary?.successRate ?? null,
      ...(Object.keys(bySplit).length ? { bySplit } : {}),
      firstAttemptValidRate,
      routingNoUiErrorRate: noUi?.total ? +(1 - noUi.successRate).toFixed(3) : null,
      routingNeedsUiMissRate: needsUi?.total ? +(1 - needsUi.successRate).toFixed(3) : null,
    }
  })

  const splits = [...new Set(rows.map(r => r.split ?? 'unknown'))]
  const hasAnyBySplit = rows.some(r => Object.keys(r.bySplit ?? {}).length > 0)
  const coverageSets = hasAnyBySplit
    ? [...new Set(rows.map(r => Object.keys(r.bySplit ?? {}).sort().join(',') || 'none'))]
    : []
  const splitCoverageMismatch = coverageSets.length > 1
  const splitMismatch = splits.length > 1 || splitCoverageMismatch
  if (splitMismatch && !allowMixedSplits) {
    const detail = splits.length > 1
      ? `mismatched splits (${splits.join(' vs ')})`
      : `mismatched split coverage (${coverageSets.join(' vs ')})`
    throw new Error(`Cannot compare model reports across ${detail}. Compare reports covering the same split(s) or pass { allowMixedSplits: true } to flag without throwing.`)
  }

  const splitDrift = {}
  const splitNames = [...new Set(rows.flatMap(r => Object.keys(r.bySplit ?? {})))]
  const orderedSplits = ['dev', 'heldout', ...splitNames.filter(s => s !== 'dev' && s !== 'heldout')]
  for (const sp of orderedSplits) {
    const spRates = rows.map(r => r.bySplit?.[sp]?.successRate).filter(Number.isFinite)
    if (!spRates.length) continue
    const drift = spRates.length >= 2 ? +(Math.max(...spRates) - Math.min(...spRates)).toFixed(3) : 0
    splitDrift[sp] = {
      models: spRates.length,
      maxDrift: drift,
      withinDriftBudget: drift <= 0.08,
    }
  }

  const perSplitDrifts = Object.values(splitDrift).map(s => s.maxDrift)
  let maxDrift
  if (perSplitDrifts.length > 0) {
    maxDrift = Math.max(...perSplitDrifts)
  } else {
    const rates = rows.map(r => r.successRate).filter(Number.isFinite)
    maxDrift = rates.length >= 2 ? +(Math.max(...rates) - Math.min(...rates)).toFixed(3) : 0
  }

  return {
    split: splitMismatch ? 'mixed' : (rows[0]?.split ?? null),
    splits: rows.length ? splits : [],
    splitMismatch,
    models: rows,
    bySplit: splitDrift,
    maxDrift,
    withinDriftBudget: !splitMismatch && maxDrift <= 0.08,
  }
}

const ms = v => (v === undefined ? '–' : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`)
const pct = r => `${Math.round(r * 100)}%`
const cell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')

/** Human-readable companion to the JSON report. */
export function toMarkdown(report) {
  const { layers } = report
  const reportSplit = report.split ?? deriveSplitFromCases(layers.api?.cases ?? [])
  const lines = [
    '# Real-model Generative UI evaluation',
    '',
    `> ${report.provenance?.length > 1 ? 'Last updated' : 'Generated'} by \`${report.command}\` on **${report.generatedAt.slice(0, 10)}** · model **${report.model.requested}**` +
      `${report.model.reported?.length ? ` (API reports ${report.model.reported.join(', ')})` : ''}` +
      `${reportSplit ? ` · split **${reportSplit}**` : ''} · assertions v${report.versions.assertions} · prompt ${report.versions.prompt}` +
      `${report.environment.dsh ? ` · DSH ${report.environment.dsh}` : ''}`,
    '',
    ...(report.provenance?.length > 1 ? ['Built from these invocations (oldest first):', '', ...report.provenance.map(p => `- \`${p.command}\` · ${p.at.slice(0, 16).replace('T', ' ')} UTC${p.note ? ` — ${p.note}` : ''}`), ''] : []),
    'Three separately measured layers. A pass in one layer is not evidence for another:',
    '',
    '| Layer | What it proves | Result |',
    '| --- | --- | --- |',
  ]
  const row = (name, what, l) => lines.push(`| ${name} | ${what} | ${l ? (l.skipped ? `not run (${cell(l.skipped)})` : `**${l.summary.passed}/${l.summary.total}** (${pct(l.summary.successRate)})${l.summary.infrastructureErrors ? ` + ${l.summary.infrastructureErrors} not measured (infrastructure errors)` : ''}${l.testedAt ? ` · ${l.testedAt.slice(0, 10)}` : ''}${l.carriedOver ? ' (kept from an earlier run)' : ''}`) : 'not run'} |`)
  row('Mock E2E', 'Rendering, streaming, interaction, persistence and isolation with **scripted** model answers', layers.mockE2E)
  row('Real model · API', 'The real model picks the right tool, emits valid arguments and the requested components/data', layers.api)
  row('Real model · browser', 'What the real model generated actually renders and works in real DSH Web + Chrome', layers.browser)
  // A manual review can overturn an automated pass; say so next to the number.
  const overturned = (report.manualReview || []).filter(r => /^fail/.test(r.verdict) && layers.browser?.cases?.some(c => c.id === r.id.split(' ')[0] && c.passed))
  if (overturned.length) lines[lines.length - 1] = lines.at(-1).replace(/ \|$/, ` · **manual review: ${overturned.length} more failed** (${overturned.map(r => r.id).join(', ')}) |`)
  lines.push('')

  for (const [key, title] of [['api', 'Real model · API structural assertions'], ['browser', 'Real model · browser runtime']]) {
    const l = layers[key]
    if (!l || l.skipped) continue
    lines.push(`## ${title}`, '')
    const t = l.timing ?? {}
    if (key === 'api') {
      lines.push(`API time per model call: p50 ${ms(t.apiCallMs?.p50)} · p95 ${ms(t.apiCallMs?.p95)} · per case p50 ${ms(t.caseMs?.p50)} · p95 ${ms(t.caseMs?.p95)} (n=${t.caseMs?.n})${t.caseTokens?.n ? ` · tokens per case p50 ${t.caseTokens.p50} · p95 ${t.caseTokens.p95}` : ''}`, '')
      if (l.summary?.schema) {
        const sc = l.summary.schema
        lines.push(`Schema first-attempt validity: **${sc.firstAttemptPassed}/${sc.uiCases}** (${pct(sc.firstAttemptRate)}) · recovered after retry: ${sc.recovered} · total schema retries: ${sc.totalRetries}`, '')
      }
      const apiBySplit = extractReportBySplit(l)
      if (Object.keys(apiBySplit).length > 0) {
        const splitKeys = ['dev', 'heldout', ...Object.keys(apiBySplit).filter(k => k !== 'dev' && k !== 'heldout')]
        lines.push('| Split | Passed | Rate |', '| --- | --- | --- |')
        for (const sp of splitKeys) {
          const s = apiBySplit[sp]
          if (s) lines.push(`| ${sp} | ${s.passed}/${s.total} | ${pct(s.successRate)} |`)
        }
        lines.push('')
      }
    }
    else lines.push(`First visible preview: p50 ${ms(t.firstPreviewMs?.p50)} · p95 ${ms(t.firstPreviewMs?.p95)} · complete generation: p50 ${ms(t.generationMs?.p50)} · p95 ${ms(t.generationMs?.p95)} · browser execution after the stream: p50 ${ms(t.browserExecMs?.p50)} · p95 ${ms(t.browserExecMs?.p95)}`, '')
    lines.push('| Category | Passed | Rate |', '| --- | --- | --- |')
    for (const [cat, s] of Object.entries(l.summary.byCategory)) lines.push(`| ${cat} | ${s.passed}/${s.total} | ${pct(s.successRate)} |`)
    lines.push('', key === 'api'
      ? '| Case | Category | Result | Split | Tool | Schema (1st try) | API time | Failure reason |'
      : '| Case | Category | Result | First preview | Generated | Browser exec | Console errors | Failure reason / notes |')
    lines.push(key === 'api' ? '| --- | --- | --- | --- | --- | --- | --- | --- |' : '| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const c of l.cases) {
      const id = `${c.id}${c.run > 1 ? ` #${c.run}` : ''} ${cell(c.title)}`
      if (key === 'api') {
        const retries = c.schema?.retries ?? c.schema?.invalidCalls ?? 0
        const schemaCell = c.schema?.firstAttemptValid === false
          ? `❌${retries ? ` (${retries} retry${c.schema.recovered ? ', recovered' : ''})` : c.schema.recovered ? ' (recovered)' : ''}`
          : '✅'
        const caseSplit = getCaseSplit(c) ?? '–'
        lines.push(`| ${id} | ${c.category} | ${c.passed ? '✅' : '❌'} | ${cell(caseSplit)} | ${cell(c.tool?.actual?.join(' → ') || 'none')} | ${schemaCell} | ${ms(c.timing?.apiMs)} | ${cell(c.reason)} |`)
      }
      else lines.push(`| ${id} | ${c.category} | ${c.passed ? '✅' : '❌'} | ${ms(c.timing?.firstPreviewMs)} | ${ms(c.timing?.generationMs)} | ${ms(c.timing?.browserExecMs)} | ${c.consoleErrors?.length ?? 0} | ${cell([c.reason, c.clarifications?.length ? `model asked first: “${c.clarifications[0]}” (answered: use sample data)` : '', c.subagents ? `agent used ${c.subagents} sub-agent(s) to research first` : '', ...(c.notes || [])].filter(Boolean).join(' · '))} |`)
    }
    lines.push('')
  }

  if (report.manualReview?.length) {
    const cal = report.calibration ?? summarizeCalibration(report.manualReview, layers.browser?.cases ?? layers.api?.cases ?? [])
    lines.push('## Sampled manual review', '', `Automated checks cannot judge visual quality. False positive rate: **${(cal.falsePositiveRate * 100).toFixed(1)}%** (${cal.overturnedToFail}/${cal.automatedPassedReviewed} overturned; target <3%).`, '', '| Case | Screenshot | Verdict | Notes |', '| --- | --- | --- | --- |')
    for (const r of report.manualReview) lines.push(`| ${r.id} | ${r.screenshot ? `[${r.screenshot.split('/').pop()}](${r.screenshot})` : '–'} | ${r.verdict} | ${cell(r.notes)} |`)
    lines.push('')
  }
  if (report.multiModelSummary?.models?.length) {
    const mm = report.multiModelSummary
    const splitWarn = mm.splitMismatch ? ` · **⚠️ Cross-split mismatch (${(mm.splits || []).join(' vs ')})**` : (mm.split ? ` · split **${mm.split}**` : '')
    const perSplitNote = mm.bySplit && Object.keys(mm.bySplit).length
      ? ` (${Object.entries(mm.bySplit).map(([sp, s]) => `${sp}: ${(s.maxDrift * 100).toFixed(1)}%`).join(', ')})`
      : ''
    lines.push('## Multi-model comparison', '', `Cross-model drift: **${(mm.maxDrift * 100).toFixed(1)}%**${perSplitNote} (target <=8%)${splitWarn}.`, '', '| Model | Split | Total | Pass rate | 1st-try schema | no-ui err | needs-ui miss |', '| --- | --- | ---: | ---: | ---: | ---: | ---: |')
    for (const m of mm.models) {
      lines.push(`| ${cell(m.model)} | ${cell(m.split ?? '–')} | ${m.total} | ${m.successRate === null ? '–' : pct(m.successRate)} | ${m.firstAttemptValidRate === null ? '–' : pct(m.firstAttemptValidRate)} | ${m.routingNoUiErrorRate === null ? '–' : pct(m.routingNoUiErrorRate)} | ${m.routingNeedsUiMissRate === null ? '–' : pct(m.routingNeedsUiMissRate)} |`)
    }
    lines.push('')
  }
  lines.push('## History', '')
  for (const h of report.history || []) lines.push(`- [${h.file}](${h.file.replace(/^docs\//, '')}) — ${h.note}`)
  lines.push('')
  return lines.join('\n')
}
