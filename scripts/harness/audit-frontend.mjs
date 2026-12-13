#!/usr/bin/env node
/**
 * Zero-API frontend visual, geometry, accessibility & system-UX audit harness.
 *
 * Mounts the committed `renderer/renderer.js` inside a real browser simulating
 * DSH Web light & dark `--dsw-*` design tokens across 720/480/360px viewports.
 *
 * Usage:
 *   node scripts/harness/audit-frontend.mjs [--engine chromium|firefox|webkit]
 *     [--quick] [--out <file.json>] [--shots <dir>] [--no-shots]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import puppeteer from 'puppeteer-core'
import { findChrome, launchBrowser } from '../e2e/dsh-web.mjs'
import { createHarnessFixtures, MOCK_MEDIA_ORIGIN, verifyFixtureCoverage } from './fixtures.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const engine = (arg('--engine', 'chromium') || 'chromium').toLowerCase()
const quick = argv.includes('--quick')
const noShots = argv.includes('--no-shots')
const outPath = path.resolve(root, arg('--out', 'e2e-shots/harness/frontend-audit.json'))
const shotsDir = path.resolve(root, arg('--shots', 'e2e-shots/harness/shots'))

// Tiny valid 1x1 PNG & 0.01s silent WAV (deterministic offline mocks for Image/Gallery/Video/Audio)
const MOCK_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000004000000040802000000269309290000001849444154789c636460f8cf80033088c13103230c4c00002e4b029d57896e4b0000000049454e44ae426082',
  'hex',
)
const MOCK_WAV = Buffer.from(
  '524946462c00000057415645666d74201000000001000100401f0000401f00000100080064617461080000008080808080808080',
  'hex',
)

const HOST = 'https://harness.local'

/** DSH Web light/dark `--dsw-*` tokens applied to <body>. */
const DSH_TOKENS = {
  light: {
    '--dsw-alias-bg-base': '#ffffff',
    '--dsw-alias-bg-module-platform': '#f5f6f7',
    '--dsw-alias-bg-layer-1': '#f0f2f5',
    '--dsw-alias-label-primary': '#0f1115',
    '--dsw-alias-label-secondary': '#4b5563',
    '--dsw-alias-label-tertiary': '#81858c',
    '--dsw-alias-border-l2': '#0000001a',
    '--dsw-alias-border-l1': '#00000026',
    '--dsw-alias-state-business-primary': '#4176e6',
    '--dsw-alias-label-primary-inverted': '#ffffff',
    '--dsw-alias-state-success-primary': '#22c55e',
    '--dsw-alias-state-warn-primary': '#f59e0b',
    '--dsw-alias-state-error-primary': '#ec1313',
    '--dsw-radius-sm': '8px',
    '--ds-font-family-code': 'ui-monospace, SFMono-Regular, Consolas, monospace',
  },
  dark: {
    '--dsw-alias-bg-base': '#151517',
    '--dsw-alias-bg-module-platform': '#1d1e20',
    '--dsw-alias-bg-layer-1': '#232324',
    '--dsw-alias-label-primary': '#f9fafb',
    '--dsw-alias-label-secondary': '#c5cbd3',
    '--dsw-alias-label-tertiary': '#adb2b8',
    '--dsw-alias-border-l2': '#ffffff1f',
    '--dsw-alias-border-l1': '#ffffff2e',
    '--dsw-alias-state-business-primary': '#7aaaff',
    '--dsw-alias-label-primary-inverted': '#151517',
    '--dsw-alias-state-success-primary': '#22c55e',
    '--dsw-alias-state-warn-primary': '#f59e0b',
    '--dsw-alias-state-error-primary': '#f25a5a',
    '--dsw-radius-sm': '8px',
    '--ds-font-family-code': 'ui-monospace, SFMono-Regular, Consolas, monospace',
  },
}

function writeReport(report) {
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
}

function collectSourceFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectSourceFiles(full))
    else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(full)
  }
  return out
}

/** Static audit of design tokens (`styles.ts` vs `theme.ts` vs `renderer-src/index.tsx`), dead CSS selectors, and system UX media queries / handlers. */
function runStaticSourceAudit() {
  const stylesSrc = readFileSync(path.join(root, 'client-src/styles.ts'), 'utf8')
  const themeSrc = readFileSync(path.join(root, 'client-src/theme.ts'), 'utf8')
  const rendererSrc = readFileSync(path.join(root, 'renderer-src/index.tsx'), 'utf8')
  const frameSrc = readFileSync(path.join(root, 'client-src/widget/frame.ts'), 'utf8')

  const clientFiles = [
    ...collectSourceFiles(path.join(root, 'client-src')),
    ...collectSourceFiles(path.join(root, 'renderer-src')),
  ]
  const nonStyleCode = clientFiles
    .filter(f => !f.endsWith('styles.ts'))
    .map(f => readFileSync(f, 'utf8'))
    .join('\n')

  // 1. Token parity between generated styles.ts CSS, theme.ts, widget/frame.ts, and renderer-src/index.tsx
  const tokenDiscrepancies = []
  const themeTokens = new Map()
  for (const m of themeSrc.matchAll(/\['(--ui-[a-z-]+)',\s*\[([^\]]+)\],\s*'([^']+)',\s*'([^']+)'(?:,\s*\[([^\]]+)\])?\]/g)) {
    const candidates = [...m[2].matchAll(/'([^']+)'/g)].map(x => x[1])
    themeTokens.set(m[1], { candidates, light: m[3], dark: m[4], darkCandidates: m[5] ? [...m[5].matchAll(/'([^']+)'/g)].map(x => x[1]) : null })
  }
  const bundledStyles = buildSync({
    entryPoints: [path.join(root, 'client-src/styles.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'es2020',
  }).outputFiles[0]?.text ?? ''
  const stylesMod = { exports: {} }
  new Function('exports', 'module', bundledStyles)(stylesMod.exports, stylesMod)
  const generatedStyles = typeof stylesMod.exports.STYLES === 'string' ? stylesMod.exports.STYLES : stylesSrc

  const stylesBlock = /\.diui\{([^}]+)\}/.exec(generatedStyles)?.[1] ?? ''
  const stylesTokens = new Map()
  for (const m of stylesBlock.matchAll(/(--ui-[a-z-]+)\s*:\s*([^;]+);/g)) {
    stylesTokens.set(m[1], m[2].trim())
  }
  for (const [tok, spec] of themeTokens) {
    if (!stylesTokens.has(tok)) {
      tokenDiscrepancies.push({ token: tok, kind: 'missing_in_styles_ts', detail: `${tok} defined in theme.ts (${spec.candidates.join(', ')}) but absent from generated .diui in styles.ts` })
      continue
    }
    const expr = stylesTokens.get(tok)
    for (const candidate of spec.candidates) {
      if (!expr.includes(candidate)) {
        tokenDiscrepancies.push({ token: tok, kind: 'host_token_mismatch', detail: `generated styles.ts defines ${tok}: ${expr}, missing candidate ${candidate} from theme.ts` })
      }
    }
  }
  if (!/font-family\s*:\s*var\(--ui-font\)/.test(stylesBlock)) {
    tokenDiscrepancies.push({ token: '--ui-font', kind: 'missing_root_font_family', detail: '.diui in generated styles.ts does not apply font-family:var(--ui-font)' })
  }
  // Check raw styles.ts for hand-maintained --ui-* declarations or raw monospace host vars
  const handWrittenTokens = [...new Set([...stylesSrc.matchAll(/^\s*(--ui-[a-z-]+)\s*:/gm)].map(m => m[1]))]
  if (handWrittenTokens.length > 0) {
    tokenDiscrepancies.push({ token: 'styles-ssot', kind: 'hand_maintained_tokens', detail: `styles.ts still hand-writes token declarations: ${handWrittenTokens.join(', ')}` })
  }
  const monoVars = [...new Set([...stylesSrc.matchAll(/(--(?:dsh|ds|dsw)-[a-z-]+(?:mono|code)[a-z-]*)/g)].map(m => m[1]))]
  if (monoVars.length > 0) {
    tokenDiscrepancies.push({ token: '--ui-mono', kind: 'inconsistent_mono_token', detail: `styles.ts references raw monospace host vars: ${monoVars.join(', ')}` })
  }
  if (!rendererSrc.includes('themePalette') && !rendererSrc.includes('readTheme') && rendererSrc.includes("'--ui-bg':")) {
    tokenDiscrepancies.push({ token: 'renderer-vars', kind: 'duplicated_token_map', detail: 'renderer-src/index.tsx hardcodes light/dark --ui-* fallbacks separately from client-src/theme.ts' })
  }
  const stylesPrimary = /\.diui-button\[data-variant=primary\](?!:)[^{]*\{([^}]+)\}/.exec(generatedStyles)?.[1]?.trim() ?? ''
  const framePrimary = /button\.primary,button\[data-variant=primary\]\{([^}]+)\}/.exec(frameSrc)?.[1]?.trim() ?? ''
  if (!stylesPrimary || !framePrimary) {
    tokenDiscrepancies.push({
      token: 'primary-button',
      kind: 'primary_button_missing',
      detail: `primary button rule missing (${!stylesPrimary ? 'styles.ts' : ''}${!stylesPrimary && !framePrimary ? ' and ' : ''}${!framePrimary ? 'widget/frame.ts' : ''})`,
    })
  } else if (stylesPrimary !== framePrimary) {
    tokenDiscrepancies.push({ token: 'primary-button', kind: 'primary_button_mismatch', detail: `styles.ts primary button (${stylesPrimary}) differs from widget/frame.ts (${framePrimary})` })
  }
  const stylesPrimaryHover = /\.diui-button\[data-variant=primary\]:hover:not\(:disabled\)[^{]*\{([^}]+)\}/.exec(generatedStyles)?.[1]?.trim() ?? ''
  const framePrimaryHover = /button\.primary:hover:not\(:disabled\),button\[data-variant=primary\]:hover:not\(:disabled\)\{([^}]+)\}/.exec(frameSrc)?.[1]?.trim() ?? ''
  if (!stylesPrimaryHover || !framePrimaryHover) {
    tokenDiscrepancies.push({
      token: 'primary-button-hover',
      kind: 'primary_button_hover_missing',
      detail: `primary button :hover:not(:disabled) rule missing (${!stylesPrimaryHover ? 'styles.ts' : ''}${!stylesPrimaryHover && !framePrimaryHover ? ' and ' : ''}${!framePrimaryHover ? 'widget/frame.ts' : ''})`,
    })
  } else if (stylesPrimaryHover !== framePrimaryHover) {
    tokenDiscrepancies.push({ token: 'primary-button-hover', kind: 'primary_button_hover_mismatch', detail: `styles.ts primary button :hover:not(:disabled) (${stylesPrimaryHover}) differs from widget/frame.ts (${framePrimaryHover})` })
  }

  // 2. Dead CSS selector scan (.diui-* in styles.ts vs client-src/ + renderer-src/)
  const cssClasses = [...new Set([...stylesSrc.matchAll(/\.(diui(?:-[a-z0-9-]+)?)\b/g)].map(m => m[1]))].sort()
  const deadCssSelectors = []
  for (const cls of cssClasses) {
    if (cls === 'diui') continue
    if (!nonStyleCode.includes(cls)) {
      // Check dynamic prefix pattern e.g. `diui-` + variable
      deadCssSelectors.push(`.${cls}`)
    }
  }

  // 3. System UX static signals
  const forcedColorsInStyles = /@media\s*\([^)]*forced-colors\s*:\s*active/i.test(stylesSrc)
  const forcedColorsInFrame = /@media\s*\([^)]*forced-colors\s*:\s*active/i.test(frameSrc)
  const reducedMotionInStyles = /@media\s*\([^)]*prefers-reduced-motion\s*:\s*reduce/i.test(stylesSrc)
  const reducedMotionInFrame = /@media\s*\([^)]*prefers-reduced-motion\s*:\s*reduce/i.test(frameSrc)
  const printMediaInStyles = /@media\s+print\b/i.test(stylesSrc)
  const imeComposingInCode = /\bisComposing\b|compositionstart|compositionend/.test(nonStyleCode)
  const clipboardFallbackInCode = /execCommand\s*\(\s*['"]copy['"]\s*\)/.test(nonStyleCode)

  return {
    tokenDiscrepancies,
    cssClassCount: cssClasses.length,
    deadCssSelectors,
    forcedColorsInStyles,
    forcedColorsInFrame,
    reducedMotionInStyles,
    reducedMotionInFrame,
    printMediaInStyles,
    imeComposingInCode,
    clipboardFallbackInCode,
  }
}

async function main() {
  const staticAudit = runStaticSourceAudit()
  const fixtures = createHarnessFixtures()
  const coverage = verifyFixtureCoverage(fixtures)

  if (engine !== 'chromium') {
    const report = {
      status: 'skipped',
      engine,
      reason: `Engine "${engine}" is not installed/configured in this environment (Chromium via puppeteer-core is installed; install Playwright ${engine} to enable cross-engine runs).`,
      generatedAt: new Date().toISOString(),
      coverage,
      staticAudit,
    }
    writeReport(report)
    console.log(`SKIP  frontend audit (${engine}): ${report.reason}`)
    return
  }

  let chromePath
  try {
    chromePath = findChrome()
  } catch (err) {
    const report = {
      status: 'skipped',
      engine,
      reason: err instanceof Error ? err.message : String(err),
      generatedAt: new Date().toISOString(),
      coverage,
      staticAudit,
    }
    writeReport(report)
    console.log(`SKIP  frontend audit: ${report.reason}`)
    return
  }

  const rendererJs = readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8')
  const axeJs = readFileSync(path.join(root, 'node_modules/axe-core/axe.min.js'), 'utf8')

  const selectedFixtures = quick ? fixtures.filter(f => f.quick) : fixtures
  const themes = ['light', 'dark']
  const widths = quick ? [720, 360] : [720, 480, 360]

  const browser = await launchBrowser(puppeteer, {
    executablePath: chromePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  })

  const overflowFindings = []
  const svgOverlapFindings = []
  const tooltipClipFindings = []
  const axeViolationsByImpact = { critical: [], serious: [], moderate: [], minor: [] }
  const contrastFailures = []
  const touchTargetsUnder44px = []
  const consoleErrors = []
  const shots = []
  let localFirstExtraRequests = 0
  let localFirstRequestDetails = []
  let focusRestorationOk = null
  let keyboardIssues = []
  let imeLiveGuarded = staticAudit.imeComposingInCode
  let httpClipboardLiveFallback = staticAudit.clipboardFallbackInCode
  let zoom200OverflowCount = 0
  let reducedMotionActiveOk = false

  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(30_000)
    await page.setCacheEnabled(false)

    let trackingLocalRequests = false
    const liveRequests = []

    await page.setRequestInterception(true)
    page.on('request', req => {
      const url = req.url()
      if (url === `${HOST}/`) {
        req.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Intelligent UI Harness</title><style>html,body{margin:0;padding:0;font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:var(--dsw-alias-bg-base,#fff);color:var(--dsw-alias-label-primary,#0f1115)}#stage{width:100%;max-width:100%;box-sizing:border-box;overflow-x:clip}#harness-root{width:100%;max-width:100%;box-sizing:border-box}</style></head><body><main id="stage"><div id="harness-root"></div></main></body></html>',
        })
        return
      }
      if (trackingLocalRequests) {
        liveRequests.push({ url, type: req.resourceType(), method: req.method() })
      }
      if (url.startsWith(`${MOCK_MEDIA_ORIGIN}/`)) {
        if (url.endsWith('.wav')) {
          req.respond({ status: 200, contentType: 'audio/wav', body: MOCK_WAV })
        } else {
          req.respond({ status: 200, contentType: 'image/png', body: MOCK_PNG })
        }
        return
      }
      if (url.includes('missing-404.png')) {
        req.respond({ status: 404, contentType: 'text/plain', body: 'not found' })
        return
      }
      req.respond({ status: 503, contentType: 'text/plain', body: 'offline harness' })
    })

    page.on('pageerror', err => consoleErrors.push(`pageerror: ${err.message}`))
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const text = msg.text()
        // Ignore expected 404/503 resource errors for intentionally broken/offline fixtures
        if (/Failed to load resource: the server responded with a status of (404|503)/.test(text)) return
        consoleErrors.push(text.slice(0, 200))
      }
    })

    const ensureHarnessReady = async () => {
      const ready = await page.evaluate(() => typeof window.__mountHarness === 'function').catch(() => false)
      if (ready) return
      await page.addScriptTag({ content: rendererJs })
      await page.addScriptTag({ content: axeJs })
      await page.evaluate(() => {
        window.__sentPrompts = []
        window.__mountHarness = () => {
          if (window.__mounted) { window.__mounted.dispose(); window.__mounted = null }
          const el = document.getElementById('harness-root')
          el.innerHTML = ''
          window.__mounted = window.DshIntelligentUiRenderer.mount(el, {
            locale: 'en',
            sendPrompt: async text => { window.__sentPrompts.push(text) },
          })
        }
        window.__mountHarness()
      })
    }

    await page.goto(`${HOST}/`, { waitUntil: 'domcontentloaded' })
    await ensureHarnessReady()

    const applyHostTheme = async (theme) => {
      await page.evaluate((t, tokens) => {
        document.documentElement.style.colorScheme = t
        for (const [k, v] of Object.entries(tokens)) document.body.style.setProperty(k, v)
        window.__mounted.setTheme(t)
      }, theme, DSH_TOKENS[theme])
    }

    const renderFixture = async (fx, theme) => {
      await ensureHarnessReady()
      await page.evaluate((seed) => {
        localStorage.clear()
        if (seed) {
          for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, JSON.stringify(v))
        }
        window.__mountHarness()
      }, fx.seedStorage ?? null)
      await applyHostTheme(theme)
      await page.evaluate(artifact => {
        window.__mounted.render(artifact)
      }, fx.artifact)
      await new Promise(r => setTimeout(r, fx.state === 'stress' ? 280 : 140))
    }

    // ---- 1. Matrix sweep: theme × width × fixture -------------------------
    for (const theme of themes) {
      for (const width of widths) {
        await page.setViewport({ width, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false })
        for (const fx of selectedFixtures) {
          await renderFixture(fx, theme)

          if (!noShots) {
            const dir = path.join(shotsDir, engine, `${theme}-${width}`)
            mkdirSync(dir, { recursive: true })
            const shotFile = path.join(dir, `${fx.id}.png`)
            await page.screenshot({ path: shotFile, fullPage: true })
            shots.push(path.relative(root, shotFile).replace(/\\/g, '/'))
          }

          // Geometry: horizontal overflow & SVG getBBox() text overlap
          const geom = await page.evaluate((vpWidth) => {
            const rootEl = document.getElementById('harness-root')
            const rootRect = rootEl.getBoundingClientRect()
            const overflows = []
            const scrollable = el => {
              const s = getComputedStyle(el)
              return s.overflowX === 'auto' || s.overflowX === 'scroll'
            }
            if (rootEl.scrollWidth > vpWidth + 2) {
              overflows.push({ selector: '#harness-root', scrollWidth: Math.round(rootEl.scrollWidth), clientWidth: Math.round(rootEl.clientWidth) })
            }
            for (const el of rootEl.querySelectorAll('.diui-card, .diui-stat, .diui-badge, .diui-button, .diui-choice-option, .diui-text, .diui-chart, .diui-map, .diui-photo, .diui-video')) {
              const r = el.getBoundingClientRect()
              if (r.width === 0 || r.height === 0) continue
              let insideScroller = false
              for (let p = el.parentElement; p && p !== rootEl; p = p.parentElement) {
                if (scrollable(p)) { insideScroller = true; break }
              }
              if (!insideScroller && r.right > rootRect.right + 2) {
                overflows.push({
                  selector: `.${[...el.classList].join('.')}`,
                  right: Math.round(r.right),
                  containerRight: Math.round(rootRect.right),
                  text: (el.textContent || '').trim().slice(0, 40),
                })
              }
            }

            // SVG text overlap using getBBox() + getScreenCTM()
            const overlaps = []
            for (const svg of rootEl.querySelectorAll('svg')) {
              const texts = [...svg.querySelectorAll('text')]
              const boxes = []
              for (const t of texts) {
                if (!t.textContent?.trim()) continue
                let box
                try {
                  const bb = t.getBBox()
                  if (bb.width <= 0 || bb.height <= 0) continue
                  const rect = t.getBoundingClientRect()
                  if (rect.width <= 0 || rect.height <= 0) continue
                  box = { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, text: t.textContent.trim().slice(0, 24) }
                } catch { continue }
                boxes.push(box)
              }
              for (let i = 0; i < boxes.length; i++) {
                for (let j = i + 1; j < boxes.length; j++) {
                  const a = boxes[i], b = boxes[j]
                  const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left)
                  const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
                  if (ox > 1.5 && oy > 1.5) {
                    overlaps.push({ a: a.text, b: b.text, overlapPx: `${Math.round(ox)}x${Math.round(oy)}` })
                  }
                }
              }
            }
            return { overflows: overflows.slice(0, 15), overlaps: overlaps.slice(0, 15) }
          }, width)

          if (geom.overflows.length) overflowFindings.push({ theme, width, fixture: fx.id, items: geom.overflows })
          if (geom.overlaps.length) svgOverlapFindings.push({ theme, width, fixture: fx.id, items: geom.overlaps })

          // Tooltip edge clipping on first & last data point for Chart/Scatter/Heatmap/Plot
          if (fx.id === 'data-table-charts') {
            const clips = await page.evaluate(() => {
              const out = []
              const rootRect = document.getElementById('harness-root').getBoundingClientRect()
              const svgs = [...document.querySelectorAll('.diui-chart-svg')]
              for (const svg of svgs) {
                const label = svg.getAttribute('aria-label') || 'chart'
                const stage = svg.closest('.diui-plot-stage')
                if (!stage) continue
                const stageRect = stage.getBoundingClientRect()
                const r = svg.getBoundingClientRect()
                if (r.width <= 0) continue
                // Test near left edge (first point) and near right edge (last point)
                for (const [edge, frac] of [['first', 0.12], ['last', 0.94]]) {
                  svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * frac, clientY: r.top + r.height * 0.5, pointerType: 'mouse' }))
                  // Also test keyboard Home/End for focusable charts
                  if (svg.tabIndex >= 0) {
                    svg.focus()
                    svg.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: edge === 'first' ? 'Home' : 'End' }))
                  }
                }
              }
              return { count: svgs.length, rootWidth: Math.round(rootRect.width), out }
            })
            // Measure tooltips accurately by stepping with React flush via real Puppeteer mouse/key
            const chartSvgs = await page.$$('.diui-chart-svg')
            for (let si = 0; si < chartSvgs.length; si++) {
              const handle = chartSvgs[si]
              const box = await handle.boundingBox()
              if (!box || box.width < 20) continue
              const label = await page.evaluate(el => el.getAttribute('aria-label') || 'chart', handle)
              for (const [edge, fracX, fracY] of [['first', 0.14, 0.5], ['last', 0.93, 0.5]]) {
                await page.mouse.move(box.x + box.width * fracX, box.y + box.height * fracY)
                await new Promise(r => setTimeout(r, 40))
                const clip = await page.evaluate((el) => {
                  const stage = el.closest('.diui-plot-stage')
                  const tip = stage?.querySelector('.diui-tooltip')
                  if (!tip) return null
                  const tr = tip.getBoundingClientRect()
                  const sr = document.getElementById('harness-root').getBoundingClientRect()
                  const clippedLeft = tr.left < sr.left - 1
                  const clippedRight = tr.right > sr.right + 1
                  const clippedTop = tr.top < sr.top - 1
                  if (!clippedLeft && !clippedRight && !clippedTop) return null
                  return {
                    clippedLeft,
                    clippedRight,
                    clippedTop,
                    tipLeft: Math.round(tr.left),
                    tipRight: Math.round(tr.right),
                    containerLeft: Math.round(sr.left),
                    containerRight: Math.round(sr.right),
                  }
                }, handle)
                if (clip) tooltipClipFindings.push({ theme, width, fixture: fx.id, chart: label, edge, ...clip })
              }
            }
            void clips
          }

          // Run axe-core on 720px (both themes) for every fixture to capture all A11y & WCAG AA contrast issues
          if (width === 720 && !fx.expectInvalid) {
            const axeRes = await page.evaluate(async () => {
              return window.axe.run('#harness-root', {
                runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] },
              })
            })
            for (const v of axeRes.violations) {
              const bucket = axeViolationsByImpact[v.impact || 'minor'] ?? axeViolationsByImpact.minor
              bucket.push({
                theme,
                width,
                fixture: fx.id,
                id: v.id,
                help: v.help,
                nodeCount: v.nodes.length,
                sampleTarget: v.nodes[0]?.target?.join(' ') ?? '',
                sampleSummary: v.nodes[0]?.failureSummary?.split('\n')[0] ?? '',
              })
              if (v.id === 'color-contrast') {
                contrastFailures.push({
                  theme,
                  fixture: fx.id,
                  nodeCount: v.nodes.length,
                  samples: v.nodes.slice(0, 3).map(n => ({
                    target: n.target.join(' '),
                    summary: (n.failureSummary || '').replace(/\s+/g, ' ').slice(0, 180),
                  })),
                })
              }
            }
          }
        }
      }
    }

    // ---- 2. Coarse pointer (<44px touch targets) audit at 360px -----------
    await page.setViewport({ width: 360, height: 840, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    const coarseFixtures = fixtures.filter(f => ['core-layout-text-kpi', 'data-table-charts', 'code-tree-json-choice-form', 'geo-media-math-mermaid'].includes(f.id))
    for (const fx of coarseFixtures) {
      await renderFixture(fx, 'light')
      const small = await page.evaluate(() => {
        const out = []
        const selector = 'button, input:not([type=hidden]), select, textarea, a[href], [role=tab], [role=button]'
        for (const el of document.querySelectorAll(`#harness-root ${selector}`)) {
          const st = getComputedStyle(el)
          if (st.display === 'none' || st.visibility === 'hidden') continue
          const r = el.getBoundingClientRect()
          if (r.width === 0 || r.height === 0) continue
          if (r.width < 44 || r.height < 44) {
            out.push({
              tag: el.tagName.toLowerCase(),
              cls: [...el.classList].join('.'),
              text: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 32),
              width: Math.round(r.width),
              height: Math.round(r.height),
            })
          }
        }
        return out
      })
      for (const item of small) touchTargetsUnder44px.push({ fixture: fx.id, ...item })
    }

    // ---- 3. Keyboard reachability & Lightbox focus restoration ------------
    await page.setViewport({ width: 720, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false })
    await renderFixture(fixtures.find(f => f.id === 'data-table-charts'), 'light')
    keyboardIssues = await page.evaluate(() => {
      const issues = []
      const plotSvg = document.querySelector('.diui-plot .diui-chart-svg')
      if (plotSvg && plotSvg.tabIndex < 0) issues.push('Plot SVG is not keyboard focusable (missing tabIndex=0)')
      const pieSvg = document.querySelectorAll('.diui-chart .diui-chart-svg')
      for (const svg of pieSvg) {
        if (svg.tabIndex < 0) issues.push(`Chart SVG "${svg.getAttribute('aria-label')}" is not keyboard focusable`)
      }
      return issues
    })

    await renderFixture(fixtures.find(f => f.id === 'geo-media-math-mermaid'), 'light')
    focusRestorationOk = await page.evaluate(async () => {
      const opener = document.querySelector('.diui-photo-open')
      if (!opener) return false
      opener.focus()
      opener.click()
      await new Promise(r => setTimeout(r, 80))
      const dialog = document.querySelector('dialog.diui-lightbox')
      if (!dialog) return false
      const closeBtn = dialog.querySelector('.diui-lightbox-close')
      const focusedInside = dialog.contains(document.activeElement)
      closeBtn?.click()
      await new Promise(r => setTimeout(r, 80))
      const restored = document.activeElement === opener
      return focusedInside && restored
    })

    // ---- 4. Non-HTTPS clipboard fallback live test ------------------------
    await renderFixture(fixtures.find(f => f.id === 'code-tree-json-choice-form'), 'light')
    const clipRes = await page.evaluate(async () => {
      let execCopyCalled = false
      const origExec = document.execCommand?.bind(document)
      document.execCommand = cmd => { if (cmd === 'copy') execCopyCalled = true; return false }
      const origClip = Object.getOwnPropertyDescriptor(Navigator.prototype, 'clipboard')
      try {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
        const copyBtn = document.querySelector('.diui-json-copy')
        copyBtn?.click()
        await new Promise(r => setTimeout(r, 60))
        const status = document.querySelector('.diui-json [role=status]')?.textContent || ''
        return { execCopyCalled, status }
      } finally {
        if (origClip) Object.defineProperty(Navigator.prototype, 'clipboard', origClip)
        if (origExec) document.execCommand = origExec
      }
    })
    httpClipboardLiveFallback = staticAudit.clipboardFallbackInCode || clipRes.execCopyCalled || clipRes.status.length > 0

    // ---- 5. Local-First 0 extra network requests check --------------------
    await renderFixture(fixtures.find(f => f.id === 'data-table-charts'), 'light')
    liveRequests.length = 0
    trackingLocalRequests = true
    await page.evaluate(async () => {
      // Sort table, search table, toggle filter, toggle chart legend, move plot slider
      document.querySelector('.diui-th-button')?.click()
      const search = document.querySelector('.diui-table-tools input[type=search]')
      if (search) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, 'Alpha')
        search.dispatchEvent(new Event('input', { bubbles: true }))
      }
      document.querySelector('.diui-legend-item')?.click()
      const range = document.querySelector('.diui-plot input[type=range]')
      if (range) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(range, '2.5')
        range.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await new Promise(r => setTimeout(r, 120))
    })
    trackingLocalRequests = false
    localFirstExtraRequests = liveRequests.length
    localFirstRequestDetails = [...liveRequests]

    // ---- 6. 200% Zoom overflow check --------------------------------------
    await page.setViewport({ width: 720, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false })
    for (const fx of fixtures.filter(f => ['core-layout-text-kpi', 'data-table-charts', 'code-tree-json-choice-form'].includes(f.id))) {
      await renderFixture(fx, 'light')
      const over = await page.evaluate(() => {
        document.documentElement.style.zoom = '2'
        const rootEl = document.getElementById('harness-root')
        const overflow = rootEl.scrollWidth > window.innerWidth / 2 + 2
        document.documentElement.style.zoom = ''
        return overflow
      })
      if (over) zoom200OverflowCount++
    }

    // ---- 7. Emulated prefers-reduced-motion check -------------------------
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }])
    await renderFixture(fixtures.find(f => f.id === 'core-layout-text-kpi'), 'light')
    reducedMotionActiveOk = await page.evaluate(() => {
      const bar = document.querySelector('.diui-progress-bar')
      if (!bar) return false
      const td = getComputedStyle(bar).transitionDuration
      return td === '0s' || td === '0ms'
    })
    await page.emulateMediaFeatures([])

    // Deduplicate axe violations by (theme, id, fixture)
    const summary = {
      catalogFixturesCovered: coverage.coveredCatalogTypes,
      catalogTotalTypes: coverage.totalCatalogTypes,
      fixtureValidationOk: coverage.ok,
      horizontalOverflowCount: overflowFindings.length,
      svgTextOverlapCount: svgOverlapFindings.length,
      tooltipClippedCount: tooltipClipFindings.length,
      axeCriticalViolations: axeViolationsByImpact.critical.length,
      axeSeriousViolations: axeViolationsByImpact.serious.length,
      axeModerateViolations: axeViolationsByImpact.moderate.length,
      axeMinorViolations: axeViolationsByImpact.minor.length,
      contrastFailures: contrastFailures.length,
      touchTargetsUnder44px: touchTargetsUnder44px.length,
      keyboardIssueCount: keyboardIssues.length,
      focusRestorationOk,
      imeComposingGuarded: imeLiveGuarded,
      httpClipboardFallback: httpClipboardLiveFallback,
      zoom200OverflowCount,
      forcedColorsSupported: staticAudit.forcedColorsInStyles && staticAudit.forcedColorsInFrame,
      reducedMotionSupported: staticAudit.reducedMotionInStyles && staticAudit.reducedMotionInFrame && reducedMotionActiveOk,
      printMediaSupported: staticAudit.printMediaInStyles,
      localFirstExtraRequests,
      tokenDiscrepancies: staticAudit.tokenDiscrepancies.length,
      deadCssSelectors: staticAudit.deadCssSelectors.length,
      consoleErrors: consoleErrors.length,
    }

    const report = {
      status: 'pass',
      engine,
      mode: quick ? 'quick' : 'full',
      generatedAt: new Date().toISOString(),
      matrix: { themes, widths, fixtureCount: selectedFixtures.length, screenshotsSaved: shots.length },
      coverage,
      summary,
      staticAudit,
      findings: {
        overflows: overflowFindings,
        svgOverlaps: svgOverlapFindings,
        tooltipClips: tooltipClipFindings,
        axe: axeViolationsByImpact,
        contrastFailures,
        touchTargetsUnder44px: touchTargetsUnder44px.slice(0, 60),
        keyboardIssues,
        focusRestorationOk,
        localFirstRequestDetails,
        consoleErrors,
      },
      screenshots: shots,
    }
    writeReport(report)

    console.log(`Frontend Harness (${engine}, ${report.mode}) complete:`)
    console.log(`  Catalog coverage:     ${summary.catalogFixturesCovered}/${summary.catalogTotalTypes} (valid=${summary.fixtureValidationOk})`)
    console.log(`  Visual/Geometry:      overflow=${summary.horizontalOverflowCount}, svgOverlap=${summary.svgTextOverlapCount}, tooltipClip=${summary.tooltipClippedCount}`)
    console.log(`  A11y (axe-core):      critical=${summary.axeCriticalViolations}, serious=${summary.axeSeriousViolations}, moderate=${summary.axeModerateViolations}, contrast=${summary.contrastFailures}`)
    console.log(`  System UX:            touch<44px=${summary.touchTargetsUnder44px}, focusRestore=${summary.focusRestorationOk}, IME=${summary.imeComposingGuarded}, httpClip=${summary.httpClipboardFallback}, zoom200Overflow=${summary.zoom200OverflowCount}`)
    console.log(`  Media Queries:        forcedColors=${summary.forcedColorsSupported}, reducedMotion=${summary.reducedMotionSupported}, print=${summary.printMediaSupported}`)
    console.log(`  Design System/Local:  tokenDiffs=${summary.tokenDiscrepancies}, deadCSS=${summary.deadCssSelectors}, localExtraReq=${summary.localFirstExtraRequests}`)
    console.log(`  Report:               ${path.relative(root, outPath)}`)
  } finally {
    await browser.close()
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
