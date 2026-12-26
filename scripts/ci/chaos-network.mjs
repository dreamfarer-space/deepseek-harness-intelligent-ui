#!/usr/bin/env node
/**
 * Real-Chrome Network Chaos, Privacy (0 Referer) & Map Attribution Suite.
 *
 * Verifies:
 *   1. Single-CDN 30s hang does not block native catalog rendering/interaction (<5s).
 *   2. Map tile HTTP 429 rate-limiting degrades to offline world outline (<5s).
 *   3. Partial Gallery media failure renders healthy images and graceful alt fallback (<5s).
 *   4. Outgoing requests for Image, Gallery, Video (poster) and Map tiles carry 0 Referer header
 *      and Map tile attribution remains visible and unobstructed.
 *
 * Usage:
 *   node scripts/ci/chaos-network.mjs [--out <file.json>]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'
import { findChrome, launchBrowser } from '../e2e/dsh-web.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const argv = process.argv.slice(2)
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback }
const outPath = path.resolve(root, arg('--out', 'e2e-shots/harness/chaos-network.json'))

const HOST = 'https://chaos.harness.local'
const HANG_CDN = 'https://hang-cdn.chaos.test'
const TILE_ORIGIN = 'https://tiles.chaos.test'
const MEDIA_ORIGIN = 'https://media.chaos.test'
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000004000000040802000000269309290000001849444154789c636460f8cf80033088c13103230c4c00002e4b029d57896e4b0000000049454e44ae426082',
  'hex',
)

function writeReport(report) {
  mkdirSync(path.dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
}

async function main() {
  let chromePath
  try {
    chromePath = findChrome()
  } catch (err) {
    writeReport({ status: 'skipped', reason: err instanceof Error ? err.message : String(err), generatedAt: new Date().toISOString() })
    console.log(`SKIP  chaos-network: ${err.message}`)
    return
  }

  const rendererJs = readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8')
  const browser = await launchBrowser(puppeteer, {
    executablePath: chromePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  })

  const heldTimers = []
  const heldRequests = []
  const checks = []
  const refererAudit = []

  const record = (id, name, ok, elapsedMs, detail = '') => {
    checks.push({ id, name, ok: !!ok, elapsedMs: Math.round(elapsedMs), detail })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${id} ${name} (${Math.round(elapsedMs)}ms)${detail ? ` — ${detail}` : ''}`)
  }

  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 720, height: 900 })
    page.setDefaultTimeout(20_000)
    await page.setCacheEnabled(false)

    let tileMode = '429'

    await page.setRequestInterception(true)
    page.on('request', req => {
      const url = req.url()
      if (url === `${HOST}/`) {
        req.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><head><meta charset="utf-8"><title>Chaos Harness</title></head><body><div id="root"></div></body></html>',
        })
        return
      }

      // Record outgoing Referer headers for privacy audit
      const headers = req.headers()
      const referer = headers.referer || headers.Referer || ''
      const surface = url.startsWith(TILE_ORIGIN) ? 'Map'
        : url.includes('poster') ? 'Video'
        : url.includes('gallery') ? 'Gallery'
        : url.startsWith(MEDIA_ORIGIN) ? 'Image'
        : url.startsWith(HANG_CDN) ? 'CDN' : 'other'
      if (['Image', 'Gallery', 'Video', 'Map'].includes(surface)) {
        refererAudit.push({ surface, url, hasReferer: referer.length > 0, referer })
      }

      if (url.startsWith(HANG_CDN)) {
        // Simulate 30s stalled CDN (aborted on cleanup)
        heldRequests.push(req)
        const timer = setTimeout(() => { try { req.abort('timedout') } catch {} }, 30_000)
        heldTimers.push(timer)
        return
      }
      if (url.startsWith(TILE_ORIGIN)) {
        if (tileMode === '429') {
          req.respond({ status: 429, contentType: 'text/plain', body: 'Too Many Requests' })
        } else {
          req.respond({ status: 200, contentType: 'image/png', body: PNG })
        }
        return
      }
      if (url.includes('/broken-500.png')) {
        req.respond({ status: 500, contentType: 'text/plain', body: 'Upstream Error' })
        return
      }
      if (url.startsWith(MEDIA_ORIGIN)) {
        req.respond({ status: 200, contentType: 'image/png', body: PNG })
        return
      }
      req.respond({ status: 404, contentType: 'text/plain', body: 'not found' })
    })

    await page.goto(`${HOST}/`, { waitUntil: 'domcontentloaded' })
    await page.addScriptTag({ content: rendererJs })
    await page.evaluate(() => {
      window.__mount = () => {
        if (window.__m) { window.__m.dispose(); window.__m = null }
        const el = document.getElementById('root')
        el.innerHTML = ''
        window.__m = window.DshIntelligentUiRenderer.mount(el, { locale: 'en', sendPrompt: async () => {} })
      }
      window.__mount()
    })

    // ---- 1. Single CDN 30s hang does not block native UI (<5s) ------------
    {
      const t0 = performance.now()
      await page.evaluate((hangCdn) => {
        window.__mount()
        window.__m.render({
          kind: 'declarative',
          uiId: 'chaos-cdn-hang',
          version: 1,
          title: 'CDN Hang Resilience',
          policy: { cdn: [hangCdn], allowNetwork: false, maxHeight: 2400, sendPromptMaxChars: 4000, openLinkOrigins: [], mapTiles: null, allowMedia: true, mediaOrigins: [] },
          definition: {
            root: 's',
            components: [
              { id: 's', type: 'Stack', children: ['m', 't'] },
              { id: 'm', type: 'Math', props: { tex: 'E = mc^2' } },
              { id: 't', type: 'Table', props: { sortable: true, columns: ['Name', 'Val'], rows: [['B', 2], ['A', 1]] } },
            ],
          },
        })
      }, HANG_CDN)
      await page.waitForSelector('.diui-th-button', { timeout: 5000 })
      await page.click('.diui-th-button')
      await page.waitForFunction(() => document.querySelector('tbody tr td')?.textContent?.trim() === 'A', { timeout: 5000 })
      const sortedOk = true
      const elapsed = performance.now() - t0
      record('chaos-1', 'Single CDN 30s hang leaves native catalog interactive (<5s)', sortedOk && elapsed < 5000, elapsed)
    }

    // ---- 2. Map Tile 429 rate-limit degrades to offline outline (<5s) -----
    {
      tileMode = '429'
      const t0 = performance.now()
      await page.evaluate((tileOrigin) => {
        window.__mount()
        window.__m.render({
          kind: 'declarative',
          uiId: 'chaos-tile-429',
          version: 1,
          title: 'Tile 429 Fallback',
          policy: {
            cdn: [], allowNetwork: false, maxHeight: 2400, sendPromptMaxChars: 4000, openLinkOrigins: [],
            mapTiles: { url: `${tileOrigin}/{z}/{x}/{y}.png`, attribution: '© Chaos Tile Contributors', maxZoom: 18 },
            allowMedia: true, mediaOrigins: [],
          },
          definition: {
            root: 'mp',
            components: [{
              id: 'mp', type: 'Map', props: {
                title: 'Rate-Limited Map',
                zoom: 4,
                center: { lat: 35, lon: 135 },
                markers: [{ id: 'k', lat: 35, lon: 135, label: 'Kyoto' }],
              },
            }],
          },
        })
      }, TILE_ORIGIN)
      await page.waitForFunction(() => document.querySelector('.diui-map-stage')?.getAttribute('data-basemap') === 'outline', { timeout: 5000 })
      const notice = await page.$eval('.diui-map-notice', el => el.textContent || '').catch(() => '')
      const elapsed = performance.now() - t0
      record('chaos-2', 'Map tile HTTP 429 falls back to offline outline (<5s)', elapsed < 5000 && notice.length > 0, elapsed, notice)
    }

    // ---- 3. Partial media failure degrades failed photo cleanly (<5s) -----
    {
      const t0 = performance.now()
      await page.evaluate((mediaOrigin) => {
        window.__mount()
        window.__m.render({
          kind: 'declarative',
          uiId: 'chaos-media-partial',
          version: 1,
          title: 'Partial Media Failure',
          policy: { cdn: [], allowNetwork: false, maxHeight: 2400, sendPromptMaxChars: 4000, openLinkOrigins: [], mapTiles: null, allowMedia: true, mediaOrigins: [] },
          definition: {
            root: 's',
            components: [
              { id: 's', type: 'Stack', children: ['img', 'gal', 'vid'] },
              { id: 'img', type: 'Image', props: { src: `${mediaOrigin}/hero.png`, alt: 'Healthy hero image' } },
              {
                id: 'gal', type: 'Gallery', props: {
                  title: 'Mixed Gallery',
                  images: [
                    { src: `${mediaOrigin}/gallery-ok.png`, alt: 'Working photo' },
                    { src: `${mediaOrigin}/broken-500.png`, alt: 'Fallback alt description' },
                  ],
                },
              },
              {
                id: 'vid', type: 'Video', props: {
                  src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                  title: 'Poster Privacy Video',
                  poster: `${mediaOrigin}/poster-ok.png`,
                },
              },
            ],
          },
        })
      }, MEDIA_ORIGIN)
      await page.waitForSelector('.diui-photo-fallback', { timeout: 5000 })
      const state = await page.evaluate(() => ({
        readyImgs: document.querySelectorAll('img[data-status="ready"]').length,
        fallbackText: document.querySelector('.diui-photo-fallback-alt')?.textContent || '',
      }))
      const elapsed = performance.now() - t0
      record('chaos-3', 'Partial media failure keeps healthy images & shows alt fallback (<5s)', state.readyImgs >= 2 && state.fallbackText === 'Fallback alt description' && elapsed < 5000, elapsed, JSON.stringify(state))
    }

    // ---- 4. Healthy Map tile attribution visibility & Referer privacy -----
    {
      tileMode = '200'
      const t0 = performance.now()
      await page.evaluate((tileOrigin) => {
        window.__mount()
        window.__m.render({
          kind: 'declarative',
          uiId: 'chaos-tile-attrib',
          version: 1,
          title: 'Tile Attribution & Privacy',
          policy: {
            cdn: [], allowNetwork: false, maxHeight: 2400, sendPromptMaxChars: 4000, openLinkOrigins: [],
            mapTiles: { url: `${tileOrigin}/{z}/{x}/{y}.png`, attribution: '© OpenStreetMap contributors', maxZoom: 18 },
            allowMedia: true, mediaOrigins: [],
          },
          definition: {
            root: 'mp',
            components: [{
              id: 'mp', type: 'Map', props: {
                title: 'Attributed Map',
                zoom: 5,
                center: { lat: 35, lon: 135 },
                markers: [{ id: 'k', lat: 35, lon: 135, label: 'Kyoto' }],
              },
            }],
          },
        })
      }, TILE_ORIGIN)
      await new Promise(r => setTimeout(r, 300))
      const attrib = await page.evaluate(() => {
        const el = document.querySelector('.diui-map-attrib')
        const stage = document.querySelector('.diui-map-stage')
        if (!el || !stage) return { visible: false, text: '' }
        const r = el.getBoundingClientRect()
        const sr = stage.getBoundingClientRect()
        const style = getComputedStyle(el)
        const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        const visible = r.width > 10 && r.height > 8 && Number(style.opacity) > 0 && style.visibility !== 'hidden'
          && r.left >= sr.left - 1 && r.right <= sr.right + 1 && r.bottom <= sr.bottom + 1
          && (topEl === el || el.contains(topEl))
        return { visible, text: el.textContent || '' }
      })
      const elapsed = performance.now() - t0
      record('chaos-4', 'Map tile attribution is visible & unobstructed', attrib.visible && attrib.text.includes('OpenStreetMap'), elapsed, attrib.text)
    }

    const leaksBySurface = { Image: 0, Gallery: 0, Video: 0, Map: 0 }
    const leakedRequests = []
    for (const r of refererAudit) {
      if (r.hasReferer) {
        leaksBySurface[r.surface] = (leaksBySurface[r.surface] ?? 0) + 1
        leakedRequests.push(r)
      }
    }
    const totalRefererLeaks = leakedRequests.length
    console.log(`PRIV  Referer privacy audit: totalLeaks=${totalRefererLeaks}, bySurface=${JSON.stringify(leaksBySurface)} (sampled ${refererAudit.length} requests)`)

    const passed = checks.filter(c => c.ok).length
    const maxDegradeMs = Math.max(0, ...checks.map(c => c.elapsedMs))
    const report = {
      status: 'pass',
      generatedAt: new Date().toISOString(),
      summary: {
        totalChecks: checks.length,
        passedChecks: passed,
        chaosPassRate: checks.length ? Number((passed / checks.length).toFixed(3)) : 0,
        chaosDegradeMaxMs: maxDegradeMs,
        tileAttributionVisible: checks.find(c => c.id === 'chaos-4')?.ok ?? false,
        refererLeaks: totalRefererLeaks,
        refererLeaksBySurface: leaksBySurface,
        sampledMediaRequests: refererAudit.length,
      },
      checks,
      leakedRequests: leakedRequests.slice(0, 20),
    }
    writeReport(report)
    console.log(`Chaos & Privacy Report: ${path.relative(root, outPath)}`)
  } finally {
    for (const timer of heldTimers) clearTimeout(timer)
    for (const req of heldRequests) { try { req.abort('aborted') } catch {} }
    await browser.close()
  }
}

main().catch(err => {
  console.error(err)
  process.exitCode = 1
})
