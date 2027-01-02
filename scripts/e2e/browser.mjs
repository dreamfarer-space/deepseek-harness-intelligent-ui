// End-to-end driver for a running DSH Web (real DSH, real plugin, real browser).
// The model behind it is whatever DEEPSEEK_BASE_URL points at; with
// scripts/e2e/mock-deepseek.mjs the answers are scripted (see scenarios.mjs),
// so this validates rendering, streaming, interaction, persistence and
// isolation, not the model's own choice of presentation.
//
// Usage: node scripts/e2e/browser.mjs <dsh-web-url-with-token> <out-dir> <mock-log-file> [--record]
//   --record  also capture a screencast to <out-dir>/frames (+ frames.txt for ffmpeg concat)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer-core'
import semver from 'semver'
import { gotoWithRetry, launchBrowser } from './dsh-web.mjs'

const [url, outDir, mockLog] = process.argv.slice(2)
const RECORD = process.argv.includes('--record')
const SESSION_ONLY = process.env.E2E_SESSION_ONLY === '1'
const DATA_ONLY = process.env.E2E_DATA_ONLY === '1'
const COMPOSE_ONLY = process.env.E2E_COMPOSE_ONLY === '1'
if (!url || !outDir || !mockLog) {
  console.error('usage: node scripts/e2e/browser.mjs <url> <out-dir> <mock-log> [--record]')
  process.exit(2)
}
const shots = path.join(outDir, 'screenshots')
mkdirSync(shots, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}
const mock = () => readFileSync(mockLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.decision)

const browser = await launchBrowser(puppeteer, {
  defaultViewport: { width: 1280, height: 860 },
  // Software WebGL so three.js renders in headless Chrome.
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--hide-scrollbars',
    // GitHub's Linux runners disallow the unprivileged user namespaces Chrome's sandbox needs.
    ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
})
const page = await browser.newPage()
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
const pageErrors = []
const requestFailures = []
page.on('pageerror', e => pageErrors.push('pageerror: ' + e.message))
page.on('console', m => { if (m.type() === 'error') pageErrors.push(`console.error: ${m.text().slice(0, 200)}`) })
page.on('requestfailed', req => {
  const target = new URL(req.url())
  requestFailures.push(`${target.origin}${target.pathname}: ${req.failure()?.errorText}`)
})

// ---- optional real-time screencast -------------------------------------------
const frames = []
let cdp
const framesDir = path.join(outDir, 'frames')
async function startRecording() {
  rmSync(framesDir, { recursive: true, force: true })
  mkdirSync(framesDir, { recursive: true })
  cdp = await page.target().createCDPSession()
  cdp.on('Page.screencastFrame', async ({ data, sessionId, metadata }) => {
    const file = `f${String(frames.length).padStart(5, '0')}.jpg`
    frames.push({ file, t: metadata.timestamp })
    writeFileSync(path.join(framesDir, file), Buffer.from(data, 'base64'))
    try { await cdp.send('Page.screencastFrameAck', { sessionId }) } catch { /* closing */ }
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, everyNthFrame: 1 })
}
async function stopRecording() {
  if (!cdp) return
  try { await cdp.send('Page.stopScreencast') } catch { /* closed */ }
  // ffmpeg concat list with real frame durations; long idle gaps are capped.
  const lines = []
  frames.forEach((f, i) => {
    const next = frames[i + 1]
    const d = next ? Math.min(1.2, Math.max(0.04, next.t - f.t)) : 1.5
    lines.push(`file '${f.file}'`, `duration ${d.toFixed(3)}`)
  })
  if (frames.length) lines.push(`file '${frames.at(-1).file}'`)
  writeFileSync(path.join(framesDir, 'frames.txt'), lines.join('\n'))
}

// ---- demo helpers: caption banner and a visible cursor -----------------------
async function caption(text) {
  if (!RECORD) return
  await page.evaluate((t) => {
    let el = document.getElementById('e2e-caption')
    if (!el) {
      el = document.createElement('div')
      el.id = 'e2e-caption'
      el.style.cssText = 'position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:99999;background:rgba(15,17,21,.86);color:#fff;font:600 14px/1.4 system-ui,sans-serif;padding:7px 16px;border-radius:999px;pointer-events:none;box-shadow:0 6px 24px rgba(0,0,0,.25);max-width:90vw;text-align:center'
      document.body.appendChild(el)
    }
    el.textContent = t
  }, text)
}
async function cursorAt(x, y) {
  if (!RECORD) return
  await page.evaluate((x, y) => {
    let el = document.getElementById('e2e-cursor')
    if (!el) {
      el = document.createElement('div')
      el.id = 'e2e-cursor'
      el.style.cssText = 'position:fixed;z-index:99999;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(65,118,230,.35);border:2px solid #4176e6;pointer-events:none;transition:left .05s,top .05s'
      document.body.appendChild(el)
    }
    el.style.left = x + 'px'
    el.style.top = y + 'px'
  }, x, y)
}
async function moveMouse(x, y, steps = 1) {
  await page.mouse.move(x, y, { steps })
  await cursorAt(x, y)
}

// ---- DSH helpers ---------------------------------------------------------------
async function send(text) {
  const box = await page.waitForSelector('textarea, [contenteditable="true"]', { timeout: 15000 })
  const read = () => box.evaluate(el => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') ? el.value : (el.textContent || ''))
  for (let attempt = 0; attempt < 2; attempt++) {
    await box.click()
    if (attempt > 0) {
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
      await page.keyboard.down(mod)
      await page.keyboard.press('a')
      await page.keyboard.up(mod)
      await page.keyboard.press('Backspace')
    }
    await page.keyboard.type(text, { delay: RECORD ? 18 : 0 })
    if ((await read()).trim() === text.trim()) break
  }
  await page.keyboard.press('Enter')
}
const busy = () => page.evaluate(() => !!document.querySelector('button[aria-label="停止生成"], button[aria-label="Stop generating"]'))
async function waitIdle(timeout = 30000) {
  const end = Date.now() + timeout
  await sleep(400)
  while (Date.now() < end) {
    if (!(await busy())) { await sleep(500); if (!(await busy())) return true }
    await sleep(200)
  }
  return false
}
/** Live (non-pointer) shells: [kind, state, title]. */
const shells = () => page.$$eval('.diui-shell', s => s.filter(x => x.querySelector('.diui-shell-body')).map(x => [x.dataset.kind, x.dataset.state, x.querySelector('.diui-shell-title')?.textContent ?? '']))
async function frameByTitle(title) {
  const handles = await page.$$(`iframe.diui-frame[title="${title}"]`)
  const h = handles.at(-1)
  return h ? { handle: h, frame: await h.contentFrame() } : undefined
}
async function waitFor(fn, timeout = 15000, every = 150) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v } catch { /* not yet */ }
    await sleep(every)
  }
  return undefined
}
async function shot(name) { await page.screenshot({ path: path.join(shots, name) }) }
/** Capture a clipped screenshot around the latest live `.diui-shell` matching `title`. */
async function shellShot(name, title) {
  const el = await page.evaluateHandle((t) => [...document.querySelectorAll('.diui-tail .diui-shell, .diui-shell')].filter(x => x.querySelector('.diui-shell-body') && x.querySelector('.diui-shell-title')?.textContent === t).at(-1), title)
  const box = el.asElement() && await el.asElement().boundingBox()
  if (box) await page.screenshot({ path: path.join(shots, name), clip: { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 12), width: Math.min(1280, box.width + 24), height: Math.min(1600, box.height + 24) }, captureBeyondViewport: true })
}
async function scrollIntoView(selectorOrHandle) {
  const h = typeof selectorOrHandle === 'string' ? await page.$(selectorOrHandle) : selectorOrHandle
  await h?.evaluate(e => e.scrollIntoView({ block: 'center' }))
  await sleep(300)
}

async function checkDataTools() {
  await caption('13 · Data grid, scatter, heatmap, code diff, map and photos work locally')
  // Photos come from a fake https origin answered here: deterministic and offline.
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGPwzf4HRww4OQCIRhSJR4H4DgAAAABJRU5ErkJggg==', 'base64')
  // 1 s, 32×18 VP8 clip (ffmpeg -f lavfi -i color=c=0x4d6bfe:s=32x18:d=1:r=5 -c:v libvpx).
  const WEBM = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJeEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggJI7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDBXQYxMYXZmNjEuNy4xMDBEiYhAj0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WITa1gqZHt8YmcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgSC6gRKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYxLjcuMTAwc3PWY8CLY8WITa1gqZHt8YlnyKFFo4dFTkNPREVSRIeUTGF2YzYxLjE5LjEwMSBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QJ/ngQCjvoEAAIDQAgCdASogABIAAEcIhYWIhYSIAgICdaoD+AIIIQg9AP7v3l//wsz+Fmfwsz/4WZ/9jN+jN+jN/WUAo5WBAMgAsQEAARAQABgAGFgv9AAIcACjlYEBkACxAQABEBAAGAAYWC/0AAhwAKOVgQJYALEBAAEQEAAYABhYL/QACHAAo5WBAyAAsQEAARAQABgAGFgv9AAIcAAcU7trkbuPs4EAt4r3gQHxggGj8IED', 'base64')
  const mediaRequests = []
  const onMedia = req => {
    if (req.isInterceptResolutionHandled()) return
    const url = new URL(req.url())
    if (url.host !== 'media.e2e.test') return req.continue()
    mediaRequests.push({ path: url.pathname, referer: req.headers().referer ?? '' })
    if (url.pathname === '/clip.webm') return req.respond({ status: 200, contentType: 'video/webm', body: WEBM })
    return url.pathname === '/missing.png' ? req.respond({ status: 404, body: '' }) : req.respond({ status: 200, contentType: 'image/png', body: PNG })
  }
  await page.setRequestInterception(true)
  page.on('request', onMedia)
  await page.evaluate(() => {
    window.__blobs = []
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (b) => { window.__blobs.push(b); return create(b) }
    window.__downloads = []
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__downloads.push(this.download); return } return click.call(this) }
  })
  await send('E2E data tools')
  await waitIdle()
  const ready = await waitFor(() => page.evaluate(() => !!document.querySelector('.diui-tail .diui-datagrid')), 20000)
  const callsBefore = mock().length
  const grid = () => page.evaluateHandle(() => [...document.querySelectorAll('.diui-tail .diui-datagrid')].at(-1))
  const rows = async () => page.evaluate(g => [...g.querySelectorAll('tbody tr')].map(r => r.children[0]?.textContent), await grid())
  const typeInto = async (sel, text) => {
    const el = await (await grid()).$(sel)
    await el.click({ clickCount: 3 })
    await page.keyboard.type(text)
    await sleep(250)
  }
  let filtered = [], ranged = [], dated = []
  if (ready) {
    await scrollIntoView(await grid())
    await typeInto('input[type=search]', 'e')
    filtered = await rows()
    await typeInto('input[type=search]', '')
    await page.keyboard.press('Backspace')
    const filterButton = await page.evaluateHandle(g => [...g.querySelectorAll('.diui-table-tools button')].find(b => /Filter|筛选/.test(b.textContent)), await grid())
    await filterButton.asElement().click()
    await typeInto('.diui-filter-row th:nth-child(3) input:first-child', '100')
    ranged = await rows()
    // A native date input takes its value from the picker, not typed text.
    await (await grid()).$eval('.diui-filter-row th:nth-child(2) input:last-child', el => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '2026-03-31')
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await sleep(250)
    dated = await rows()
  }
  check('13a. data grid searches and combines range/date filters locally', ready && filtered.join() === 'D-4,E-5' && ranged.join() === 'A-1,C-3,F-6' && dated.join() === 'A-1,C-3',
    `search=${filtered.join()} amount>=100=${ranged.join()} +date<=2026-03-31=${dated.join()}`)
  let csv = ''
  if (ready) {
    const exportButton = await page.evaluateHandle(g => [...g.querySelectorAll('button')].find(b => /CSV/.test(b.textContent)), await grid())
    await exportButton.asElement().click()
    await sleep(300)
    csv = await page.evaluate(async () => window.__blobs.length ? (await window.__blobs.at(-1).text()) : '')
  }
  const downloads = await page.evaluate(() => window.__downloads)
  check('13b. CSV export saves the filtered rows', downloads.includes('Orders.csv') && /^\uFEFF?Order,Date,Amount,Note\r\nA-1,2026-03-02,120,ok\r\nC-3,2026-02-20,300,big\r\n$/.test(csv), JSON.stringify({ downloads, csv }))
  // Formula injection: clear filters and export the row whose note starts with "=".
  if (ready) {
    const clear = await page.evaluateHandle(g => [...g.querySelectorAll('button')].find(b => /Clear filters|清除筛选/.test(b.textContent)), await grid())
    await clear.asElement()?.click()
    const exportButton = await page.evaluateHandle(g => [...g.querySelectorAll('button')].find(b => /CSV/.test(b.textContent)), await grid())
    await exportButton.asElement().click()
    await sleep(300)
    csv = await page.evaluate(async () => (await window.__blobs.at(-1).text()))
  }
  check('13c. CSV export neutralises formula injection', /B-2,2026-01-15,-40,'=1\+1/.test(csv), csv.split('\r\n')[2])
  const scatter = await page.$$('.diui-tail svg[aria-label^="Price vs rating"]').then(h => h.at(-1))
  let scatterTip = ''
  if (scatter) {
    await scrollIntoView(scatter)
    const box = await scatter.boundingBox()
    const point = await scatter.evaluate(s => { const c = [...s.querySelectorAll('circle')].at(-1); const b = c.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 } })
    await moveMouse(point.x, point.y, 6)
    await sleep(250)
    scatterTip = await scatter.evaluate(s => s.parentElement.querySelector('.diui-tooltip')?.textContent ?? '')
    await moveMouse(box.x - 20, box.y - 20)
  }
  check('13d. scatter hover shows the nearest point; missing coordinates are reported', /Pro/.test(scatterTip) && /60 USD/.test(scatterTip) && await page.evaluate(() => /1 points? without coordinates|1 个点缺少坐标/.test(document.body.innerText)), scatterTip)
  const heat = await page.$$('.diui-tail svg[aria-label^="Load"]').then(h => h.at(-1))
  let heatTips = []
  if (heat) {
    await scrollIntoView(heat)
    await heat.evaluate(s => s.focus())
    for (const k of ['ArrowRight', 'ArrowRight', 'ArrowRight']) {
      await page.keyboard.press(k)
      heatTips.push(await heat.evaluate(s => s.parentElement.querySelector('.diui-tooltip')?.textContent ?? ''))
    }
  }
  check('13e. heatmap keyboard focus distinguishes 0 from missing data', /0 %/.test(heatTips[1] ?? '') && /No data|无数据/.test(heatTips[2] ?? ''), JSON.stringify(heatTips))
  const diff = await page.$$('.diui-tail .diui-diff').then(h => h.at(-1))
  const diffState = diff ? await diff.evaluate(d => ({ added: d.querySelectorAll('.diui-diff-line[data-op="+"]').length, removed: d.querySelectorAll('.diui-diff-line[data-op="-"]').length, img: !!d.querySelector('img'), text: d.textContent.includes('onerror'), xss: !!window.__xss })) : null
  check('13f. CodeDiff renders the change as text (no HTML execution)', diffState && diffState.added === 1 && diffState.removed === 1 && !diffState.img && diffState.text && !diffState.xss, JSON.stringify(diffState))
  const map = await page.$$('.diui-tail .diui-map').then(h => h.at(-1))
  let mapState = null
  if (map) {
    await scrollIntoView(map)
    const before = await map.evaluate(m => ({ basemap: m.querySelector('.diui-map-stage')?.dataset.basemap, land: (m.querySelector('.diui-map-land')?.getAttribute('d') ?? '').length, markers: m.querySelectorAll('.diui-map-marker').length, scale: m.querySelector('.diui-map-scale')?.textContent }))
    await (await map.$('.diui-map-item')).click()
    await (await map.$('.diui-map-controls button')).click()
    await sleep(200)
    mapState = { ...before, ...await map.evaluate(m => {
      const stage = m.querySelector('.diui-map-stage').getBoundingClientRect()
      const dot = m.querySelector('[data-marker="inari"] circle')?.getBoundingClientRect()
      return { detail: m.querySelector('.diui-map-detail')?.textContent ?? '', zoomedScale: m.querySelector('.diui-map-scale')?.textContent, imgs: m.querySelectorAll('img').length,
        centred: !!dot && Math.abs(dot.x + dot.width / 2 - (stage.x + stage.width / 2)) < 3 && Math.abs(dot.y + dot.height / 2 - (stage.y + stage.height / 2)) < 3 }
    }) }
  }
  check('13h. map draws the offline outline, centres a selected place and zooms on it locally', mapState && mapState.centred && mapState.basemap === 'outline' && mapState.land > 1000 && mapState.markers === 3 && mapState.imgs === 0
    && /Fushimi Inari/.test(mapState.detail) && /34\.9671°N/.test(mapState.detail) && mapState.zoomedScale !== mapState.scale, JSON.stringify(mapState))
  const gallery = await page.$$('.diui-tail .diui-gallery').then(h => h.at(-1))
  let photoState = null
  if (gallery) {
    await scrollIntoView(gallery)
    await waitFor(() => gallery.evaluate(g => g.querySelectorAll('img[data-status="ready"]').length === 2 && !!g.querySelector('.diui-photo-fallback')), 8000)
    const grid = await gallery.evaluate(g => ({ ready: g.querySelectorAll('img[data-status="ready"]').length, fallback: g.querySelector('.diui-photo-fallback')?.textContent ?? '', noReferrer: [...g.querySelectorAll('img')].every(i => i.referrerPolicy === 'no-referrer') }))
    await (await gallery.$('.diui-photo-open')).click()
    await sleep(200)
    const viewer = await page.evaluate(() => { const d = document.querySelector('.diui-tail dialog.diui-lightbox'); return d && { modal: d.matches(':modal'), alt: d.querySelector('img')?.alt, count: d.querySelector('.diui-lightbox-count')?.textContent, focus: document.activeElement?.className } })
    await page.keyboard.press('ArrowRight')
    await sleep(150)
    const next = await page.evaluate(() => document.querySelector('.diui-tail dialog.diui-lightbox img')?.alt)
    await page.keyboard.press('Escape')
    await sleep(150)
    photoState = { ...grid, viewer, next, closed: await page.evaluate(() => !document.querySelector('.diui-tail dialog')), requests: mediaRequests }
  }
  const clip = await page.$$('.diui-tail .diui-video video').then(h => h.at(-1))
  let videoState = null
  if (clip) {
    await scrollIntoView(clip)
    const played = await clip.evaluate(async v => {
      v.muted = true
      try { await v.play() } catch (e) { return { error: String(e) } }
      await new Promise(r => setTimeout(r, 600))
      return { width: v.videoWidth, time: v.currentTime, autoplay: v.autoplay, preload: v.preload, controls: v.controls }
    })
    const talk = await page.$$('.diui-tail .diui-video').then(h => h.at(-1))
    const before = await talk.evaluate(f => ({ frames: f.querySelectorAll('iframe').length, link: f.querySelector('.diui-video-open')?.href }))
    await (await talk.$('.diui-video-facade')).click()
    await sleep(200)
    const after = await talk.evaluate(f => {
      const i = f.querySelector('iframe')
      if (!i) return null
      const info = { src: i.getAttribute('src'), sandbox: i.getAttribute('sandbox') }
      // Unmount the cross-origin autoplay iframe after inspecting its contract so it
      // cannot finish loading mid-typing and steal focus from later composer inputs.
      i.setAttribute('src', 'about:blank')
      i.remove()
      return info
    })
    videoState = { played, before, after }
  }
  check('13j. video plays a direct file natively and loads a platform player only after play', videoState && videoState.played.width === 32 && videoState.played.time > 0 && !videoState.played.autoplay && videoState.played.preload === 'metadata'
    && videoState.before.frames === 0 && videoState.before.link === 'https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=10s'
    && videoState.after?.src === 'https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ?rel=0&playsinline=1&start=10&autoplay=1' && !/allow-top-navigation/.test(videoState.after.sandbox), JSON.stringify(videoState))
  page.off('request', onMedia)
  await page.setRequestInterception(false)
  check('13i. gallery loads photos without a Referer, explains a broken one and steps through a modal viewer', photoState && photoState.ready === 2 && /Missing photo/.test(photoState.fallback) && photoState.noReferrer
    && photoState.requests.filter(r => r.path.endsWith('.png')).every(r => r.referer === '') && photoState.viewer?.modal && photoState.viewer.alt === 'Blue square' && photoState.viewer.count === '1 / 3'
    && /diui-lightbox-close/.test(photoState.viewer.focus ?? '') && photoState.next === 'Green square' && photoState.closed, JSON.stringify(photoState))
  check('13g. data-tool interactions made no model calls', mock().length === callsBefore, `calls ${callsBefore} → ${mock().length}`)
  if (ready) await shellShot('16-data-tools.png', 'Data tools')
}

async function checkCompose() {
  await caption('14 · Prose and UI interleaved in one composed answer')
  const callsBefore = mock().length
  await send('E2E compose answer')
  await waitIdle()
  const compose = await waitFor(() => page.evaluate(() => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell')].find(s => s.querySelector('.diui-compose'))
    if (!shell) return undefined
    const parts = [...shell.querySelector('.diui-compose').children]
    return {
      title: shell.querySelector('.diui-shell-title')?.textContent,
      state: shell.dataset.state,
      order: parts.map(p => p.className),
      prose: parts.filter(p => p.className === 'diui-md').map(p => p.textContent),
      headings: [...shell.querySelectorAll('.diui-md h2, .diui-md h3')].map(h => h.textContent),
      table: !!shell.querySelector('.diui-md table'),
      chart: !!shell.querySelector('.diui-chart-svg'),
      choice: shell.querySelectorAll('.diui-choice-option').length,
      live: [...document.querySelectorAll('.diui-shell')].filter(s => s.querySelector('.diui-shell-body') && s.querySelector('.diui-shell-title')?.textContent === 'Route decision').length,
    }
  }), 20000)
  check('14a. one composed answer shows prose → UI → prose → decision → prose in order',
    compose && compose.state === 'ready' && compose.order.join() === 'diui-md,diui-render,diui-md,diui-render,diui-md'
      && compose.headings.join() === '推荐结论,为什么先本地' && compose.table && compose.chart && compose.choice === 2 && compose.live === 1,
    JSON.stringify(compose))
  // The host resumes the model after the tool result, even when the composition
  // contains the whole answer. Count the tool round-trip, not just tool calls.
  const composeCalls = mock().slice(callsBefore)
  check('14b. composing completes one tool round-trip',
    composeCalls.length === 2 && composeCalls[0].decision === 'compose' && composeCalls[1].decision === 'after-tool',
    composeCalls.map(call => call.decision).join(' → '))

  // The prose continues after the UI; selecting a Choice in a catalog block stays local until confirmation.
  const callsBeforeSelection = mock().length
  const firstOption = await page.evaluateHandle(() => [...document.querySelectorAll('.diui-compose input[type=radio]')][1])
  await firstOption.asElement().click()
  await sleep(200)
  check('14c. a Choice inside a composition selects locally without sending', mock().length === callsBeforeSelection,
    `calls ${callsBeforeSelection} → ${mock().length}`)
  const submit = await page.evaluateHandle(() => [...document.querySelectorAll('.diui-compose .diui-choice-submit')][0])
  const callsBeforeConfirm = mock().length
  await submit.asElement().click()
  await waitIdle()
  const confirmCalls = mock().slice(callsBeforeConfirm)
  const followed = confirmCalls[0]
  check('14d. confirming the Choice sends its prompt once, in this session',
    confirmCalls.length === 1 && /继续讨论 Supabase 方案/.test(followed?.lastText ?? ''),
    `calls ${callsBeforeConfirm} → ${mock().length}; ${followed?.lastText?.slice(0, 120) ?? ''}`)

  // A later ui_patch addresses the block's derived uiId and replaces only that block.
  await send('Switch the compose line chart to a line chart')
  await waitIdle()
  const patched = await waitFor(() => page.evaluate(() => {
    const compositions = [...document.querySelectorAll('.diui-shell[data-state=ready]')].filter(s => s.querySelector('.diui-shell-body') && s.querySelector('.diui-shell-title')?.textContent === 'Route decision')
    const composition = compositions.at(-1)
    const block = [...document.querySelectorAll('.diui-shell[data-state=ready]')].find(s => s.querySelector('.diui-shell-body') && s.querySelector('.diui-shell-title')?.textContent === '成本与运维对比')
    const svg = block?.querySelector('.diui-chart-svg')
    return composition && {
      live: compositions.length,
      prose: composition.querySelectorAll('.diui-md').length,
      choice: composition.querySelectorAll('.diui-choice-option').length,
      pointer: composition.querySelectorAll('.diui-compose-pointer').length,
      bars: svg?.querySelectorAll('rect[rx="2"]').length ?? -1,
      lines: svg?.querySelectorAll('path[fill=none]').length ?? -1,
    }
  }), 20000)
  check('14e. ui_patch updates one block of the composition in place and keeps the prose', patched && patched.live === 1 && patched.prose === 3 && patched.choice === 2 && patched.pointer === 1 && patched.bars === 0 && patched.lines >= 1, JSON.stringify(patched))
  await shellShot('17-compose.png', 'Route decision')
}

/** Issue #109: multiple Choice cards allow answering in any order and send all answers together. */
async function checkMultiChoice() {
  await caption('14f · Multi-Choice: answer in any order, submit all answers together')
  await send('E2E multi choice')
  await waitIdle()
  const initial = await waitFor(() => page.evaluate(() => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(
      s => s.querySelector('.diui-shell-title')?.textContent === 'Multi-choice setup',
    )
    if (!shell) return undefined
    const submits = [...shell.querySelectorAll('.diui-choice-submit')]
    return {
      choices: shell.querySelectorAll('.diui-choice').length,
      submits: submits.length,
      disabled: submits[0]?.disabled ?? null,
      progress: shell.querySelector('.diui-choice-group-progress')?.textContent?.trim() ?? '',
    }
  }), 20000)
  check('14f. multi-Choice renders one shared submit footer and waits until all choices are answered',
    initial && initial.choices === 2 && initial.submits === 1 && initial.disabled === true && /0\s*\/\s*2/.test(initial.progress),
    JSON.stringify(initial))

  // Answer choice2 BEFORE choice1: stays local and keeps submit disabled at 1 / 2.
  const callsBeforePick = mock().length
  await page.evaluate(() => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(
      s => s.querySelector('.diui-shell-title')?.textContent === 'Multi-choice setup',
    )
    shell?.querySelector('input[value="pg"]')?.click()
  })
  await sleep(200)
  const afterFirst = await page.evaluate(() => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(
      s => s.querySelector('.diui-shell-title')?.textContent === 'Multi-choice setup',
    )
    return {
      disabled: shell?.querySelector('.diui-choice-submit')?.disabled ?? null,
      progress: shell?.querySelector('.diui-choice-group-progress')?.textContent?.trim() ?? '',
    }
  })
  check('14g. answering choice2 first stays local and keeps submit disabled at 1 / 2',
    mock().length === callsBeforePick && afterFirst.disabled === true && /1\s*\/\s*2/.test(afterFirst.progress),
    `calls=${callsBeforePick}→${mock().length} ${JSON.stringify(afterFirst)}`)

  // Answer choice1 second: enables submit at 2 / 2, still without sending.
  await page.evaluate(() => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(
      s => s.querySelector('.diui-shell-title')?.textContent === 'Multi-choice setup',
    )
    shell?.querySelector('input[value="vue"]')?.click()
  })
  await sleep(200)
  await shellShot('18-multi-choice.png', 'Multi-choice setup')
  const afterSecond = await page.evaluate(() => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(
      s => s.querySelector('.diui-shell-title')?.textContent === 'Multi-choice setup',
    )
    return {
      disabled: shell?.querySelector('.diui-choice-submit')?.disabled ?? null,
      progress: shell?.querySelector('.diui-choice-group-progress')?.textContent?.trim() ?? '',
    }
  })
  check('14h. answering choice1 enables submit at 2 / 2 without auto-sending',
    mock().length === callsBeforePick && afterSecond.disabled === false && /2\s*\/\s*2/.test(afterSecond.progress),
    `calls=${callsBeforePick}→${mock().length} ${JSON.stringify(afterSecond)}`)

  // Confirm once: both answers are sent together in one message and both Choices lock.
  const callsBeforeSubmit = mock().length
  const userBubblesBefore = await page.evaluate(() =>
    document.querySelectorAll('[class*="userRow"] [class*="bubble"], [data-role="user"]').length,
  )
  await page.evaluate(() => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(
      s => s.querySelector('.diui-shell-title')?.textContent === 'Multi-choice setup',
    )
    shell?.querySelector('.diui-choice-submit')?.click()
  })
  await waitIdle()
  const sent = mock().slice(callsBeforeSubmit)
  const text = sent[0]?.lastText ?? ''
  const locked = await page.evaluate((beforeCount) => {
    const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(
      s => s.querySelector('.diui-shell-title')?.textContent === 'Multi-choice setup',
    )
    const fieldsets = [...(shell?.querySelectorAll('.diui-choice fieldset') ?? [])]
    const bubbles = [...document.querySelectorAll('[class*="userRow"] [class*="bubble"], [data-role="user"]')]
    const addedTexts = bubbles.slice(beforeCount).map(el => (el.textContent || '').trim())
    const bothInSameUserMessage = addedTexts.some(msg =>
      msg.includes('Use Vue 3 with TypeScript.') && msg.includes('Use PostgreSQL.') && !msg.startsWith('Received:'),
    )
    return {
      submitDisabled: shell?.querySelector('.diui-choice-submit')?.disabled ?? false,
      allFieldsetsDisabled: fieldsets.length === 2 && fieldsets.every(fs => fs.disabled),
      newUserBubbles: addedTexts.length,
      bothInSameUserMessage,
    }
  }, userBubblesBefore)
  check('14i. confirming multi-Choice sends BOTH answers together and locks both Choice cards',
    sent.length === 1 && /Use Vue 3 with TypeScript\./.test(text) && /Use PostgreSQL\./.test(text)
      && locked.submitDisabled && locked.allFieldsetsDisabled && locked.bothInSameUserMessage,
    `calls=${callsBeforeSubmit}→${mock().length} text=${JSON.stringify(text.slice(0, 180))} locked=${JSON.stringify(locked)}`)
}

/** Verify declarative `computed` formulas, live form-to-component linkage, and `/ui` slash command rendering. */
async function checkComputedAndSlash() {
  await caption('15 · Declarative computed engine & live cross-component linkage (zero model calls)')
  await send('E2E computed planner')
  await waitIdle()
  const plannerReady = await waitFor(() => page.evaluate(() =>
    [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].some(s =>
      s.querySelector('.diui-shell-title')?.textContent === 'Cloud capacity planner')), 20000)
  const callsBeforeEdit = mock().length
  const readPlanner = () => page.evaluate(() => {
    const s = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(x =>
      x.querySelector('.diui-shell-title')?.textContent === 'Cloud capacity planner')
    if (!s) return null
    const stats = [...s.querySelectorAll('.diui-stat-value')].map(el => el.textContent?.trim())
    const progress = s.querySelector('.diui-progress')?.textContent ?? ''
    const rows = [...s.querySelectorAll('.diui-datagrid tbody tr')].map(r => r.children[0]?.textContent?.trim())
    return { stats, progress, rows }
  })
  const beforeEdit = plannerReady ? await readPlanner() : null
  if (plannerReady) {
    const numInput = await page.evaluateHandle(() => {
      const s = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(x =>
        x.querySelector('.diui-shell-title')?.textContent === 'Cloud capacity planner')
      return s?.querySelector('input[type=number]')
    })
    if (numInput.asElement()) {
      await scrollIntoView(numInput.asElement())
      await numInput.asElement().click({ clickCount: 3 })
      await page.evaluate(el => el.select(), numInput)
      await page.keyboard.press('Backspace')
      await page.keyboard.type('10')
      await sleep(350)
    }
  }
  const afterEdit = plannerReady ? await readPlanner() : null
  check('15a. computed formulas format initial KPIs, progress and table filter',
    !!beforeEdit && beforeEdit.stats[0] === '$480' && beforeEdit.stats[1] === '$5,760'
      && /40%/.test(beforeEdit.progress) && beforeEdit.rows.join() === 'Growth,Enterprise',
    JSON.stringify(beforeEdit))
  check('15b. editing a bound Form input recomputes KPIs, Progress, Chart and Table filter live with zero model calls',
    !!afterEdit && afterEdit.stats[0] === '$1,200' && afterEdit.stats[1] === '$14,400'
      && /100%/.test(afterEdit.progress) && afterEdit.rows.join() === 'Enterprise' && mock().length === callsBeforeEdit,
    JSON.stringify({ afterEdit, modelCallsDelta: mock().length - callsBeforeEdit }))
  if (plannerReady) await shellShot('18-computed-linkage.png', 'Cloud capacity planner')

  await caption('16 · /ui slash command & developer inspection components (FileTree, JsonView)')
  await send('/ui E2E slash command inspect')
  await waitIdle()
  const inspector = await waitFor(() => page.evaluate(() => {
    const s = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(x =>
      x.querySelector('.diui-shell-title')?.textContent === 'Runtime inspector')
    if (!s) return null
    return {
      badges: [...s.querySelectorAll('.diui-badge')].map(b => b.textContent?.trim()),
      treeRows: s.querySelectorAll('.diui-tree-row, [role=tree] *').length,
      hasJson: s.textContent.includes('0.2.2-rc.1') && s.textContent.includes('4.1.0'),
    }
  }), 20000)
  check('16. /ui command dispatches follow-up prompt and renders FileTree, JsonView and Badges',
    !!inspector && inspector.badges.length >= 3 && inspector.badges.includes('cordis 4.1.0') && inspector.treeRows > 0 && inspector.hasJson,
    JSON.stringify(inspector))
  if (inspector) {
    await page.evaluate(() => {
      const s = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(x =>
        x.querySelector('.diui-shell-title')?.textContent === 'Runtime inspector')
      s?.scrollIntoView({ block: 'center' })
    })
    await sleep(300)
    await shellShot('19-slash-ui-command.png', 'Runtime inspector')
  }
}

async function checkNewSession() {
  await send('E2E show session launcher')
  await waitIdle()
  const launcher = await waitFor(async () => (await page.evaluateHandle(() =>
    [...document.querySelectorAll('.diui-tail .diui-button')].find(button =>
      button.textContent === 'Start independent Agent' && !button.disabled))).asElement(), 15000)
  if (launcher) {
    await launcher.evaluate(button => { button.click(); button.click() })
    const navigated = await waitFor(() => page.evaluate(() =>
      document.body.innerText.includes('Independent Agent started automatically.') &&
      !document.body.innerText.includes('Start independent Agent')), 20000)
    const tasks = mock().filter(e => e.sessionTask)
    check('12. native Button starts one independent Agent and navigates without copied history',
      navigated && tasks.length === 1 && tasks[0].userMessageCount === 1, JSON.stringify(tasks))
  } else {
    check('12. native Button starts one independent Agent and navigates without copied history', false, 'launcher unavailable')
  }
  await shot('15-new-session.png')
}

/** Verify DSH 0.2.2+ PTC (`run_code` -> `tool/ptc-dispatch`) rendering, patching, and Plugin Manager listing. */
async function checkPtcAndPluginManager() {
  // DSH 0.2.2+ features: PTC agent preset (`run_code` -> `tool/ptc-dispatch`) and Plugin Manager panel.
  // Click "New conversation" / "新对话" in the sidebar to return to the Hero screen where the preset chip lives.
  const newChatClicked = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button, a')].find(el =>
      /^(New chat|New conversation|New Session|新对话|新建对话|开启新对话|新会话|新建会话)$/i.test((el.textContent || '').trim())
      || /New chat|New conversation|New Session|新对话|新会话|新建会话/i.test(el.getAttribute('aria-label') || el.getAttribute('title') || ''))
    if (!btn) return false
    btn.click()
    return true
  })
  if (newChatClicked) await sleep(800)

  // Open the Agent Preset menu on the Hero screen if present (DSH 0.2.1+/0.2.2+/0.4.1+).
  const presetChip = await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button[aria-haspopup="menu"]')].find(b =>
      /Standard|标准|Legacy|传统|PTC|Agent Mode|智能体模式|Session mode|会话模式|Preset|预设/i.test(
        (b.textContent || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.getAttribute('aria-label') || ''),
      ))
    if (!btn) return false
    btn.click()
    return true
  })
  if (presetChip) {
    await sleep(400)
    const ptcPicked = await page.evaluate(() => {
      const re = /\bPTC\b|程序化工具调用|Programmatic|Agent Mode|智能体模式/i
      const item = [...document.querySelectorAll('[role="menu"] [role="menuitem"], [role="listbox"] [role="option"], [role="menuitem"], [role="option"]')].find(el => re.test(el.textContent || ''))
        || [...document.querySelectorAll('[role="menu"] button, [role="menu"] li, [role="listbox"] button, [role="listbox"] li')].find(el => re.test(el.textContent || ''))
        || [...document.querySelectorAll('button:not([aria-haspopup="menu"]), li')].find(el => re.test(el.textContent || ''))
      if (!item) return false
      item.click()
      return true
    })
    if (ptcPicked) {
      await caption('17 · DSH 0.2.2 PTC mode: run_code → tool/ptc-dispatch ui_render & ui_patch')
      await sleep(500)
      await send('E2E ptc render')
      await waitIdle()
      const ptcRendered = await waitFor(() => page.evaluate(() => {
        const s = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(x =>
          x.querySelector('.diui-shell-title')?.textContent === 'PTC pipeline monitor')
        return s && {
          stats: [...s.querySelectorAll('.diui-stat-value')].map(el => el.textContent?.trim()),
          bars: s.querySelectorAll('.diui-chart-svg rect[rx="2"]').length,
        }
      }), 25000)
      check('17a. PTC mode (run_code → tool/ptc-dispatch) renders UI in TurnTail',
        !!ptcRendered && ptcRendered.stats.includes('tool/ptc-dispatch') && ptcRendered.bars >= 3,
        JSON.stringify(ptcRendered))

      // `sessionProjections` (required for `ui_patch` across PTC sub-calls) was added in DSH 0.2.2+.
      const dshVersion = (process.env.E2E_DSH_VERSION || '').trim()
      const supportsSessionProjection = !dshVersion || !semver.valid(dshVersion) || semver.gte(dshVersion, '0.2.2-0', { includePrerelease: true })
      if (supportsSessionProjection) {
        await send('E2E ptc patch')
        await waitIdle()
        const ptcPatched = await waitFor(() => page.evaluate(() => {
          const live = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].filter(x =>
            x.querySelector('.diui-shell-body') && x.querySelector('.diui-shell-title')?.textContent === 'PTC pipeline monitor')
          const s = live.at(-1)
          return s && {
            live: live.length,
            status: s.querySelector('.diui-shell-status')?.textContent ?? '',
            lines: s.querySelectorAll('.diui-chart-svg path[fill=none]').length,
            bars: s.querySelectorAll('.diui-chart-svg rect[rx="2"]').length,
          }
        }), 25000)
        check('17b. PTC mode ui_patch updates the PTC-created UI in place via SessionProjection',
          !!ptcPatched && ptcPatched.live === 1 && /Version 2|第 2 版/.test(ptcPatched.status) && ptcPatched.lines >= 1 && ptcPatched.bars === 0,
          JSON.stringify(ptcPatched))
        if (ptcPatched) await shellShot('20-ptc-mode.png', 'PTC pipeline monitor')
      } else {
        console.log(`SKIP  17b · SessionProjection requires DSH >= 0.2.2 (got ${dshVersion})`)
        if (ptcRendered) await shellShot('20-ptc-mode.png', 'PTC pipeline monitor')
      }
    } else {
      console.log('SKIP  17 · PTC menu item not found (pre-0.2.2 DSH)')
    }
  } else {
    console.log('SKIP  17 · PTC preset chip not found (pre-0.2.2 DSH)')
  }

  // Open the Plugin Manager (preferred on DSH 0.2.2+) or Settings view if present.
  const openedPlugins = await page.evaluate(() => {
    const candidates = [...document.querySelectorAll('button, [role="tab"], a, [role="menuitem"]')]
    const matches = (el, exactRe, attrRe) => {
      const txt = (el.textContent || '').trim()
      const aria = (el.getAttribute('aria-label') || '').trim()
      const title = (el.getAttribute('title') || '').trim()
      return exactRe.test(txt) || exactRe.test(aria) || exactRe.test(title) || attrRe.test(aria) || attrRe.test(title)
    }
    const btn = candidates.find(el => matches(el, /^(Plugins|插件)$/i, /\bPlugins\b|插件/i))
      || candidates.find(el => matches(el, /^(Settings|设置)$/i, /\bSettings\b|设置/i))
    if (!btn) return false
    btn.click()
    return true
  })
  if (openedPlugins) {
    await sleep(600)
    await page.evaluate(() => {
      // Only click an inner Plugins tab (e.g. inside Settings); never re-click
      // the sidebar Plugins panel button, which would toggle the panel closed.
      if (document.querySelector('[data-plugin-bar], [data-plugin-package]')) return
      const tab = [...document.querySelectorAll('[role="tab"]')].find(el =>
        /^(插件|Plugins|已安装|Installed)$/i.test((el.textContent || '').trim()))
      tab?.click()
    })
    await caption('18 · DSH Plugin / Settings UI showing deepseek-harness-intelligent-ui active')
    // DSH 0.2.2+/0.3.0+ Plugin Manager mounts `[data-plugin-panel]` and loads bundle metadata
    // asynchronously (`aria-busy="true"`), which can take >10 s on Windows. Poll dynamically:
    // keep the 10 s cap when no dedicated panel ever appears (pre-0.2.2 skips), extend to 25 s
    // once `[data-plugin-panel]` / `[data-plugin-bar]` is detected, wait for `aria-busy` to
    // settle before accepting an inactive state, and fail (rather than skip) if the dedicated
    // panel never lists our plugin.
    const started = Date.now()
    let hasDedicatedPanel = false
    let pluginState = null
    let lastInactive = null
    while (true) {
      const snap = await page.evaluate(() => {
        const panel = document.querySelector('[data-plugin-panel]')
        const hasPanel = !!(panel || document.querySelector('[data-plugin-bar], [data-plugin-package]'))
        const busy = panel?.getAttribute('aria-busy') === 'true'
        const pkgCard = document.querySelector('[data-plugin-package="deepseek-harness-intelligent-ui"]')
        if (pkgCard) {
          const status = pkgCard.getAttribute('data-plugin-status') || ''
          const text = (pkgCard.textContent || '').replace(/\s+/g, ' ').trim()
          const active = status
            ? /^(running|active|enabled)$/i.test(status)
            : !/已禁用|未运行|异常|Disabled|Not running|Problem/i.test(text)
          return { hasPanel, busy, entry: { ok: active, detail: `${status ? `[${status}] ` : ''}${text}`.slice(0, 160) } }
        }
        const entry = [...document.querySelectorAll('h2, h3, button, div, span, section, li')].find(el =>
          /deepseek-harness-intelligent-ui|智能界面 Intelligent UI|DeepSeek Harness 智能 UI|DeepSeek Harness Intelligent UI/i.test((el.textContent || '').trim())
          && (el.textContent || '').length < 240)
        if (!entry) return { hasPanel, busy, entry: null }
        const card = entry.closest('li, article, section, div') || entry
        const text = (card.textContent || '').replace(/\s+/g, ' ').trim()
        const active = !/已禁用|未运行|异常|Disabled|Not running|Problem/i.test(text)
        return { hasPanel, busy, entry: { ok: active, detail: text.slice(0, 160) } }
      }).catch(() => ({ hasPanel: false, busy: false, entry: null }))
      if (snap.hasPanel) hasDedicatedPanel = true
      if (snap.entry) {
        if (snap.entry.ok || !snap.busy) { pluginState = snap.entry; break }
        lastInactive = snap.entry
      }
      const limit = hasDedicatedPanel ? 25000 : 10000
      if (Date.now() - started >= limit) {
        if (!pluginState && lastInactive) pluginState = lastInactive
        break
      }
      await sleep(150)
    }
    if (pluginState) {
      await page.evaluate(() => {
        const target = document.querySelector('[data-plugin-package="deepseek-harness-intelligent-ui"]')
          || [...document.querySelectorAll('h2, h3, button, div, span, section')].find(el =>
            /deepseek-harness-intelligent-ui|智能界面 Intelligent UI|DeepSeek Harness 智能 UI|DeepSeek Harness Intelligent UI|已安装插件|Installed plugins/i.test((el.textContent || '').trim())
            && (el.textContent || '').length < 120)
        target?.scrollIntoView({ block: 'center' })
      })
      check('18. DSH Settings / Plugin UI lists deepseek-harness-intelligent-ui as installed and active',
        pluginState.ok, pluginState.detail)
      await sleep(500)
      await shot('21-plugin-manager.png')
    } else if (hasDedicatedPanel) {
      check('18. DSH Settings / Plugin UI lists deepseek-harness-intelligent-ui as installed and active',
        false, 'Plugin Manager panel loaded without listing deepseek-harness-intelligent-ui')
      await shot('21-plugin-manager.png')
    } else {
      console.log('SKIP  18 · Plugin inventory entry not present in this DSH build')
    }
  } else {
    console.log('SKIP  18 · Plugin / Settings button not present in this DSH version')
  }
}

// ================================================================================
try {
await gotoWithRetry(page, url, { waitUntil: 'networkidle2' })
await sleep(2000)
// First-run notice (DSH 0.1.x enables its Continue button only after a delay): wait for it to be clickable.
for (let i = 0; i < 40; i++) {
  const state = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(x => /^(继续|Continue)$/.test(x.textContent.trim()))
    if (!b) return 'none'
    if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'disabled'
    b.click()
    return 'clicked'
  })
  if (state === 'none' && i > 0) break
  await sleep(state === 'clicked' ? 600 : 500)
}
if (RECORD) await startRecording()
await shot('0-home.png')

if (!SESSION_ONLY && !DATA_ONLY && !COMPOSE_ONLY) {
// 1) Plain question → plain text, no UI.
await caption('1 · A plain question gets a plain answer — no UI')
const before = (await shells()).length
await send('What is the capital of France?')
// waitIdle() can return before a slow runner (macOS, DSH alpha) has even
// started the turn: wait for the answer itself, then for the turn to settle.
const paris = await waitFor(() => page.evaluate(() => document.body.innerText.includes('Paris')), 20000, 150)
await waitIdle()
check('1. plain Q&A answers in text without UI', paris && (await shells()).length === before, `answered=${!!paris} shells before=${before} after=${(await shells()).length}`)
await sleep(600)

// 2) Dashboard, streamed progressively.
await caption('2 · "Show me a sales dashboard" → a native dashboard streams in')
await page.evaluate(() => {
  const state = { parts: 0 }
  const observer = new MutationObserver(() => {
    for (const shell of document.querySelectorAll('.diui-shell[data-state=generating]')) {
      const parts = shell.querySelectorAll('.diui-stat').length
      if (parts > 0 && parts < 4) state.parts = parts
    }
  })
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-state'] })
  window.__e2eDashboardStream = { state, stop: () => observer.disconnect() }
})
await send('Show me a sales dashboard for this year')
const streamedParts = await waitFor(() => page.evaluate(() => window.__e2eDashboardStream.state.parts), 20000, 60)
if (streamedParts) writeFileSync(`${mockLog}.dashboard-preview`, 'observed')
if (streamedParts) await shot('1-render-streaming.png')
await page.evaluate(() => { window.__e2eDashboardStream.stop(); delete window.__e2eDashboardStream })
await waitIdle()
await sleep(400)
const dash = await page.evaluate(() => {
  const tail = [...document.querySelectorAll('.diui-tail .diui-shell')].at(-1)
  return tail && { stats: tail.querySelectorAll('.diui-stat').length, tabs: [...tail.querySelectorAll('[role=tab]')].map(t => t.textContent), bars: tail.querySelectorAll('.diui-chart-svg rect').length }
})
check('2a. dashboard streams progressively (partial components visible mid-stream)', streamedParts > 0, `stats visible mid-stream: ${streamedParts ?? 0}`)
check('2b. dashboard settles beneath the reply with KPIs, tabs and chart', dash && dash.stats === 4 && dash.tabs.length === 4 && dash.bars >= 8, JSON.stringify(dash))
await scrollIntoView('.diui-tail .diui-chart-svg')
const bar = await page.$('.diui-tail .diui-chart-svg rect:not(.diui-hover-band)')
const bb = await bar.boundingBox()
await moveMouse(bb.x + bb.width / 2, bb.y + bb.height / 2, 8)
await sleep(400)
const tip = await page.$eval('.diui-tail .diui-tooltip', e => e.textContent).catch(() => '')
check('2c. chart hover shows a tooltip (local, no model call)', /Online/.test(tip), tip)
await shot('2-render-ready.png')
await shellShot('3-dashboard.png', 'Quarterly sales (sample data)')
const tabClick = async (label) => {
  const h = await page.evaluateHandle(l => [...document.querySelectorAll('.diui-tail [role=tab]')].find(b => b.textContent === l), label)
  const b = await h.asElement().boundingBox()
  await moveMouse(b.x + b.width / 2, b.y + b.height / 2, 6)
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
  await sleep(500)
}
await tabClick('Regions')
const growth = await page.evaluateHandle(() => [...document.querySelectorAll('.diui-tail th button')].find(b => b.textContent.startsWith('Growth')))
const gb = await growth.asElement().boundingBox()
await moveMouse(gb.x + gb.width / 2, gb.y + gb.height / 2, 6)
await page.mouse.click(gb.x + gb.width / 2, gb.y + gb.height / 2)
await sleep(250)
await page.mouse.click(gb.x + gb.width / 2, gb.y + gb.height / 2)
await sleep(500)
const firstRegion = await page.$eval('.diui-tail tbody tr td', td => td.textContent)
check('2d. table sorts locally (descending growth → APAC first)', firstRegion === 'APAC', firstRegion)
await tabClick('Milestones')
check('2e. timeline renders', (await page.$$('.diui-tail .diui-timeline-item')).length === 4)
const callsBeforeLocal = mock().length

// 5) Form → agent → new UI.
await caption('3 · Form submit → the agent answers with a new UI')
await tabClick('Forecast')
await page.evaluate(() => {
  const form = [...document.querySelectorAll('.diui-tail form')].at(-1)
  const range = form.querySelector('input[type=range]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(range, '6')
  range.dispatchEvent(new Event('input', { bubbles: true }))
  const scenario = form.querySelectorAll('select')[1]
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(scenario, 'Optimistic')
  scenario.dispatchEvent(new Event('change', { bubbles: true }))
})
await sleep(500)
check('5a. local tab/sort/hover interactions made no model calls', mock().length === callsBeforeLocal, `calls ${callsBeforeLocal} → ${mock().length}`)
const submit = await page.$('.diui-tail form button[type=submit]')
const sb = await submit.boundingBox()
await moveMouse(sb.x + sb.width / 2, sb.y + sb.height / 2, 8)
await page.mouse.click(sb.x + sb.width / 2, sb.y + sb.height / 2)
await sleep(300)
const lockedNow = await page.$eval('.diui-tail form button[type=submit]', b => b.disabled).catch(() => true)
await waitIdle()
const fc = mock().filter(e => e.decision === 'forecast').at(-1)
const forecastShell = (await shells()).find(s => s[2].startsWith('Forecast'))
check('5b. form submission reaches the agent with the values', fc && /"quarters": 6/.test(fc.lastText) && /"scenario": "Optimistic"/.test(fc.lastText), fc?.lastText.slice(0, 120))
check('5c. agent answers with a new UI; submit is locked against resubmission', forecastShell?.[1] === 'ready' && lockedNow, JSON.stringify(forecastShell))
await sleep(400)
await shot('4-form-sent.png')

// 11) Cross-turn in-place patch of the dashboard.
await caption('3b · "Switch the revenue chart to a line chart" → patched in place, state kept')
const DASH_TITLE = 'Quarterly sales (sample data)'
/** Live (bodied) copies of the dashboard and what the newest one shows. */
const dashboards = () => page.evaluate((title) => {
  // Ready copies only: the refused first attempt is an error card with the same title.
  const live = [...document.querySelectorAll('.diui-shell[data-state=ready]')].filter(s => s.querySelector('.diui-shell-body') && s.querySelector('.diui-shell-title')?.textContent === title)
  const s = live.at(-1)
  return {
    live: live.length,
    pointers: [...document.querySelectorAll('.diui-tail .diui-shell')].filter(x => !x.querySelector('.diui-shell-body') && x.querySelector('.diui-shell-title')?.textContent === title).length,
    status: s?.querySelector('.diui-shell-status')?.textContent ?? '',
    tab: s?.querySelector('[role=tab][aria-selected=true]')?.textContent ?? '',
    formLocked: !!s?.querySelector('form button[type=submit]:disabled'),
  }
}, DASH_TITLE)
const callsBeforePatch = mock().length
await send('Switch the revenue chart to a line chart')
await waitIdle()
const patchCalls = mock().slice(callsBeforePatch).map(e => e.decision)
const retry = mock().filter(e => e.decision === 'patch-retry').at(-1)
check('11a. an invalid patch is refused by the Host and the model retries', patchCalls.includes('patch') && /UI not changed[\s\S]*kind: expected one of/.test(retry?.toolResult ?? ''), `${patchCalls.join(' → ')} | ${retry?.toolResult?.slice(0, 160)}`)
const patchedDash = await dashboards()
check('11b. the patched dashboard replaces the old copy (one live copy, old one points to it)', patchedDash.live === 1 && patchedDash.pointers >= 1 && /Version 2|第 2 版/.test(patchedDash.status), JSON.stringify(patchedDash))
check('11c. untouched components keep their state (selected tab, submitted form)', patchedDash.tab === 'Forecast' && patchedDash.formLocked, JSON.stringify(patchedDash))
await tabClick('Revenue')
const lineChart = await page.evaluate((title) => {
  const shell = [...document.querySelectorAll('.diui-tail .diui-shell[data-state=ready]')].find(s => s.querySelector('.diui-shell-body') && s.querySelector('.diui-shell-title')?.textContent === title)
  const svg = shell?.querySelector('.diui-chart-svg')
  return svg && { bars: svg.querySelectorAll('rect[rx="2"]').length, lines: svg.querySelectorAll('path[fill=none]').length, title: svg.closest('.diui-chart')?.textContent.includes('(line)') }
}, DASH_TITLE)
check('11d. the chart changed from bar to line without re-sending the dashboard', lineChart && lineChart.bars === 0 && lineChart.lines >= 2 && lineChart.title, JSON.stringify(lineChart))
await shellShot('4b-dashboard-patched.png', DASH_TITLE)
await tabClick('Regions')
const keptSort = await page.$eval('.diui-tail tbody tr td', td => td.textContent)
check('11e. the table keeps its sort across the patch', keptSort === 'APAC', keptSort)
await tabClick('Forecast')

// 3/4) Three.js sphere with an R slider.
await caption('4 · "Plot x²+y²+z²=2Rz, let me change R" → a live Three.js widget')
const SPHERE_TITLE = 'Sphere x² + y² + z² = 2Rz'
// Observe inside the page before sending: screenshots and driver polling can
// miss the short final phase before the completed turn moves to its reply tail.
await page.evaluate(title => {
  let previewFrame
  const state = { previewSeen: false, finalizedSame: false }
  const isSphere = node => node instanceof HTMLIFrameElement && node.classList.contains('diui-frame') && node.title === title
  const observe = (node, wasPreview = false) => {
    if (!isSphere(node)) return
    if (!previewFrame && (wasPreview || node.dataset.mode === 'preview')) {
      previewFrame = node
      state.previewSeen = true
    }
    if (node === previewFrame && node.dataset.mode === 'final') state.finalizedSame = true
  }
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') observe(record.target, record.attributeName === 'data-mode' && record.oldValue === 'preview')
    }
    document.querySelectorAll('iframe.diui-frame').forEach(node => observe(node))
  })
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-mode', 'title'], attributeOldValue: true })
  window.__e2eSphereTransition = { state, stop: () => observer.disconnect() }
}, SPHERE_TITLE)
await send('Plot the surface x²+y²+z²=2Rz in 3D and let me change R with a slider')
const previewSeen = await waitFor(() => page.evaluate(() => window.__e2eSphereTransition.state.previewSeen), 20000, 50)
if (previewSeen) writeFileSync(`${mockLog}.sphere-preview`, 'observed')
if (previewSeen) await shot('5-widget-preview.png')
const sameFrame = await waitFor(() => page.evaluate(() => window.__e2eSphereTransition.state.finalizedSame), 15000, 50)
await page.evaluate(() => { window.__e2eSphereTransition.stop(); delete window.__e2eSphereTransition })
check('4a. widget previews while streaming, then finalizes in the same iframe (no rebuild)', previewSeen && sameFrame, `preview=${previewSeen} final=${sameFrame}`)
await waitIdle()
await sleep(500)
let sphere = await frameByTitle(SPHERE_TITLE)
const ready3d = await waitFor(() => sphere.frame.evaluate(() => !!(window.__mesh && document.querySelector('#stage canvas'))), 30000)
check('4b. Three.js scene renders (WebGL canvas + mesh)', ready3d)
await scrollIntoView(sphere.handle)
await shot('6-widget-final.png')
const callsBeforeSlider = mock().length
const rBox = await sphere.frame.$eval('#r', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
const fBox = await sphere.handle.boundingBox()
// Drag the R slider with the real mouse from 1.0 to about 2.0.
const sx = fBox.x + rBox.x
const sy = fBox.y + rBox.y + rBox.h / 2
const frac = v => (v - 0.2) / (3 - 0.2)
await moveMouse(sx + rBox.w * frac(1), sy, 8)
await page.mouse.down()
for (let i = 1; i <= 12; i++) { await moveMouse(sx + rBox.w * (frac(1) + (frac(2) - frac(1)) * i / 12), sy); await sleep(40) }
await page.mouse.up()
await sleep(300)
// Land exactly on 2.0 for the assertions (slider steps are 0.1).
await sphere.frame.evaluate(() => { const r = document.getElementById('r'); if (r.value !== '2') { r.value = '2'; r.dispatchEvent(new Event('input', { bubbles: true })) } })
await sleep(400)
const s1 = await sphere.frame.evaluate(() => ({ R: document.getElementById('rv').textContent, scale: window.__mesh.scale.x, z: window.__mesh.position.z }))
check('3. R slider re-shapes x²+y²+z²=2Rz instantly in the browser (no model call)', s1.R === '2.0' && s1.scale === 2 && s1.z === 2 && mock().length === callsBeforeSlider, JSON.stringify(s1))
const cam = () => sphere.frame.evaluate(() => { const p = window.__view.camera.position, t = window.__view.controls.target; return { x: p.x, y: p.y, z: p.z, d: p.distanceTo(t) } })
const c0 = await cam()
const stage = await sphere.frame.$eval('#stage', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height } })
const cx = fBox.x + stage.x + stage.w / 2
const cy = fBox.y + stage.y + stage.h / 2
await caption('4 · Drag to rotate, scroll to zoom — handled inside the widget')
await moveMouse(cx - 120, cy, 6)
await page.mouse.down()
for (let i = 1; i <= 20; i++) { await moveMouse(cx - 120 + i * 12, cy - i * 2); await sleep(30) }
await page.mouse.up()
await sleep(600)
const c1 = await cam()
for (let i = 0; i < 6; i++) { await page.mouse.wheel({ deltaY: -120 }); await sleep(60) }
await sleep(700)
const c2 = await cam()
const rotated = Math.hypot(c1.x - c0.x, c1.y - c0.y, c1.z - c0.z) > 0.5
check('4c. Three.js scene rotates (drag) and zooms (wheel)', rotated && c2.d < c1.d - 0.2, `rotate Δ=${Math.hypot(c1.x - c0.x, c1.y - c0.y, c1.z - c0.z).toFixed(2)} distance ${c1.d.toFixed(2)} → ${c2.d.toFixed(2)}`)
await shot('7-widget-rotated.png')
await caption('4 · "Explain this surface" sends the current R back to the agent')
const ask = await sphere.frame.$eval('#ask', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
await moveMouse(fBox.x + ask.x, fBox.y + ask.y, 10)
await page.mouse.click(fBox.x + ask.x, fBox.y + ask.y)
const confirmSendSel = '.diui-prompt-bar button[data-variant="primary"]'
await page.waitForSelector(confirmSendSel)
await scrollIntoView(confirmSendSel)
await page.click(confirmSendSel)
await waitIdle()
const ex = mock().filter(e => e.decision === 'explain-sphere').at(-1)
const answered = await page.evaluate(() => document.body.innerText.includes('sphere of radius 2'))
check('5d. Bridge.sendPrompt round-trip: widget button → agent → answer', ex && /R = 2/.test(ex.lastText) && answered, ex?.lastText)
await sleep(500)
await shot('8-widget-sent.png')

// 6) Several components keep their state.
await caption('5 · More UIs: math formula, live function plot, Mermaid diagram')
await send('Show a damped oscillation with adjustable parameters')
await waitIdle()
const plotOk = await waitFor(() => page.$eval('.diui-tail .diui-plot path', p => p.getAttribute('d').length > 100), 10000)
const mathFrame = await page.$('.diui-tail .diui-lib[data-kind=math] iframe')
const mermaidFrame = await page.$('.diui-tail .diui-lib[data-kind=mermaid] iframe')
const katex = await waitFor(async () => (await mathFrame.contentFrame()).evaluate(() => !!document.querySelector('.katex')), 20000)
const mermaidSvg = await waitFor(async () => (await mermaidFrame.contentFrame()).evaluate(() => !!document.querySelector('#out svg')), 25000)
check('6a. Math (KaTeX) and Mermaid render in sandboxed frames', katex && mermaidSvg, `katex=${!!katex} mermaid=${!!mermaidSvg}`)
await scrollIntoView('.diui-tail .diui-plot')
const omega = await page.evaluateHandle(() => [...document.querySelectorAll('.diui-tail .diui-param')].find(l => l.textContent.includes('ω')).querySelector('input'))
const ob = await omega.asElement().boundingBox()
const d0 = await page.$eval('.diui-tail .diui-plot path', p => p.getAttribute('d'))
await moveMouse(ob.x + ob.width * 0.35, ob.y + ob.height / 2, 6)
await page.mouse.down()
for (let i = 1; i <= 10; i++) { await moveMouse(ob.x + ob.width * (0.35 + i * 0.04), ob.y + ob.height / 2); await sleep(40) }
await page.mouse.up()
await sleep(400)
const d1 = await page.$eval('.diui-tail .diui-plot path', p => p.getAttribute('d'))
check('6b. Plot sliders redraw the curve locally', plotOk && d0 !== d1)
await shellShot('9-math.png', 'Damped oscillator')
sphere = await frameByTitle(SPHERE_TITLE)
const keptR = await sphere.frame.evaluate(() => ({ R: document.getElementById('r').value, scale: window.__mesh?.scale.x }))
const keptTab = await page.evaluate(() => [...document.querySelectorAll('.diui-tail [role=tab][aria-selected=true]')].map(t => t.textContent))
check('6c. earlier widgets/UIs keep their state while new ones arrive', keptR.R === '2' && keptTab.includes('Forecast'), `sphere=${JSON.stringify(keptR)} tabs=${JSON.stringify(keptTab)}`)

// 7) Interrupted generation.
await caption('6 · Stopping mid-generation keeps a static preview and offers to regenerate')
await send('Animate the solar system orbits')
const slowPreview = await waitFor(() => page.$('iframe.diui-frame[title="Solar system orbits"][data-mode=preview]'), 20000, 100)
await waitFor(busy, 5000, 50)
const stopClicked = await page.evaluate(() => {
  const btn = document.querySelector('button[aria-label="停止生成"], button[aria-label="Stop generating"]')
  if (!btn) return false
  btn.click()
  return true
})
try {
  await waitIdle()
} finally {
  writeFileSync(`${mockLog}.slow-preview`, 'stopped')
}
await sleep(600)
const stopped = await page.evaluate(() => {
  const s = [...document.querySelectorAll('.diui-shell')].find(x => x.querySelector('.diui-shell-title')?.textContent === 'Solar system orbits' && x.querySelector('.diui-shell-body'))
  return s && { state: s.dataset.state, notice: s.querySelector('.diui-shell-notice')?.textContent ?? '', frame: s.querySelector('iframe')?.dataset.mode ?? null, regenerate: !!s.querySelector('.diui-head-button') }
})
check('7a. stopped generation degrades gracefully (static preview + notice + regenerate)', !!slowPreview && stopClicked && stopped && stopped.state === 'stopped' && stopped.regenerate, `${JSON.stringify(stopped)} preview=${!!slowPreview} stopClicked=${stopClicked}`)
await shot('10-stopped.png')
await page.evaluate(() => [...document.querySelectorAll('.diui-shell')].find(x => x.dataset.state === 'stopped')?.querySelector('.diui-head-button')?.click())
await waitIdle()
const regen = (await shells()).filter(s => s[2] === 'Solar system orbits' && s[1] === 'ready').length
check('7b. regenerate after interruption produces a complete widget', regen >= 1, `ready copies=${regen}`)

// 10) Isolation and message validation.
await caption('7 · Sandbox: no parent/storage/network access; forged messages ignored')
sphere = await frameByTitle(SPHERE_TITLE)
const iso = await sphere.frame.evaluate(async () => {
  const out = {}
  try { void parent.document.title; out.parentDom = 'accessible' } catch (e) { out.parentDom = e.name }
  try { void localStorage.length; out.storage = 'accessible' } catch (e) { out.storage = e.name }
  try { await fetch('https://esm.sh/'); out.fetch = 'allowed' } catch (e) { out.fetch = e.name }
  try { void document.cookie; out.cookie = document.cookie === '' ? 'empty' : 'readable' } catch (e) { out.cookie = e.name }
  out.origin = window.origin
  // Forged RPC without the frame token.
  parent.postMessage({ type: 'rpc', id: 99, method: 'sendPrompt', params: { text: 'FORGED-FROM-FRAME' } }, '*')
  return out
})
await page.evaluate(() => window.postMessage({ __diui: 'guess', type: 'rpc', id: 1, method: 'sendPrompt', params: { text: 'FORGED-FROM-PAGE' } }, '*'))
const sandboxAttr = await sphere.handle.evaluate(e => e.getAttribute('sandbox'))
await sleep(2500)
const forged = mock().some(e => /FORGED/.test(e.lastText))
check('10. iframe isolation and message validation', iso.parentDom === 'SecurityError' && iso.storage === 'SecurityError' && iso.fetch === 'TypeError' && iso.origin === 'null' && !/allow-same-origin/.test(sandboxAttr) && !forged, `${JSON.stringify(iso)} sandbox="${sandboxAttr}" forgedDelivered=${forged}`)

// 9) Dark theme and narrow layout.
await caption('8 · Dark theme and phone width — widgets follow the host theme')
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }])
// The host re-themes, then forwards the theme to each widget frame: poll for
// both instead of a fixed sleep (a slow macOS runner once measured too early).
const readDark = async () => {
  sphere = await frameByTitle(SPHERE_TITLE)
  const frame = await sphere.frame.evaluate(() => ({ theme: document.documentElement.dataset.theme, bg: getComputedStyle(document.documentElement).getPropertyValue('--ui-bg').trim(), scheme: getComputedStyle(document.documentElement).colorScheme }))
  const host = await page.$eval('.diui-tail .diui-shell', e => getComputedStyle(e).backgroundColor)
  return { frame, host }
}
const isDark = ({ frame, host }) => frame.theme === 'dark' && frame.scheme === 'dark' && /^#1|rgb\(\s*[0-4]\d,/.test(frame.bg + host)
const dark = (await waitFor(async () => { const d = await readDark(); return isDark(d) && d }, 15000, 200)) || await readDark()
const { frame: darkFrame, host: darkHost } = dark
check('9a. dark theme reaches host cards and sandboxed widgets', isDark(dark), `${JSON.stringify(darkFrame)} host=${darkHost}`)
await scrollIntoView(sphere.handle)
await shot('11-dark.png')
await shellShot('11b-dark-dashboard.png', 'Quarterly sales (sample data)')
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
// Changing mobile/touch emulation reloads the page. Wait for the restored
// dashboard instead of measuring before DSH has replayed the session.
await waitFor(() => page.$('.diui-tail .diui-grid'), 30000)
await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
const overflow = await page.evaluate(() => [...document.querySelectorAll('.diui-shell')].filter(s => s.scrollWidth > s.clientWidth + 1 || s.getBoundingClientRect().right > innerWidth + 1).length)
const gridCols = await page.$eval('.diui-tail .diui-grid', g => getComputedStyle(g).gridTemplateColumns.split(' ').length).catch(() => -1)
check('9b. phone width: no horizontal overflow; KPI grid reflows', overflow === 0 && gridCols > 0 && gridCols <= 2, `overflowing=${overflow} kpiColumns=${gridCols}`)
await scrollIntoView('.diui-tail .diui-grid')
await shot('12-mobile-dark.png')
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }])
await scrollIntoView('.diui-tail .diui-grid')
await sleep(800)
await shot('13-mobile-light.png')
await page.setViewport({ width: 1280, height: 860 })
await sleep(800)

// 8) Reload: everything rebuilds from the session log + persisted UI state.
await caption('9 · Reload: UIs rebuild from the session log with their state')
await page.reload({ waitUntil: 'networkidle2' })
await sleep(3500)
const after = await shells()
sphere = await frameByTitle(SPHERE_TITLE)
const ready3dAfter = await waitFor(() => sphere.frame.evaluate(() => !!window.__mesh), 30000)
const restored = await sphere.frame.evaluate(() => ({ R: document.getElementById('r').value, scale: window.__mesh?.scale.x }))
const restoredUi = await page.evaluate(() => ({
  tabs: [...document.querySelectorAll('.diui-tail [role=tab][aria-selected=true]')].map(t => t.textContent),
  formLocked: [...document.querySelectorAll('.diui-tail form button[type=submit]')].some(b => b.disabled),
  stopped: [...document.querySelectorAll('.diui-shell[data-state=stopped]')].length,
}))
check('8. reload restores UIs and their interaction state', ready3dAfter && restored.R === '2' && restored.scale === 2 && restoredUi.tabs.includes('Forecast') && restoredUi.formLocked && restoredUi.stopped === 1,
  `shells=${after.length} sphere=${JSON.stringify(restored)} ui=${JSON.stringify(restoredUi)}`)
const dashAfterReload = await dashboards()
check('11f. reload rebuilds the latest patched version only', dashAfterReload.live === 1 && /Version 2|第 2 版/.test(dashAfterReload.status) && dashAfterReload.tab === 'Forecast', JSON.stringify(dashAfterReload))
await scrollIntoView(sphere.handle)
await shot('14-reload.png')
}
if (!SESSION_ONLY && !COMPOSE_ONLY) await checkDataTools()
if (!DATA_ONLY) await checkCompose()
if (!SESSION_ONLY && !DATA_ONLY) await checkMultiChoice()
if (!SESSION_ONLY && !DATA_ONLY && !COMPOSE_ONLY) await checkComputedAndSlash()
// A native Button creates a fresh conversation and starts it without using the composer again.
if (!DATA_ONLY) await checkNewSession()
if (!SESSION_ONLY && !DATA_ONLY && !COMPOSE_ONLY) await checkPtcAndPluginManager()
await caption('All checks done')
await sleep(1200)

await stopRecording()
const relevantErrors = pageErrors.filter(e => /diui|intelligent|ui_render/i.test(e))
check('no plugin errors in the page console', relevantErrors.length === 0, relevantErrors.slice(0, 5).join(' | '))
const report = { at: new Date().toISOString(), url: url.replace(/token=[^&]+/, 'token=…'), model: 'scripted mock (scripts/e2e/mock-deepseek.mjs)', results, pageErrors: pageErrors.slice(0, 30), decisions: mock().map(e => e.decision), frames: frames.length }
writeFileSync(path.join(outDir, 'e2e-report.json'), JSON.stringify(report, null, 2))
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exitCode = failed.length ? 1 : 0
} catch (error) {
  await shot('failure.png').catch(() => {})
  const diagnostics = { pageErrors, requestFailures, results }
  writeFileSync(path.join(outDir, 'failure.json'), JSON.stringify(diagnostics, null, 2))
  console.error('Browser failure diagnostics:', JSON.stringify(diagnostics))
  throw error
} finally {
  await browser.close()
}
