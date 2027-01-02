// Scripted DeepSeek Messages (Anthropic-style SSE) server for plumbing tests.
// It is a stand-in for the model: it picks a canned answer by keyword (see
// scenarios.mjs) and streams it exactly like the real API, so DSH's real
// streaming adapter, tool dispatch, session log and Web client all run.
// Usage: node scripts/e2e/mock-deepseek.mjs [port] [log-file]
import { createServer } from 'node:http'
import { appendFileSync, existsSync } from 'node:fs'
import { definition as EXTENSION } from '../../examples/component-extension/manifest.js'
import { chartPatch, COMPOSE, composePatch, COMPUTED_PLANNER, DASHBOARD, explainSphere, forecast, MATH, MULTI_CHOICE, PTC_CARD, ptcPatch, SLOW, SPHERE, SESSION_LAUNCH, SYSTEM_INSPECTOR, DATA_TOOLS } from './scenarios.mjs'

const PORT = Number(process.argv[2] || 3199)
const LOG = process.argv[3]
const WAIT_FOR_PREVIEW = process.argv.includes('--wait-for-preview')
const log = (o) => { const s = JSON.stringify(o); console.log(s); if (LOG) appendFileSync(LOG, s + '\n') }

function previewDelay(kind, isClosed = () => false) {
  if (!WAIT_FOR_PREVIEW || !LOG) return 1500
  // Hold only the mock stream until the driver observes the real partial UI
  // (or cancels the request, e.g. Stop generating in the `slow` scenario).
  // Bound the wait so a missing preview remains a test failure, not a hang.
  return new Promise(resolve => {
    const deadline = Date.now() + 20000
    const poll = () => {
      if (isClosed() || existsSync(`${LOG}.${kind}-preview`) || Date.now() >= deadline) resolve(40)
      else setTimeout(poll, 100)
    }
    poll()
  })
}

function sse(res, events, delayOf) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  let i = 0
  let closed = false
  res.on('close', () => { closed = true })
  const tick = () => {
    if (closed) return
    if (i >= events.length) return res.end()
    const e = events[i++]
    res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    const delay = e.type === 'content_block_delta' ? (typeof delayOf === 'function' ? delayOf(e) : delayOf) : 5
    Promise.resolve(delay).then(ms => { if (!closed) setTimeout(tick, ms) })
  }
  tick()
}

const start = model => ({ type: 'message_start', message: { id: 'msg_' + Date.now(), type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } })
function textEvents(model, text, chunk = 12) {
  const ev = [start(model), { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }]
  for (let i = 0; i < text.length; i += chunk) ev.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + chunk) } })
  ev.push({ type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' })
  return ev
}
function toolEvents(model, name, input, chunk = 40) {
  const json = JSON.stringify(input)
  const ev = [start(model), { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_' + Date.now(), name, input: {} } }]
  for (let i = 0; i < json.length; i += chunk) ev.push({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: json.slice(i, i + chunk) } })
  ev.push({ type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 100 } }, { type: 'message_stop' })
  return ev
}
function ptcToolEvents(model, name, input, chunk = 48, description = `Invoke ${name}`) {
  return toolEvents(model, 'run_code', {
    description,
    code: `console.log((await tools.${name}(${JSON.stringify(input)})).summary);`,
  }, chunk)
}

const textOf = content => typeof content === 'string' ? content : (content || []).map(b => b.type === 'text' ? b.text : '').join('')
// DSH 0.2.2+ appends synthetic "Current runtime context." and "<system-reminder>"
// blocks (workspace paths, installed skills, etc.) to user messages; exclude them
// when matching scripted user prompts.
const stripInjected = s => String(s || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
const userTextOf = content => typeof content === 'string'
  ? stripInjected(content)
  : (content || [])
      .filter(b => b.type === 'text' && !/^(Current runtime context\.|<system-reminder>)/.test(String(b.text || '').trimStart()))
      .map(b => stripInjected(b.text))
      .join('')

/** Pick the scripted answer for the latest user text. */
function decide(lastText, tools) {
  if (tools.includes('run_code')) {
    if (/E2E ptc patch/i.test(lastText)) return 'ptc-patch'
    if (/E2E ptc render/i.test(lastText)) return 'ptc-render'
  }
  if (!tools.includes('ui_render') && !tools.includes('run_code')) return 'no-ui-tools'
  if (lastText.startsWith('E2E computed planner')) return 'computed-planner'
  if (/E2E slash command inspect/i.test(lastText)) return 'slash-inspector'
  if (lastText.startsWith('E2E data tools')) return 'data-tools'
  if (lastText.startsWith('E2E compose answer')) return 'compose'
  if (lastText.startsWith('E2E multi choice')) return 'multi-choice'
  if (lastText.startsWith('E2E show session launcher')) return 'session-launch'
  if (lastText.startsWith('E2E independent Agent task')) return 'session-task'
  if (/GitDiffViewer/.test(lastText)) return 'extension'
  if (/Form "Request a forecast" submitted/.test(lastText)) return 'forecast'
  if (/Explain the surface/.test(lastText)) return 'explain-sphere'
  if (/interrupted\. Please generate/.test(lastText)) return 'regenerate'
  if (/line chart/i.test(lastText) && /compose/i.test(lastText)) return 'compose-patch'
  if (/line chart/i.test(lastText)) return 'patch'
  if (/2Rz|sphere/i.test(lastText)) return 'sphere'
  if (/dashboard|sales/i.test(lastText)) return 'dashboard'
  if (/oscillat|damped/i.test(lastText)) return 'math'
  if (/solar|orbit/i.test(lastText)) return 'slow'
  return 'text'
}

const AFTER = {
  ui_compose: 'The analysis above is shown in order; pick a route when you are ready.',
  ui_render: 'The dashboard above is interactive — sort the table, switch tabs, or request a forecast.',
  ui_render_widget: 'Drag to rotate, scroll to zoom, and move the R slider; the surface updates instantly.',
  ui_patch: 'The revenue chart is now a line chart; everything else is as you left it.',
}

/** Find the tool_result text paired with a matching run_code tool_use call. */
function ptcResultTextFor(messages, codePredicate) {
  const blocks = messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
  const ids = new Set(
    blocks
      .filter(c => c.type === 'tool_use' && c.name === 'run_code' && codePredicate(String(c.input?.code || '')))
      .map(c => c.id),
  )
  for (const c of blocks) {
    if (c.type === 'tool_result' && ids.has(c.tool_use_id)) return textOf(c.content)
  }
  return undefined
}

/** The dashboard's uiId: direct ui_render call id, or subCallId from a PTC run_code tool_result. */
const dashboardId = messages => {
  const blocks = messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
  const direct = blocks.find(c => c.type === 'tool_use' && c.name === 'ui_render' && c.input?.title === DASHBOARD.title)
  if (direct) return direct.id
  const ptcText = ptcResultTextFor(messages, code => code.includes('tools.ui_render(') && code.includes(JSON.stringify(DASHBOARD.title)))
    ?? blocks.filter(c => c.type === 'tool_result').map(c => textOf(c.content)).find(t => t.includes(`"${DASHBOARD.title}"`) && /uiId ([^\s,]+), version 1/.test(t))
  return ptcText ? /uiId ([^\s,]+), version 1/.exec(ptcText)?.[1] : undefined
}

/** Find the subCallId of the PTC ui_render call from an earlier run_code tool_result. */
const ptcRenderId = messages => {
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue
    for (const c of m.content) {
      if (c.type !== 'tool_result') continue
      const t = textOf(c.content)
      const match = /uiId ([^\s,]+), version 1/.exec(t)
      if (match) return match[1]
    }
  }
  return undefined
}
/** The composition call id and its chart block's uiId (direct ui_compose or PTC run_code). */
const composeIds = messages => {
  const blocks = messages.flatMap(m => Array.isArray(m.content) ? m.content : [])
  const call = blocks.find(c => c.type === 'tool_use' && c.name === 'ui_compose' && c.input?.title === COMPOSE.title)
  if (call) return { callId: call.id, blockId: `${call.id}#compare` }
  const ptcText = ptcResultTextFor(messages, code => code.includes('tools.ui_compose(') && code.includes(JSON.stringify(COMPOSE.title)))
    ?? blocks.filter(c => c.type === 'tool_result').map(c => textOf(c.content)).find(t => t.includes(`"${COMPOSE.title}"`) && /Composition uiId ([^\s.,]+)/.test(t))
  const callId = ptcText ? /Composition uiId ([^\s.,]+)/.exec(ptcText)?.[1] : undefined
  return callId ? { callId, blockId: `${callId}#compare` } : undefined
}

createServer((req, res) => {
  let body = ''
  req.on('data', c => { body += c })
  req.on('end', () => {
    if (req.method !== 'POST' || !req.url.endsWith('/messages')) { log({ unexpected: req.method + ' ' + req.url }); res.writeHead(404).end('{}'); return }
    const b = JSON.parse(body)
    const tools = (b.tools || []).map(t => t.name)
    const system = typeof b.system === 'string' ? b.system : (b.system || []).map(s => s.text).join('\n')
    const last = b.messages[b.messages.length - 1]
    const lastText = userTextOf(last.content)
    const toolResult = Array.isArray(last.content) && last.content.find(c => c.type === 'tool_result')
    // The most recent tool call, to phrase the closing sentence.
    const prev = b.messages[b.messages.length - 2]
    const lastCall = toolResult && Array.isArray(prev?.content) ? prev.content.find(c => c.type === 'tool_use') : undefined
    const lastTool = lastCall?.name === 'run_code'
      ? (/tools\.(ui_[a-z_]+)\(/.exec(String(lastCall.input?.code || ''))?.[1] ?? 'run_code')
      : lastCall?.name
    const refusedPatch = lastTool === 'ui_patch' && /UI not changed/.test(textOf(toolResult.content))
    const decision = toolResult ? (refusedPatch ? 'patch-retry' : 'after-tool') : decide(lastText, tools)
    log({ at: new Date().toISOString(), decision, uiTools: tools.filter(t => t.startsWith('ui_')), toolCount: tools.length, guidance: system.includes('# Intelligent UI'), lastText: lastText.slice(0, 200), toolResult: toolResult ? textOf(toolResult.content).slice(0, 300) : undefined,
      ...(decision === 'session-task' ? { sessionTask: true, userMessageCount: b.messages.filter(m => m.role === 'user' && !(Array.isArray(m.content) && m.content.some(c => c.type === 'tool_result'))).length } : {}),
    })
    const model = b.model
    const ptcOnly = tools.includes('run_code') && !tools.includes('ui_render')
    const uiEvents = (name, input, chunk = 36) => ptcOnly
      ? ptcToolEvents(model, name, input, Math.max(chunk, 48))
      : toolEvents(model, name, input, chunk)
    switch (decision) {
      case 'computed-planner': return sse(res, uiEvents('ui_render', COMPUTED_PLANNER, 36), 20)
      case 'slash-inspector': return sse(res, uiEvents('ui_render', SYSTEM_INSPECTOR, 36), 20)
      case 'ptc-render': return sse(res, ptcToolEvents(model, 'ui_render', PTC_CARD, 48, 'Render PTC pipeline monitor card'), 15)
      case 'ptc-patch': {
        const id = ptcRenderId(b.messages) || 'missing'
        return sse(res, ptcToolEvents(model, 'ui_patch', ptcPatch(id), 48, 'Patch PTC pipeline monitor chart to line'), 15)
      }
      case 'data-tools': return sse(res, uiEvents('ui_render', DATA_TOOLS, 36), 20)
      case 'compose': return sse(res, uiEvents('ui_compose', COMPOSE, 30), 25)
      case 'multi-choice': return sse(res, uiEvents('ui_render', MULTI_CHOICE, 36), 20)
      case 'compose-patch': {
        const ids = composeIds(b.messages)
        return ids ? sse(res, uiEvents('ui_patch', composePatch(ids.blockId), 24), 25) : sse(res, textEvents(model, 'The composition is no longer available.'), 20)
      }
      case 'session-launch': return sse(res, uiEvents('ui_render', SESSION_LAUNCH, 36), 20)
      case 'session-task': return sse(res, textEvents(model, 'Independent Agent started automatically.'), 20)
      case 'extension': return sse(res, uiEvents('ui_render', EXTENSION, 36), 30)
      case 'dashboard': {
        if (ptcOnly) return sse(res, ptcToolEvents(model, 'ui_render', DASHBOARD, 48), 20)
        // Make the partial-tree checkpoint observable even on a busy CI host.
        // Keep the stream open after the first Stat is complete; the browser
        // must still render it before the remaining components arrive.
        const checkpoint = JSON.stringify(DASHBOARD).indexOf(',{"id":"k2"')
        let streamed = 0
        let paused = false
        return sse(res, toolEvents(model, 'ui_render', DASHBOARD, 36), event => {
          streamed += event.delta.partial_json.length
          if (!paused && streamed >= checkpoint) {
            paused = true
            return previewDelay('dashboard')
          }
          return 40
        })
      }
      case 'forecast': {
        const json = /\{[\s\S]*\}/.exec(lastText)
        let values = {}
        try { values = JSON.parse(json ? json[0] : '{}') } catch { /* keep defaults */ }
        return sse(res, uiEvents('ui_render', forecast(values), 36), 30)
      }
      case 'patch': return sse(res, uiEvents('ui_patch', chartPatch(dashboardId(b.messages), false), 24), 30)
      case 'patch-retry': return sse(res, uiEvents('ui_patch', chartPatch(dashboardId(b.messages), true), 24), 30)
      case 'math': return sse(res, uiEvents('ui_render', MATH, 36), 35)
      case 'sphere': {
        if (ptcOnly) return sse(res, ptcToolEvents(model, 'ui_render_widget', SPHERE, 48), 20)
        // Leave the completed HTML visible in preview before the JS arrives.
        const checkpoint = JSON.stringify(SPHERE).indexOf(',"jsFunctions":')
        let streamed = 0
        let paused = false
        return sse(res, toolEvents(model, 'ui_render_widget', SPHERE, 40), event => {
          streamed += event.delta.partial_json.length
          if (!paused && streamed >= checkpoint) {
            paused = true
            return previewDelay('sphere')
          }
          return 40
        })
      }
      case 'slow': {
        if (ptcOnly) return sse(res, ptcToolEvents(model, 'ui_render_widget', SLOW, 48), 20)
        // Hold the stream open once the previewable HTML has arrived so the
        // driver can reliably click Stop before the tool call finishes.
        const checkpoint = JSON.stringify(SLOW).indexOf(',"jsFunctions":')
        let streamed = 0
        let paused = false
        return sse(res, toolEvents(model, 'ui_render_widget', SLOW, 40), event => {
          streamed += event.delta.partial_json.length
          if (!paused && streamed >= checkpoint) {
            paused = true
            return previewDelay('slow', () => res.writableEnded || res.destroyed)
          }
          return 40
        })
      }
      case 'explain-sphere': return sse(res, textEvents(model, explainSphere(lastText)), 20)
      case 'regenerate': return sse(res, uiEvents('ui_render_widget', SLOW, 80), 15)
      case 'after-tool': return sse(res, textEvents(model, AFTER[lastTool] ?? 'Shown above.'), 20)
      case 'text': return sse(res, textEvents(model, /capital of france/i.test(lastText) ? 'The capital of France is **Paris**.' : 'Received: ' + lastText.slice(0, 160)), 20)
      default: return sse(res, textEvents(model, 'Demo session'), 20)
    }
  })
}).listen(PORT, '127.0.0.1', () => log({ listening: PORT }))
