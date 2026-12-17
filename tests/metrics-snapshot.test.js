import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { computeGenAiLoopReason, computeGenAiLoopStatus, runReflect } from '../scripts/ci/metrics-snapshot.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const baseline = JSON.parse(readFileSync(path.join(root, '.stitch', 'baseline.json'), 'utf8'))

function makeGenAiSnapshot({
  evalOfflineUnitPassRate = 1,
  heldoutSplitDefined = true,
  hasApiKey = false,
  hasVitestReport = evalOfflineUnitPassRate !== null && evalOfflineUnitPassRate !== undefined,
  metricOverrides = {},
} = {}) {
  const baseGenAi = baseline.loops['genai-quality-routing']
  const status = computeGenAiLoopStatus({ evalOfflineUnitPassRate, heldoutSplitDefined, hasVitestReport })
  const reason = computeGenAiLoopReason({ hasApiKey, hasVitestReport, evalOfflineUnitPassRate })
  return {
    schemaVersion: 1,
    generatedAt: '2026-12-15T00:00:00.000Z',
    loops: {
      'genai-quality-routing': {
        status,
        reason,
        metrics: {
          ...baseGenAi.metrics,
          evalOfflineUnitPassRate,
          heldoutSplitDefined,
          ...metricOverrides,
        },
        extra: {
          liveRunSkipped: !hasApiKey,
        },
      },
    },
  }
}

describe('metrics-snapshot genai-quality-routing offline guardrails', () => {
  it('commits baseline with genai-quality-routing status pass and zero-API reason preserved', () => {
    const baseGenAi = baseline.loops['genai-quality-routing']
    expect(baseGenAi.status).toBe('pass')
    expect(baseGenAi.reason).toContain('DEEPSEEK_API_KEY not set')
    expect(baseGenAi.metrics.evalOfflineUnitPassRate).toBe(1)
    expect(baseGenAi.metrics.heldoutSplitDefined).toBe(true)
  })

  it('marks zero-API runs with passing offline guardrails as pass and evaluates them in runReflect', () => {
    const snapshot = makeGenAiSnapshot({
      evalOfflineUnitPassRate: 1,
      heldoutSplitDefined: true,
      hasApiKey: false,
    })

    expect(snapshot.loops['genai-quality-routing'].status).toBe('pass')
    expect(snapshot.loops['genai-quality-routing'].extra.liveRunSkipped).toBe(true)
    expect(snapshot.loops['genai-quality-routing'].reason).toContain('DEEPSEEK_API_KEY not set')

    const reflect = runReflect(snapshot, baseline)
    const loopReflect = reflect.loops['genai-quality-routing']
    expect(loopReflect.verdict).toBe('unchanged')
    expect(loopReflect.metrics.evalOfflineUnitPassRate.verdict).toBe('unchanged')
    expect(loopReflect.metrics.heldoutSplitDefined.verdict).toBe('unchanged')
    expect(reflect.guardrailBreachedCount).toBe(0)
  })

  it('fails zero-API runs when evalOfflineUnitPassRate is below 1 and triggers guardrail_breached', () => {
    const snapshot = makeGenAiSnapshot({
      evalOfflineUnitPassRate: 0.75,
      heldoutSplitDefined: true,
      hasApiKey: false,
    })

    expect(snapshot.loops['genai-quality-routing'].status).toBe('fail')

    const reflect = runReflect(snapshot, baseline)
    const loopReflect = reflect.loops['genai-quality-routing']
    expect(loopReflect.verdict).toBe('guardrail_breached')
    expect(loopReflect.metrics.evalOfflineUnitPassRate.verdict).toBe('guardrail_breached')
    expect(loopReflect.metrics.heldoutSplitDefined.verdict).toBe('unchanged')
    expect(reflect.guardrailBreachedCount).toBe(1)
  })

  it('fails when heldoutSplitDefined is false and triggers guardrail_breached', () => {
    const snapshot = makeGenAiSnapshot({
      evalOfflineUnitPassRate: 1,
      heldoutSplitDefined: false,
      hasApiKey: false,
    })

    expect(snapshot.loops['genai-quality-routing'].status).toBe('fail')

    const reflect = runReflect(snapshot, baseline)
    const loopReflect = reflect.loops['genai-quality-routing']
    expect(loopReflect.verdict).toBe('guardrail_breached')
    expect(loopReflect.metrics.heldoutSplitDefined.verdict).toBe('guardrail_breached')
    expect(loopReflect.metrics.evalOfflineUnitPassRate.verdict).toBe('unchanged')
    expect(reflect.guardrailBreachedCount).toBe(1)
  })

  it('fails API-key runs when offline unit tests fail instead of hardcoding pass', () => {
    const snapshot = makeGenAiSnapshot({
      evalOfflineUnitPassRate: 0.5,
      heldoutSplitDefined: true,
      hasApiKey: true,
    })

    expect(snapshot.loops['genai-quality-routing'].status).toBe('fail')
    expect(snapshot.loops['genai-quality-routing'].extra.liveRunSkipped).toBe(false)
    expect(snapshot.loops['genai-quality-routing'].reason).toBeUndefined()

    const reflect = runReflect(snapshot, baseline)
    const loopReflect = reflect.loops['genai-quality-routing']
    expect(loopReflect.verdict).toBe('guardrail_breached')
    expect(loopReflect.metrics.evalOfflineUnitPassRate.verdict).toBe('guardrail_breached')
    expect(reflect.guardrailBreachedCount).toBe(1)
  })

  it('marks --skip-run without Vitest report as skipped with honest reason while still checking heldoutSplitDefined in runReflect', () => {
    const healthySkipRun = makeGenAiSnapshot({
      evalOfflineUnitPassRate: null,
      heldoutSplitDefined: true,
      hasApiKey: false,
      hasVitestReport: false,
    })

    expect(healthySkipRun.loops['genai-quality-routing'].status).toBe('skipped')
    expect(healthySkipRun.loops['genai-quality-routing'].reason).toContain('Vitest report not found')
    expect(healthySkipRun.loops['genai-quality-routing'].reason).not.toContain('offline unit assertions executed')

    const healthyReflect = runReflect(healthySkipRun, baseline)
    const healthyLoop = healthyReflect.loops['genai-quality-routing']
    expect(healthyLoop.verdict).toBe('unchanged')
    expect(healthyLoop.reason).toContain('Vitest report not found')
    expect(healthyLoop.metrics.evalOfflineUnitPassRate.verdict).toBe('skipped')
    expect(healthyLoop.metrics.heldoutSplitDefined.verdict).toBe('unchanged')
    expect(healthyReflect.guardrailBreachedCount).toBe(0)

    const brokenSkipRun = makeGenAiSnapshot({
      evalOfflineUnitPassRate: null,
      heldoutSplitDefined: false,
      hasApiKey: false,
      hasVitestReport: false,
    })

    expect(brokenSkipRun.loops['genai-quality-routing'].status).toBe('fail')

    const brokenReflect = runReflect(brokenSkipRun, baseline)
    const brokenLoop = brokenReflect.loops['genai-quality-routing']
    expect(brokenLoop.verdict).toBe('guardrail_breached')
    expect(brokenLoop.metrics.evalOfflineUnitPassRate.verdict).toBe('skipped')
    expect(brokenLoop.metrics.heldoutSplitDefined.verdict).toBe('guardrail_breached')
    expect(brokenReflect.guardrailBreachedCount).toBe(1)
  })

  it('evaluates real-model-ondemand metrics in runReflect when Vitest report is absent', () => {
    const onDemand = makeGenAiSnapshot({
      evalOfflineUnitPassRate: null,
      heldoutSplitDefined: true,
      hasApiKey: true,
      hasVitestReport: false,
      metricOverrides: {
        apiPassRate: 0.98,
      },
    })

    expect(onDemand.loops['genai-quality-routing'].status).toBe('skipped')
    expect(onDemand.loops['genai-quality-routing'].reason).toContain('Vitest report not found')

    const reflect = runReflect(onDemand, baseline)
    const loopReflect = reflect.loops['genai-quality-routing']
    expect(loopReflect.verdict).toBe('improved')
    expect(loopReflect.metrics.apiPassRate.verdict).toBe('improved')
    expect(loopReflect.metrics.evalOfflineUnitPassRate.verdict).toBe('skipped')
    expect(loopReflect.metrics.heldoutSplitDefined.verdict).toBe('unchanged')
    expect(reflect.guardrailBreachedCount).toBe(0)
  })

  it('fails when Vitest report exists but evalOfflineUnitPassRate is null', () => {
    const missingSuite = makeGenAiSnapshot({
      evalOfflineUnitPassRate: null,
      heldoutSplitDefined: true,
      hasApiKey: false,
      hasVitestReport: true,
    })

    expect(missingSuite.loops['genai-quality-routing'].status).toBe('fail')
    expect(missingSuite.loops['genai-quality-routing'].reason).toContain('missing or produced no active assertions')
    expect(missingSuite.loops['genai-quality-routing'].reason).not.toContain('offline unit assertions executed')

    expect(computeGenAiLoopStatus({
      evalOfflineUnitPassRate: null,
      heldoutSplitDefined: true,
      hasVitestReport: true,
    })).toBe('fail')
  })

  it('fails when evalOfflineUnitPassRate is NaN or heldoutSplitDefined is not true', () => {
    expect(computeGenAiLoopStatus({
      evalOfflineUnitPassRate: Number.NaN,
      heldoutSplitDefined: true,
    })).toBe('fail')
    expect(computeGenAiLoopStatus({
      evalOfflineUnitPassRate: Number.NaN,
      heldoutSplitDefined: true,
      hasVitestReport: true,
    })).toBe('fail')
    expect(computeGenAiLoopStatus({
      evalOfflineUnitPassRate: 1,
      heldoutSplitDefined: undefined,
    })).toBe('fail')
    expect(computeGenAiLoopStatus({
      evalOfflineUnitPassRate: 1,
      heldoutSplitDefined: null,
    })).toBe('fail')
  })
})
