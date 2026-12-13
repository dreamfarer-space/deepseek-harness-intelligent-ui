// Tests the actual React WidgetFrame, not a copy of its containment algorithm.
import { buildWidgetHarness } from './build-frame-module.mjs'

export async function auditContainment({ page, check, EVIL, HOST, held }) {
  await page.goto(HOST + '/')
  await page.addScriptTag({ content: await buildWidgetHarness() })
  const mount = async extra => {
    await page.evaluate(extra => window.widgetMount(extra), extra)
    await page.waitForFunction(() => document.querySelector('iframe')?.contentWindow)
    const handle = await page.$('iframe')
    const w = await handle.contentFrame()
    await w.waitForFunction(() => window.Bridge && document.readyState === 'complete')
    // Drain the port's initial ready/resize and the element's initial load.
    await page.evaluate(() => new Promise(r => setTimeout(r, 80)))
    await page.evaluate(() => {
      window.auditLoads = 1
      document.querySelector('iframe').addEventListener('load', () => window.auditLoads++)
    })
    return w
  }
  const snapshot = () => page.evaluate(() => ({
    loads: window.auditLoads, connected: !!document.querySelector('iframe'),
    notice: !!document.querySelector('[data-widget-strayed]'),
  }))

  let w = await mount()
  await w.evaluate(evil => { location.href = evil + '/component-nav' }, EVIL)
  await page.waitForSelector('[data-widget-strayed]')
  let state = await snapshot()
  check('6a. real WidgetFrame removes a navigated document', state.notice && !state.connected, JSON.stringify(state))

  w = await mount({ mode: 'preview', html: '<input id="keep" value="initial"><p id="stream">first</p>' })
  await w.waitForSelector('#stream')
  await w.evaluate(() => { window.auditContinuity = 'same-document' })
  await page.evaluate(() => window.widgetPatch({ html: '<input id="keep" value="initial"><p id="stream">second</p>' }))
  await w.waitForFunction(() => document.querySelector('#stream')?.textContent === 'second')
  await page.evaluate(() => {
    document.body.style.setProperty('--dsw-alias-label-primary', '#123456')
    window.widgetPatch({ mode: 'final', html: '<input id="keep" value="initial"><p id="stream">final</p>', jsExpressions: ["document.body.dataset.ran='yes'"] })
  })
  await w.waitForFunction(() => document.body.dataset.ran === 'yes' && UI.css('text') === '#123456')
  state = await snapshot()
  check('6b. real streaming, finalization and theme updates keep one live document',
    state.loads === 1 && state.connected && !state.notice && await w.evaluate(() => window.auditContinuity === 'same-document'), JSON.stringify(state))

  // These two rebuilds used to produce byte-identical srcdoc, resetting the
  // load counter without actually navigating. A subsequent escape was ignored.
  for (const [name, patch] of [
    ['generation', { generation: 1 }],
    ['policy', { policy: { allowNetwork: false, cdn: [], maxHeight: 2400, sendPromptMaxChars: 4001, openLinkOrigins: [] } }],
    ['css', { css: 'p{color:blue}' }],
  ]) {
    await mount()
    const oldDoc = await page.$eval('iframe', f => f.srcdoc)
    await page.evaluate(patch => window.widgetPatch(patch), patch)
    await page.waitForFunction(() => window.auditLoads >= 2)
    const newDoc = await page.$eval('iframe', f => f.srcdoc)
    w = await (await page.$('iframe')).contentFrame()
    await w.waitForFunction(() => !!window.Bridge && document.readyState === 'complete')
    const rebuilt = await snapshot()
    await w.evaluate(evil => { location.href = evil + '/rebuilt-nav' }, EVIL)
    await page.waitForSelector('[data-widget-strayed]')
    check(`6c. ${name} rebuild really loads and rearms containment`,
      oldDoc !== newDoc && rebuilt.connected && !rebuilt.notice && !(await snapshot()).connected, JSON.stringify(rebuilt))
  }

  w = await mount()
  await w.evaluate(() => { document.open(); document.write('<p>rewritten</p>'); document.close() }).catch(() => {})
  await page.waitForSelector('[data-widget-strayed]')
  check('6d. real WidgetFrame removes a document.write replacement', !(await snapshot()).connected)

  // The foreign document runs scripts but holds an image request indefinitely:
  // no second load event. The host resolves an in-flight RPC, updates theme and
  // HTML, and must not address the replacement window with any payload.
  w = await mount({
    html: '<button id="ask">Ask</button><output id="out"></output>',
    jsExpressions: [
      `setTimeout(function(){ window.__timerFired = true; Bridge.sendPrompt({ text: 'INERT_AUTO_PROMPT_MARKER' }).then(
        function(){ window.__timerResult = 'resolved' },
        function(e){ window.__timerResult = 'rejected:' + e.message }
      ); }, 1100);`,
      `document.getElementById('ask').addEventListener('click', function(){
        Bridge.sendPrompt('  pending prompt  ').then(
          function(){ document.getElementById('out').textContent = 'sent' },
          function(e){ document.getElementById('out').textContent = 'err:' + e.message }
        );
      });`,
    ],
  })
  await page.evaluate(() => new Promise(r => setTimeout(r, 1600))) // past 1000ms arm delay + 1100ms timer
  const timerState = await w.evaluate(() => ({ fired: !!window.__timerFired, result: window.__timerResult }))
  const afterTimer = await page.evaluate(() => ({
    sent: window.sentPrompts.slice(),
    pending: window.promptPending,
    panel: !!document.querySelector('[aria-label="Confirm widget prompt"]'),
  }))
  check('6i. timer-triggered Bridge.sendPrompt does not invoke host sendPrompt without user confirmation',
    timerState.fired && /^rejected:/.test(String(timerState.result)) && !afterTimer.sent.includes('INERT_AUTO_PROMPT_MARKER') && !afterTimer.pending && !afterTimer.panel,
    JSON.stringify({ timerState, afterTimer }))

  const token = await page.$eval('iframe', f => JSON.parse(/var TOKEN = ("[^"]+")/.exec(f.srcdoc)[1]))
  await w.evaluate(token => {
    for (const credential of [undefined, 'wrong', token]) parent.postMessage({
      type: 'rpc', __diui: credential, id: 1, method: 'sendPrompt', params: { text: 'FORGED' },
    }, '*')
  }, token)
  await page.evaluate(() => new Promise(r => setTimeout(r, 80)))
  check('6h. raw window RPCs are rejected even with the correct document token',
    await page.evaluate(() => !window.promptPending && !document.querySelector('[aria-label="Confirm widget prompt"]')))

  // Trusted click inside the widget stages the native parent confirmation card
  // without invoking host sendPrompt yet; Cancel rejects the widget Promise.
  await w.click('#ask')
  await page.waitForSelector('[aria-label="Confirm widget prompt"]')
  const staged = await page.evaluate(() => ({
    text: document.querySelector('[aria-label="Confirm widget prompt"] [data-prompt-text]')?.textContent,
    sent: window.sentPrompts.slice(),
    pending: window.promptPending,
  }))
  check('6j. widget click stages normalized prompt in native parent card without sending yet',
    staged.text === 'pending prompt' && staged.sent.length === 0 && !staged.pending, JSON.stringify(staged))
  await page.click('[aria-label="Confirm widget prompt"] button:last-of-type')
  await w.waitForFunction(() => document.getElementById('out')?.textContent === 'err:Prompt cancelled')
  check('6k. cancelling native prompt card rejects widget Promise without invoking host sendPrompt',
    await page.evaluate(() => window.sentPrompts.length === 0 && !window.promptPending && !document.querySelector('[aria-label="Confirm widget prompt"]')))

  // Remount for a fresh BridgeGuard window, stage via trusted widget click,
  // approve via trusted native Send click, then navigate to the delayed-load page.
  w = await mount({
    html: '<button id="ask">Ask</button>',
    jsExpressions: [`document.getElementById('ask').addEventListener('click', function(){ void Bridge.sendPrompt('pending prompt').catch(function(){}); });`],
  })
  await page.evaluate(() => new Promise(r => setTimeout(r, 1100))) // bridge arm delay
  await w.click('#ask')
  await page.waitForSelector('[aria-label="Confirm widget prompt"]')
  await page.click('[aria-label="Confirm widget prompt"] button[data-variant="primary"]')
  await page.waitForFunction(() => window.promptPending === true)
  await w.evaluate(evil => { location.href = evil + '/held-page' }, EVIL)
  await page.waitForFunction(() => document.querySelector('iframe') !== null)
  const foreign = await (await page.$('iframe')).contentFrame()
  await foreign.waitForFunction(() => window.__msgs && document.querySelector('#foreign-ready'))
  await page.evaluate(() => {
    window.resolvePrompt()
    document.body.style.setProperty('--dsw-alias-label-primary', '#abcdef')
    window.widgetPatch({ html: '<p>HOST-PRIVATE-HTML</p>' })
  })
  await page.evaluate(() => new Promise(r => setTimeout(r, 300)))
  const delayed = await snapshot()
  const received = await foreign.evaluate(() => window.__msgs)
  check('6e. delayed-load foreign document receives no host RPC, HTML or theme messages',
    delayed.loads === 1 && delayed.connected && !delayed.notice && received.length === 0 && held.length > 0,
    JSON.stringify({ ...delayed, received, heldRequests: held.length }))
  // Prove the receiver is live and would catch the old wildcard path.
  await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({ positiveControl: true }, '*'))
  await foreign.waitForFunction(() => window.__msgs.length === 1)
  check('6f. delayed-load receiver observes a deliberate wildcard positive control',
    await foreign.evaluate(() => window.__msgs[0].includes('positiveControl')))
  await Promise.all(held.splice(0).map(req => req.respond({ status: 200, contentType: 'image/png', body: '' }).catch(() => {})))
  await page.waitForSelector('[data-widget-strayed]')
  check('6g. completing the delayed load removes the foreign UI', !(await snapshot()).connected)
}
