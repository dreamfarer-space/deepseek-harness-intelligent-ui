import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { webDefaultsToPtc } from '../scripts/e2e/dsh-web.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolvePort(port)))
    })
  })
}

async function postMessages(port, body) {
  const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  expect(res.status).toBe(200)
  const raw = await res.text()
  let toolName = ''
  let jsonChunks = ''
  let text = ''
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data: ')) continue
    const evt = JSON.parse(line.slice(6))
    if (evt.type === 'content_block_start' && evt.content_block?.type === 'tool_use') {
      toolName = evt.content_block.name
    } else if (evt.type === 'content_block_delta' && evt.delta?.type === 'input_json_delta') {
      jsonChunks += evt.delta.partial_json
    } else if (evt.type === 'content_block_delta' && evt.delta?.type === 'text_delta') {
      text += evt.delta.text
    }
  }
  return { toolName, input: jsonChunks ? JSON.parse(jsonChunks) : null, text }
}

function assertReplSafeScript(code) {
  expect(() => transformSync(code, { loader: 'js', format: 'esm' })).not.toThrow()
  expect(code).not.toMatch(/\breturn\b/)
  expect(code).not.toMatch(/^\s*(?:const|let|var)\s+/m)
  expect(code).toMatch(/^console\.log\(\(await tools\.ui_(?:render|patch|compose|render_widget)\(/)
}

describe('e2e mock-deepseek PTC run_code snippets', () => {
  let port = 0
  let child

  beforeAll(async () => {
    port = await freePort()
    child = spawn(process.execPath, [resolve(ROOT, 'scripts/e2e/mock-deepseek.mjs'), String(port)], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await new Promise((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error('mock-deepseek did not listen in time')), 10000)
      let buf = ''
      child.stdout.on('data', chunk => {
        buf += chunk.toString('utf8')
        if (buf.includes(`"listening":${port}`)) {
          clearTimeout(timer)
          resolveReady()
        }
      })
      child.on('exit', code => {
        clearTimeout(timer)
        rejectReady(new Error(`mock-deepseek exited early with code ${code}`))
      })
    })
  })

  afterAll(() => {
    if (child && !child.killed) child.kill()
  })

  it('emits top-level-return-free console.log code and resolves subCallId across 0.2.2 and 0.2.3 tool_result formats', async () => {
    const renderCall = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: [{ name: 'run_code' }, { name: 'ui_render' }, { name: 'ui_patch' }],
      messages: [{ role: 'user', content: 'E2E ptc render' }],
    })
    expect(renderCall.toolName).toBe('run_code')
    assertReplSafeScript(renderCall.input.code)
    expect(renderCall.input.code).toContain('await tools.ui_render(')

    const summary = 'Rendered declarative UI "PTC Pipeline" (uiId toolu_123:ptc:1, version 1 (change it later with ui_patch)).'

    // 0.2.2-rc.5 style: plain string tool_result
    const patch22 = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: [{ name: 'run_code' }, { name: 'ui_render' }, { name: 'ui_patch' }],
      messages: [
        { role: 'user', content: 'E2E ptc render' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_123', name: 'run_code', input: renderCall.input }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_123', content: summary }] },
        { role: 'user', content: 'E2E ptc patch' },
      ],
    })
    expect(patch22.toolName).toBe('run_code')
    assertReplSafeScript(patch22.input.code)
    expect(patch22.input.code).toContain('"uiId":"toolu_123:ptc:1"')
    expect(patch22.input.code).not.toContain('"uiId":"missing"')

    // 0.2.3-alpha.2 style: content block array with trailing newline from console.log stdout
    const patch23 = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: [{ name: 'run_code' }, { name: 'ui_render' }, { name: 'ui_patch' }],
      messages: [
        { role: 'user', content: 'E2E ptc render' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_456', name: 'run_code', input: renderCall.input }] },
        {
          role: 'user',
          content: [{
            type: 'tool_result',
            tool_use_id: 'toolu_456',
            content: [{ type: 'text', text: `${summary.replace('toolu_123:ptc:1', 'toolu_456:ptc:1')}\n` }],
          }],
        },
        { role: 'user', content: 'E2E ptc patch' },
      ],
    })
    expect(patch23.toolName).toBe('run_code')
    assertReplSafeScript(patch23.input.code)
    expect(patch23.input.code).toContain('"uiId":"toolu_456:ptc:1"')
    expect(patch23.input.code).not.toContain('"uiId":"missing"')

    // Concatenating both scripts in a persistent scope must remain syntactically valid without redeclaration
    expect(() => transformSync(`${renderCall.input.code}\n${patch23.input.code}`, { loader: 'js', format: 'esm' })).not.toThrow()
  })

  it('wraps UI tool calls in run_code when the host only exposes run_code (DSH 0.4.1+ default Agent Mode)', async () => {
    const extPtc = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: [{ name: 'run_code' }],
      messages: [{ role: 'user', content: 'Show a GitDiffViewer for the code changes' }],
    })
    expect(extPtc.toolName).toBe('run_code')
    assertReplSafeScript(extPtc.input.code)
    expect(extPtc.input.code).toContain('await tools.ui_render(')
    expect(extPtc.input.code).toContain('example.git/GitDiffViewer')

    const dashPtc = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: [{ name: 'run_code' }],
      messages: [{ role: 'user', content: 'Show me a sales dashboard for this year' }],
    })
    expect(dashPtc.toolName).toBe('run_code')
    assertReplSafeScript(dashPtc.input.code)
    expect(dashPtc.input.code).toContain('await tools.ui_render(')

    // Standard / Legacy mode still emits direct ui_render for streaming preview checks.
    const extDirect = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: [{ name: 'ui_render' }, { name: 'ui_patch' }],
      messages: [{ role: 'user', content: 'Show a GitDiffViewer for the code changes' }],
    })
    expect(extDirect.toolName).toBe('ui_render')
    expect(extDirect.input.root).toBeTruthy()
    expect(extDirect.input.components.some(c => c.type === 'example.git/GitDiffViewer')).toBe(true)
  })

  it('resolves dashboardId, composeIds, refused patch retry, and after-tool text in ptcOnly mode', async () => {
    const ptcTools = [{ name: 'run_code' }]

    // 1. Render dashboard in ptcOnly mode
    const dashCall = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: ptcTools,
      messages: [{ role: 'user', content: 'Show me a sales dashboard for this year' }],
    })
    expect(dashCall.toolName).toBe('run_code')
    assertReplSafeScript(dashCall.input.code)

    const dashSummary = 'UI "Sales overview — Q4" is now displayed to the user (10 components: Stack). uiId toolu_dash:ptc:1, version 1 (change it later with ui_patch). User interactions will arrive as new user messages.\n'

    // 1b. after-tool text recognizes inner tools.ui_render(...)
    const afterDash = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: ptcTools,
      messages: [
        { role: 'user', content: 'Show me a sales dashboard for this year' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_dash', name: 'run_code', input: dashCall.input }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_dash', content: [{ type: 'text', text: dashSummary }] }] },
      ],
    })
    expect(afterDash.toolName).toBe('')
    expect(afterDash.text).toContain('The dashboard above is interactive')

    // 2. Patch dashboard in ptcOnly mode resolves uiId from earlier run_code tool_result
    const patchCall = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: ptcTools,
      messages: [
        { role: 'user', content: 'Show me a sales dashboard for this year' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_dash', name: 'run_code', input: dashCall.input }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_dash', content: [{ type: 'text', text: dashSummary }] }] },
        { role: 'assistant', content: afterDash.text },
        { role: 'user', content: 'Switch the revenue chart to a line chart' },
      ],
    })
    expect(patchCall.toolName).toBe('run_code')
    assertReplSafeScript(patchCall.input.code)
    expect(patchCall.input.code).toContain('await tools.ui_patch(')
    expect(patchCall.input.code).toContain('"uiId":"toolu_dash:ptc:1"')
    expect(patchCall.input.code).toContain('"kind":"scatter"')

    // 3. Refused patch triggers patch-retry with valid kind "line" in ptcOnly mode
    const retryCall = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: ptcTools,
      messages: [
        { role: 'user', content: 'Show me a sales dashboard for this year' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_dash', name: 'run_code', input: dashCall.input }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_dash', content: [{ type: 'text', text: dashSummary }] }] },
        { role: 'user', content: 'Switch the revenue chart to a line chart' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_patch1', name: 'run_code', input: patchCall.input }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_patch1', content: 'UI not changed: 1 problem(s). The user still sees the previous version.\n' }] },
      ],
    })
    expect(retryCall.toolName).toBe('run_code')
    assertReplSafeScript(retryCall.input.code)
    expect(retryCall.input.code).toContain('await tools.ui_patch(')
    expect(retryCall.input.code).toContain('"uiId":"toolu_dash:ptc:1"')
    expect(retryCall.input.code).toContain('"kind":"line"')

    // 4. Compose + compose-patch in ptcOnly mode resolves Composition uiId
    const composeCall = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: ptcTools,
      messages: [{ role: 'user', content: 'E2E compose answer' }],
    })
    expect(composeCall.toolName).toBe('run_code')
    assertReplSafeScript(composeCall.input.code)
    expect(composeCall.input.code).toContain('await tools.ui_compose(')

    const composeSummary = 'Composed answer "Model rollout comparison" is now displayed in order (4 blocks: 2 prose block(s); 1 native UI block(s), 2 component(s); 1 widget block(s)). Composition uiId toolu_cmp:ptc:1. Native blocks are patchable with ui_patch: toolu_cmp:ptc:1#compare (version 1). User interactions will arrive as new user messages.\n'

    const composePatchCall = await postMessages(port, {
      model: 'claude-sonnet-4-20250514',
      tools: ptcTools,
      messages: [
        { role: 'user', content: 'E2E compose answer' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_cmp', name: 'run_code', input: composeCall.input }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_cmp', content: [{ type: 'text', text: composeSummary }] }] },
        { role: 'user', content: 'Switch the compose chart to a line chart' },
      ],
    })
    expect(composePatchCall.toolName).toBe('run_code')
    assertReplSafeScript(composePatchCall.input.code)
    expect(composePatchCall.input.code).toContain('await tools.ui_patch(')
    expect(composePatchCall.input.code).toContain('"uiId":"toolu_cmp:ptc:1#compare"')
  })
})

describe('webDefaultsToPtc', () => {
  it('detects agent-preset-registry defaulting to ptc on DSH 0.4.1+ without affecting older configs', () => {
    expect(webDefaultsToPtc(`
- id: session-projection
  name: '@deepseek-ai/dsh-session-projection'
- id: agent-preset-registry
  name: '@deepseek-ai/dsh-agent-preset-registry'
  disabled: false
  config:
    default: ptc
- id: storage
  name: '@deepseek-ai/dsh-storage'
`)).toBe(true)

    expect(webDefaultsToPtc(`- id: agent-preset-registry\r\n  config:\r\n    default: 'ptc' # agent mode\r\n`)).toBe(true)
    expect(webDefaultsToPtc(`- id: agent-preset-registry\n  config:\n    default: "ptc"\n`)).toBe(true)

    expect(webDefaultsToPtc(`
- id: agent-preset-registry
  name: '@deepseek-ai/dsh-agent-preset-registry'
  config:
    default: standard
- id: preset-ptc
  config:
    default: ptc
`)).toBe(false)

    // Reject prefix-matching ids, suffixed preset names, and mismatched quotes.
    expect(webDefaultsToPtc(`- id: agent-preset-registry-extra\n  config:\n    default: ptc\n`)).toBe(false)
    expect(webDefaultsToPtc(`- id: agent-preset-registry\n  config:\n    default: ptc-v2\n`)).toBe(false)
    expect(webDefaultsToPtc(`- id: agent-preset-registry\n  config:\n    default: 'ptc"\n`)).toBe(false)

    expect(webDefaultsToPtc('')).toBe(false)
  })
})
