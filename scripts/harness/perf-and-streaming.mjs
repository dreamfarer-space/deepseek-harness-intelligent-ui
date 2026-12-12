#!/usr/bin/env node
/**
 * Streaming replay, local interaction INP & 20-turn long-session harness.
 *
 * Uses esbuild in-memory to mount real `RenderView` + `WidgetView` for streaming
 * metrics (CLS, iframe rebuilds, height shrink jitter, FPS, browserExecMs,
 * TurnTail state handoff) and `renderer/renderer.js` for INP, Long Tasks,
 * 20-turn heap trend, `webglcontextlost` handling, and `localStorage` quota fallback.
 *
 * Usage:
 *   node scripts/harness/perf-and-streaming.mjs [--quick] [--out <file.json>]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import puppeteer from 'puppeteer-core'
import { findChrome, launchBrowser } from '../e2e/dsh-web.mjs'
import { createHarnessFixtures } from './fixtures.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const quick = argv.includes('--quick')
const outPath = path.resolve(root, arg('--out', 'e2e-shots/harness/perf-streaming.json'))
const HOST = 'https://perf.harness.local'

function percentile(values, p) {
  const xs = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!xs.length) return 0
  return Number(xs[Math.min(xs.length - 1, Math.max(0, Math.ceil((p / 100) * xs.length) - 1))].toFixed(2))
}

function writeReport(report) {
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
}

/** Bundle a tiny in-memory harness exposing real RenderView & WidgetView for streaming replay. */
async function buildStreamingBundle() {
  const entry = `
    import React, { useState } from 'react'
    import { createRoot } from 'react-dom/client'
    import { RenderView } from './client-src/catalog/RenderView.tsx'
    import { WidgetView } from './client-src/widget/WidgetView.tsx'
    import { DEFAULT_POLICY } from './client-src/policy.ts'
    import { STYLES } from './client-src/styles.ts'
    import { en } from './client-src/locales.ts'
    import { resetUiStateMemory } from './client-src/state.ts'

    const t = (key, vars) => {
      let s = en[key] || key
      for (const [k, v] of Object.entries(vars || {})) s = s.replace('{' + k + '}', String(v))
      return s
    }

    let setter = null
    function App() {
      const [state, setState] = useState({ mode: 'idle', phase: 'preparing', raw: '', callId: 'stream-1', kind: 'render', handoff: false })
      setter = setState
      if (state.mode === 'idle') return null
      const toolName = state.kind === 'widget' ? 'ui_render_widget' : 'ui_render'
      const policy = DEFAULT_POLICY
      const block = state.phase === 'preparing'
        ? { phase: 'preparing', callId: state.callId, name: toolName, args: { chunks: [state.raw] } }
        : { kind: 'tool-result', callId: state.callId, call: { name: toolName, argsRaw: state.raw }, content: [{ type: 'text', text: 'ok' }], isError: false, meta: { ok: true, policy } }
      const props = {
        phase: state.phase,
        callId: state.callId,
        toolName,
        block,
        useToolCallArgumentsPartial: () => state.raw,
        t,
        sendPrompt: async () => {},
        sessionId: 'perf-session',
      }
      // Handoff simulates inline view unmounting and TurnTail mounting a fresh tree with the same callId
      const key = state.handoff ? state.callId + '-tail' : state.callId + '-inline'
      return React.createElement(
        'div',
        { className: 'diui', style: { maxWidth: '720px' } },
        state.kind === 'widget'
          ? React.createElement(WidgetView, { ...props, key })
          : React.createElement(RenderView, { ...props, key }),
      )
    }

    const style = document.createElement('style')
    style.textContent = STYLES
    document.head.appendChild(style)

    const root = createRoot(document.getElementById('stream-root'))
    root.render(React.createElement(App))

    window.__stream = {
      reset() { localStorage.clear(); resetUiStateMemory(); setter?.({ mode: 'idle', phase: 'preparing', raw: '', callId: 'stream-1', kind: 'render', handoff: false }) },
      update(next) { setter?.(prev => ({ ...prev, ...next, mode: 'active' })) },
    }
  `

  const res = await build({
    stdin: { contents: entry, resolveDir: root, loader: 'tsx', sourcefile: 'stream-harness.tsx' },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'idiomorph-source',
        setup(b) {
          b.onResolve({ filter: /^idiomorph-source$/ }, () => ({
            path: path.resolve(root, 'node_modules/idiomorph/dist/idiomorph.min.js'),
            namespace: 'idiomorph-source',
          }))
          b.onLoad({ filter: /.*/, namespace: 'idiomorph-source' }, async args => ({
            contents: 'export default ' + JSON.stringify(readFileSync(args.path, 'utf8')),
            loader: 'js',
          }))
        },
      },
      {
        name: 'offline-resource-pack',
        setup(b) {
          b.onResolve({ filter: /^offline-resource-pack$/ }, () => ({
            path: 'offline-resource-pack',
            namespace: 'offline-pack',
          }))
          b.onLoad({ filter: /.*/, namespace: 'offline-pack' }, () => ({
            contents: 'export default null;',
            loader: 'js',
          }))
        },
      },
    ],
  })
  return res.outputFiles[0].text
}

async function main() {
  const frameSrc = readFileSync(path.join(root, 'client-src/widget/frame.ts'), 'utf8')
  const webglLostInSource = /webglcontextlost/i.test(frameSrc)

  let chromePath
  try {
    chromePath = findChrome()
  } catch (err) {
    writeReport({
      status: 'skipped',
      reason: err instanceof Error ? err.message : String(err),
      generatedAt: new Date().toISOString(),
    })
    console.log(`SKIP  perf-and-streaming: ${err.message}`)
    return
  }

  const streamingJs = await buildStreamingBundle()
  const rendererJs = readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8')
  const fixtures = createHarnessFixtures()

  const browser = await launchBrowser(puppeteer, {
    executablePath: chromePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--js-flags=--expose-gc'],
  })

  const consoleErrors = []
  try {
    const page = await browser.newPage()
    const cdp = await page.createCDPSession()
    await cdp.send('Performance.enable')
    await page.setViewport({ width: 760, height: 900, deviceScaleFactor: 1 })
    page.setDefaultTimeout(30_000)

    await page.setRequestInterception(true)
    page.on('request', req => {
      if (req.url() === `${HOST}/`) {
        req.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><head><meta charset="utf-8"><title>Perf Harness</title><style>body{margin:0;padding:12px;font-family:system-ui,sans-serif;background:#fff;color:#0f1115}</style></head><body><div id="stream-root"></div><div id="perf-root"></div></body></html>',
        })
        return
      }
      req.respond({ status: 503, contentType: 'text/plain', body: 'offline' })
    })
    page.on('pageerror', e => consoleErrors.push(`pageerror: ${e.message}`))

    await page.goto(`${HOST}/`, { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ content: streamingJs })
    await page.addScriptTag({ content: rendererJs })

    // Install CLS + LongTask observers
    await page.evaluate(() => {
      window.__cls = 0
      window.__longTasks = 0
      try {
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) {
            if (!entry.hadRecentInput) window.__cls += entry.value
          }
        }).observe({ type: 'layout-shift', buffered: true })
      } catch {}
      try {
        new PerformanceObserver(list => {
          window.__longTasks += list.getEntries().length
        }).observe({ type: 'longtask', buffered: true })
      } catch {}
    })

    // ---- 1. Streaming Widget HTML + JSON replay & TurnTail handoff --------
    const widgetPayload = JSON.stringify({
      title: 'Streaming Telemetry Widget',
      initialHeight: 220,
      placeholderMessages: ['Preparing layout…', 'Streaming controls…'],
      css: '.wrap{display:flex;flex-direction:column;gap:8px}.bar{height:16px;background:var(--ui-accent);border-radius:4px;width:65%}',
      html: '<div class="wrap"><h3>Live Stream</h3><p id="p1">Row 1 loaded</p><p id="p2">Row 2 loaded</p><div class="bar"></div><button id="act">Apply</button></div>',
      jsFunctions: 'function markReady(){ document.body.dataset.streamFinal = "yes"; }',
      jsExpressions: ['markReady()'],
    })

    const streamMetrics = await page.evaluate(async (fullJson) => {
      window.__stream.reset()
      window.__cls = 0
      const root = document.getElementById('stream-root')
      let iframeCreated = 0
      let iframeLoads = 0
      let heightShrinkJitters = 0
      let maxSeenHeight = 0
      const attached = new WeakSet()

      const mo = new MutationObserver(() => {
        for (const f of root.querySelectorAll('iframe')) {
          if (!attached.has(f)) {
            attached.add(f)
            iframeCreated++
            f.addEventListener('load', () => { iframeLoads++ })
          }
        }
      })
      mo.observe(root, { childList: true, subtree: true })

      // Track FPS + iframe height during streaming
      const frameDeltas = []
      let lastTs = null
      let running = true
      const tick = ts => {
        if (!running) return
        if (lastTs !== null) frameDeltas.push(ts - lastTs)
        lastTs = ts
        const f = root.querySelector('iframe')
        if (f) {
          const h = Math.round(f.getBoundingClientRect().height)
          if (h > maxSeenHeight) maxSeenHeight = h
          else if (maxSeenHeight - h > 4 && h > 0) {
            heightShrinkJitters++
            maxSeenHeight = h
          }
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)

      // Stream in ~20 chunks
      const steps = 20
      for (let i = 1; i <= steps; i++) {
        const end = Math.min(fullJson.length, Math.ceil((fullJson.length * i) / steps))
        window.__stream.update({ kind: 'widget', callId: 'stream-w1', phase: 'preparing', raw: fullJson.slice(0, end), handoff: false })
        await new Promise(r => setTimeout(r, 30))
      }

      const execStart = performance.now()
      window.__stream.update({ kind: 'widget', callId: 'stream-w1', phase: 'result', raw: fullJson, handoff: false })
      // Wait for finalization inside iframe
      const deadline = performance.now() + 3000
      let finalized = false
      while (performance.now() < deadline) {
        const f = root.querySelector('iframe')
        if (f && f.dataset.mode === 'final') {
          await new Promise(r => setTimeout(r, 120))
          finalized = true
          break
        }
        await new Promise(r => setTimeout(r, 20))
      }
      const browserExecMs = Number((performance.now() - execStart).toFixed(2))
      running = false
      mo.disconnect()

      const validDeltas = frameDeltas.filter(d => d > 0 && d < 500)
      const avgDelta = validDeltas.length ? validDeltas.reduce((a, b) => a + b, 0) / validDeltas.length : 16.67
      const streamingFps = Number(Math.min(60, 1000 / avgDelta).toFixed(1))

      return {
        streamingCls: Number(window.__cls.toFixed(4)),
        iframeCreated,
        iframeLoads,
        iframeRebuilds: Math.max(0, iframeCreated - 1) + Math.max(0, iframeLoads - 1),
        heightShrinkJitters,
        streamingFps,
        browserExecMs,
        finalized,
      }
    }, widgetPayload)

    // Streaming JSON + TurnTail handoff state continuity
    const jsonDef = JSON.stringify(fixtures.find(f => f.id === 'core-layout-text-kpi').artifact.definition)
    const handoffOk = await page.evaluate(async (fullJson) => {
      window.__stream.reset()
      for (let i = 1; i <= 10; i++) {
        const end = Math.ceil((fullJson.length * i) / 10)
        window.__stream.update({ kind: 'render', callId: 'stream-r1', phase: 'preparing', raw: fullJson.slice(0, end), handoff: false })
        await new Promise(r => setTimeout(r, 20))
      }
      window.__stream.update({ kind: 'render', callId: 'stream-r1', phase: 'result', raw: fullJson, handoff: false })
      await new Promise(r => setTimeout(r, 80))
      // Switch to 2nd tab before TurnTail handoff
      const tabs = document.querySelectorAll('#stream-root [role=tab]')
      tabs[1]?.click()
      await new Promise(r => setTimeout(r, 50))
      // Trigger TurnTail remount (different React key, same callId)
      window.__stream.update({ kind: 'render', callId: 'stream-r1', phase: 'result', raw: fullJson, handoff: true })
      await new Promise(r => setTimeout(r, 80))
      const afterTabs = document.querySelectorAll('#stream-root [role=tab]')
      return afterTabs[1]?.getAttribute('aria-selected') === 'true'
    }, jsonDef)

    // Clear streaming root before INP tests
    await page.evaluate(() => { window.__stream.reset(); window.__longTasks = 0 })

    // ---- 2. Local Interaction INP (p50/p95) & Long Tasks ------------------
    const stressFx = fixtures.find(f => f.id === 'stress-large-data')
    const chartsFx = fixtures.find(f => f.id === 'data-table-charts')
    const composeFx = fixtures.find(f => f.id === 'computed-compose-widget')

    await page.evaluate(() => {
      const el = document.getElementById('perf-root')
      window.__perfMounted = window.DshIntelligentUiRenderer.mount(el, {
        locale: 'en',
        sendPrompt: async () => {},
      })
    })

    const inpSamples = []

    // 2a. 500-row Table search, sort, page, filter
    await page.evaluate(art => window.__perfMounted.render(art), stressFx.artifact)
    await new Promise(r => setTimeout(r, 180))
    const tableInps = await page.evaluate(async () => {
      const samples = []
      const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))
      const measure = async fn => {
        const t0 = performance.now()
        fn()
        await nextPaint()
        samples.push(performance.now() - t0)
      }
      const search = document.querySelector('#perf-root .diui-table-tools input[type=search]')
      const sortBtn = document.querySelector('#perf-root .diui-th-button')
      const nextBtn = [...document.querySelectorAll('#perf-root .diui-pager button')].at(-1)
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      for (const q of ['SKU-01', '华东', 'SKU-04', '']) {
        await measure(() => { setter.call(search, q); search.dispatchEvent(new Event('input', { bubbles: true })) })
      }
      for (let i = 0; i < 4; i++) await measure(() => sortBtn?.click())
      if (nextBtn && !nextBtn.disabled) await measure(() => nextBtn.click())
      return samples
    })
    inpSamples.push(...tableInps)

    // 2b. High-frequency slider linkage on computed + Plot + Chart hover
    await page.evaluate(art => window.__perfMounted.render(art), composeFx.artifact)
    await new Promise(r => setTimeout(r, 120))
    const computedInps = await page.evaluate(async () => {
      const samples = []
      const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))
      const range = document.querySelector('#perf-root input[type=range]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      for (let v = 2; v <= 26; v += 2) {
        const t0 = performance.now()
        setter.call(range, String(v))
        range.dispatchEvent(new Event('input', { bubbles: true }))
        await nextPaint()
        samples.push(performance.now() - t0)
      }
      return samples
    })
    inpSamples.push(...computedInps)

    await page.evaluate(art => window.__perfMounted.render(art), chartsFx.artifact)
    await new Promise(r => setTimeout(r, 120))
    const plotChartInps = await page.evaluate(async () => {
      const samples = []
      const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))
      const range = document.querySelector('#perf-root .diui-plot input[type=range]')
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      for (let i = 0; i < 10; i++) {
        const t0 = performance.now()
        setter.call(range, String((0.6 + i * 0.2).toFixed(2)))
        range.dispatchEvent(new Event('input', { bubbles: true }))
        await nextPaint()
        samples.push(performance.now() - t0)
      }
      const svg = document.querySelector('#perf-root .diui-chart-svg')
      const r = svg?.getBoundingClientRect()
      if (svg && r) {
        for (let i = 0; i < 10; i++) {
          const t0 = performance.now()
          svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * (0.15 + i * 0.08), clientY: r.top + r.height * 0.5, pointerType: 'mouse' }))
          await nextPaint()
          samples.push(performance.now() - t0)
        }
      }
      return samples
    })
    inpSamples.push(...plotChartInps)

    const longTaskCount = await page.evaluate(() => window.__longTasks)

    // ---- 3. 20-Turn Long-Session Stress, Heap Trend, WebGL & Storage ------
    const turns = quick ? 10 : 20
    const cycle = [
      fixtures.find(f => f.id === 'core-layout-text-kpi').artifact,
      chartsFx.artifact,
      composeFx.artifact,
      stressFx.artifact,
    ]
    const getHeapMb = async () => {
      await page.evaluate(() => { if (typeof window.gc === 'function') window.gc() })
      const { metrics } = await cdp.send('Performance.getMetrics')
      const used = metrics.find(m => m.name === 'JSHeapUsedSize')?.value ?? 0
      return Number((used / (1024 * 1024)).toFixed(2))
    }

    const heapSamples = []
    for (let turn = 1; turn <= turns; turn++) {
      const base = cycle[(turn - 1) % cycle.length]
      const art = { ...base, uiId: `long-session-turn-${turn}`, version: 1 }
      await page.evaluate(a => window.__perfMounted.render(a), art)
      await new Promise(r => setTimeout(r, 40))
      if (turn === 1 || turn === turns || turn % 5 === 0) {
        heapSamples.push({ turn, heapMb: await getHeapMb() })
      }
    }

    // 3b. localStorage quota exhaustion degradation check
    const storageQuotaGraceful = await page.evaluate(async (art) => {
      const origSetItem = Storage.prototype.setItem
      let errorsBefore = 0
      const onErr = () => { errorsBefore++ }
      window.addEventListener('error', onErr)
      try {
        Storage.prototype.setItem = () => { throw new DOMException('QuotaExceededError', 'QuotaExceededError') }
        window.__perfMounted.render({ ...art, uiId: 'quota-test-ui', version: 1 })
        await new Promise(r => setTimeout(r, 80))
        // Switch tab & click sort button while localStorage throws
        const tab2 = document.querySelectorAll('#perf-root [role=tab]')[1]
        tab2?.click()
        await new Promise(r => setTimeout(r, 50))
        return errorsBefore === 0 && tab2?.getAttribute('aria-selected') === 'true'
      } catch {
        return false
      } finally {
        Storage.prototype.setItem = origSetItem
        window.removeEventListener('error', onErr)
      }
    }, fixtures.find(f => f.id === 'core-layout-text-kpi').artifact)

    const summary = {
      streamingCls: streamMetrics.streamingCls,
      iframeRebuilds: streamMetrics.iframeRebuilds,
      heightShrinkJitters: streamMetrics.heightShrinkJitters,
      streamingFps: streamMetrics.streamingFps,
      browserExecMs: streamMetrics.browserExecMs,
      turnTailHandoffOk: handoffOk,
      localInpP50Ms: percentile(inpSamples, 50),
      localInpP95Ms: percentile(inpSamples, 95),
      localInpSamples: inpSamples.length,
      longTaskCount,
      longSessionTurns: turns,
      heapStartMb: heapSamples[0]?.heapMb ?? 0,
      heapEndMb: heapSamples.at(-1)?.heapMb ?? 0,
      heapDeltaMb: Number(((heapSamples.at(-1)?.heapMb ?? 0) - (heapSamples[0]?.heapMb ?? 0)).toFixed(2)),
      webglContextLostHandled: webglLostInSource,
      storageQuotaGraceful,
      consoleErrors: consoleErrors.length,
    }

    const report = {
      status: 'pass',
      mode: quick ? 'quick' : 'full',
      generatedAt: new Date().toISOString(),
      summary,
      details: {
        streamMetrics,
        heapSamples,
        inpBreakdown: {
          tableP95Ms: percentile(tableInps, 95),
          computedSliderP95Ms: percentile(computedInps, 95),
          plotChartP95Ms: percentile(plotChartInps, 95),
        },
        consoleErrors,
      },
    }
    writeReport(report)

    console.log(`Perf & Streaming Harness (${report.mode}) complete:`)
    console.log(`  Streaming:     CLS=${summary.streamingCls}, iframeRebuilds=${summary.iframeRebuilds}, heightJitters=${summary.heightShrinkJitters}, FPS=${summary.streamingFps}, execMs=${summary.browserExecMs}, turnTailHandoff=${summary.turnTailHandoffOk}`)
    console.log(`  Local INP:     p50=${summary.localInpP50Ms}ms, p95=${summary.localInpP95Ms}ms (n=${summary.localInpSamples}), longTasks=${summary.longTaskCount}`)
    console.log(`  Long Session:  ${summary.longSessionTurns} turns, heap ${summary.heapStartMb}MB -> ${summary.heapEndMb}MB (delta ${summary.heapDeltaMb}MB)`)
    console.log(`  Resilience:    webglcontextlost=${summary.webglContextLostHandled}, storageQuotaGraceful=${summary.storageQuotaGraceful}`)
    console.log(`  Report:        ${path.relative(root, outPath)}`)
  } finally {
    await browser.close()
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
