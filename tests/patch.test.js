import { describe, expect, it, vi } from 'vitest'
import { applyPatch, collectUis, collectUisFromEvents, createUiSessionProjection, foldUiEvent, snapshotOf } from '../src/catalog/patch.js'
import { clientPolicy, resolveConfig } from '../src/config.js'
import { COMPOSE_TOOL } from '../src/compose/constants.js'
import { createPatchTool, PATCH_TOOL } from '../src/tools/patch.js'
import { createRenderTool, RENDER_TOOL } from '../src/tools/render.js'
import { DASHBOARD } from '../scripts/e2e/scenarios.mjs'

const config = resolveConfig({})
const TOOLS = { render: RENDER_TOOL, patch: PATCH_TOOL }
const tool = createPatchTool(config)

/** A conversation history in Session.deriveMessages() shape. */
function history(...calls) {
  const messages = []
  for (const c of calls) {
    messages.push({ role: 'assistant', content: [{ type: 'tool-call', id: c.id, name: c.name, arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args) }] })
    if (c.result !== 'pending') messages.push({ role: 'tool', toolCallId: c.id, isError: c.result === 'error', content: [{ type: 'text', text: '…' }] })
  }
  return messages
}
const execIn = messages => ({ callId: 'now', agent: { session: { deriveMessages: () => messages } } })
const dash = { id: 'dash', name: RENDER_TOOL, args: DASHBOARD }
const toLine = { uiId: 'dash', baseVersion: 1, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'line' } }] }
const byId = ui => new Map(ui.components.map(n => [n.id, n]))

describe('applyPatch', () => {
  const v1 = snapshotOf('dash', DASHBOARD)

  it('changes one component and leaves every other component as it was', () => {
    const r = applyPatch(v1, toLine)
    expect(r.ok).toBe(true)
    expect(r.ui.version).toBe(2)
    expect(r.changed).toEqual(['chart'])
    const before = byId(v1)
    const after = byId(r.ui)
    expect(after.get('chart').props).toEqual({ ...before.get('chart').props, kind: 'line' })
    for (const id of before.keys()) if (id !== 'chart') expect(after.get(id)).toEqual(before.get(id))
    // The input snapshot is never mutated.
    expect(before.get('chart').props.kind).toBe('bar')
  })

  it('inserts, replaces and removes components', () => {
    const r = applyPatch(v1, {
      uiId: 'dash',
      baseVersion: 1,
      title: 'Sales v2',
      ops: [
        { op: 'insertChild', parent: 'kpis', id: 'k5', nodes: [{ id: 'k5', type: 'Stat', props: { label: 'NPS', value: 61 } }] },
        { op: 'removeNode', id: 'k4' },
        { op: 'replaceNode', id: 'timeline', node: { type: 'Stack', children: ['note'] }, nodes: [{ id: 'note', type: 'Text', props: { text: 'Milestones moved' } }] },
        { op: 'setProps', id: 'regions', unset: ['caption'] },
      ],
    })
    expect(r.ok).toBe(true)
    const ui = byId(r.ui)
    expect(r.ui.title).toBe('Sales v2')
    expect(ui.get('kpis').children).toEqual(['k1', 'k2', 'k3', 'k5'])
    expect(ui.has('k4')).toBe(false)
    expect(ui.get('timeline')).toEqual({ id: 'timeline', type: 'Stack', children: ['note'] })
    expect(ui.get('regions').props.caption).toBeUndefined()
    // Parents precede children, so the result streams/renders progressively.
    const order = r.ui.components.map(n => n.id)
    expect(order.indexOf('timeline')).toBeLessThan(order.indexOf('note'))
  })

  it('rejects stale versions, unknown ids, invalid props and structural damage, all-or-nothing', () => {
    const errorsOf = args => { const r = applyPatch(v1, args); expect(r.ok).toBe(false); return r }
    expect(errorsOf({ ...toLine, baseVersion: 2 })).toMatchObject({ code: 'stale' })
    expect(errorsOf({ ...toLine, baseVersion: 2 }).errors[0]).toMatch(/is at version 1, not 2/)
    expect(errorsOf({ uiId: 'dash', ops: toLine.ops }).errors[0]).toMatch(/baseVersion/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'setProps', id: 'nope', props: {} }] }).errors[0]).toMatch(/unknown component id "nope"/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'scatter' } }] }).errors.join()).toMatch(/kind: expected one of bar/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'setProps', id: 'chart', props: { labels: ['Q1'] } }] }).errors.join()).toMatch(/has 4 values but labels has 1/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'explode', id: 'chart' }] }).errors[0]).toMatch(/op: expected one of/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'removeNode', id: 'card' }] }).errors[0]).toMatch(/root cannot be removed/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'removeNode', id: 'chart' }] }).errors.join()).toMatch(/Tabs has 4 labels but 3 children/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'insertChild', parent: 'chart', id: 'x', nodes: [{ id: 'x', type: 'Divider' }] }] }).errors.join()).toMatch(/Chart cannot have children/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'insertChild', parent: 'kpis', id: 'k1' }] }).errors[0]).toMatch(/already has a parent/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'insertChild', parent: 'kpis', id: 'k1', nodes: [{ id: 'k1', type: 'Divider' }] }] }).errors[0]).toMatch(/already exists/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'replaceNode', id: 'kpis', node: { type: 'Grid', props: { columns: 2 }, children: ['k1', 'tabs'] } }] }).errors.join()).toMatch(/cycle|two parents/)
    expect(errorsOf({ ...toLine, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'line' }, node: {} }] }).errors[0]).toMatch(/not a field of setProps/)
    expect(errorsOf({ ...toLine, ops: Array.from({ length: 51 }, () => toLine.ops[0]) }).errors[0]).toMatch(/more than 50/)
    // A valid op followed by an invalid one changes nothing.
    const r = errorsOf({ ...toLine, ops: [toLine.ops[0], { op: 'setProps', id: 'nope', props: {} }] })
    expect(r.errors[0]).toMatch(/^ops\[1\]/)
    expect(byId(v1).get('chart').props.kind).toBe('bar')
  })

  it('removing a Tabs panel works together with its label', () => {
    const r = applyPatch(v1, { uiId: 'dash', baseVersion: 1, ops: [{ op: 'removeNode', id: 'timeline' }, { op: 'setProps', id: 'tabs', props: { labels: ['Revenue', 'Regions', 'Forecast'] } }] })
    expect(r.ok).toBe(true)
    expect(byId(r.ui).get('tabs').children).toEqual(['chart', 'regions', 'form'])
  })
})

describe('collectUis', () => {
  it('replays renders and accepted patches; ignores refused, failed and pending calls', () => {
    const uis = collectUis(history(
      dash,
      { id: 'bad', name: RENDER_TOOL, args: { root: 'r', components: [{ id: 'r', type: 'Nope' }] } },
      { id: 'p1', name: PATCH_TOOL, args: toLine },
      { id: 'p-stale', name: PATCH_TOOL, args: { ...toLine, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] } },
      { id: 'p-err', name: PATCH_TOOL, args: { uiId: 'dash', baseVersion: 2, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'pie' } }] }, result: 'error' },
      { id: 'p-pending', name: PATCH_TOOL, args: { uiId: 'dash', baseVersion: 2, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] }, result: 'pending' },
      { id: 'garbled', name: PATCH_TOOL, args: '{"uiId":' },
    ), TOOLS)
    expect([...uis.keys()]).toEqual(['dash'])
    const ui = uis.get('dash')
    expect(ui.version).toBe(2)
    expect(byId(ui).get('chart').props.kind).toBe('line')
  })
})

describe('ui_patch tool', () => {
  it('patches a UI of this conversation and ships the full next version to the browser only', async () => {
    const value = await tool.execute(toLine, execIn(history(dash)))
    expect(value.ok).toBe(true)
    expect(value.summary).toMatch(/uiId dash, now version 2 \(changed: chart\)/)
    expect(value.summary).toMatch(/chart:Chart/)
    const meta = tool.output.presentationMeta(toLine, value)
    expect(meta).toMatchObject({ ok: true, policy: clientPolicy(config), ui: { uiId: 'dash', version: 2, root: 'card' } })
    expect(byId(meta.ui).get('chart').props.kind).toBe('line')
    const text = tool.output.render(toLine, value)[0].text
    expect(text).toBe(value.summary)
    expect(text).not.toMatch(/Online/)
  })

  it('chains versions across turns and refuses stale or foreign targets', async () => {
    const v2 = history(dash, { id: 'p1', name: PATCH_TOOL, args: toLine })
    const again = await tool.execute(toLine, execIn(v2))
    expect(again).toMatchObject({ ok: false, code: 'stale' })
    expect(tool.output.presentationMeta(toLine, again)).toEqual({ ok: false, policy: clientPolicy(config), code: 'stale' })
    const next = await tool.execute({ ...toLine, baseVersion: 2, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] }, execIn(v2))
    expect(next).toMatchObject({ ok: true, ui: { version: 3 } })
    // Another conversation's UI is not addressable.
    const foreign = await tool.execute(toLine, execIn(history({ ...dash, id: 'other' })))
    expect(foreign).toMatchObject({ ok: false, code: 'unknown' })
    expect(foreign.errors[0]).toMatch(/no UI "dash" in this conversation; known: other \(v1 "Quarterly sales/)
    expect(await tool.execute(toLine, { callId: 'x' })).toMatchObject({ ok: false, code: 'unavailable' })
    expect(await tool.execute({ ops: [] }, execIn([]))).toMatchObject({ ok: false })
  })

  it('declares an exclusive schema inside the DSH JSON-schema subset', () => {
    expect(tool.name).toBe(PATCH_TOOL)
    expect(tool.isConcurrencySafe()).toBe(false)
    expect(tool.parameters.required).toEqual(['uiId', 'baseVersion', 'ops'])
    expect(JSON.stringify(tool.parameters)).not.toMatch(/\$ref|anyOf|allOf/)
  })
})

describe('ui_render identity', () => {
  it('tells the model the uiId and version it can patch', async () => {
    const value = await createRenderTool(config).execute(structuredClone(DASHBOARD), { callId: 'toolu_1' })
    expect(value.summary).toMatch(/uiId toolu_1, version 1/)
  })
})

describe('computed fields across a patch', () => {
  const CALC = {
    root: 's',
    computed: [{ id: 'pct', expr: 'score' }],
    components: [
      { id: 's', type: 'Stack', children: ['p', 'f'] },
      { id: 'p', type: 'Progress', props: { value: { $computed: 'pct' } } },
      { id: 'f', type: 'Form', props: { fields: [{ name: 'score', label: 'Score', type: 'range', min: 0, max: 100, default: 10, bindKey: 'score' }] } },
    ],
  }

  it('keeps the formulas in the snapshot and in the next version', () => {
    const v1 = snapshotOf('calc', CALC)
    expect(v1.computed).toEqual([{ id: 'pct', expr: 'score' }])
    const r = applyPatch(v1, { uiId: 'calc', baseVersion: 1, ops: [{ op: 'setProps', id: 'p', props: { max: 50 } }] })
    expect(r.ok).toBe(true)
    expect(r.ui.computed).toEqual([{ id: 'pct', expr: 'score' }])
    expect(byId(r.ui).get('p').props).toEqual({ max: 50, value: { $computed: 'pct' } })
    // The replayed history produces the same version.
    const uis = collectUis(history({ id: 'calc', name: RENDER_TOOL, args: CALC },
      { id: 'c1', name: PATCH_TOOL, args: { uiId: 'calc', baseVersion: 1, ops: [{ op: 'setProps', id: 'p', props: { max: 50 } }] } }), TOOLS)
    expect(uis.get('calc').computed).toHaveLength(1)
  })

  it('reports the field keys a patch stopped publishing', () => {
    // A composition block reads `score` from the answer-wide pool.
    const v1 = { ...snapshotOf('cmp#calc', CALC), scope: ['score'] }
    const kept = applyPatch(v1, { uiId: 'cmp#calc', baseVersion: 1, ops: [{ op: 'setProps', id: 'p', props: { max: 50 } }] })
    expect(kept.ok).toBe(true)
    // The form is still there: nothing went stale.
    expect(kept.ui.staleFields).toBeUndefined()
    const removed = applyPatch(v1, { uiId: 'cmp#calc', baseVersion: 1, ops: [{ op: 'removeNode', id: 'f' }] })
    expect(removed.ok).toBe(true)
    // `score` stays in scope (a sibling block may publish it) but the browser is
    // told this version no longer produces it, so its pooled value is stale.
    expect(removed.ui.scope).toEqual(['score'])
    expect(removed.ui.staleFields).toEqual(['score'])
    // Adding a form for the same key back clears the warning.
    const restored = applyPatch({ ...removed.ui, version: 2 }, {
      uiId: 'cmp#calc', baseVersion: 2,
      ops: [{ op: 'insertChild', parent: 's', id: 'f2', nodes: [{ id: 'f2', type: 'Form', props: { fields: [{ name: 'score', label: 'Score', type: 'range', min: 0, max: 100 }] } }] }],
    })
    expect(restored.ok).toBe(true)
    expect(restored.ui.staleFields).toBeUndefined()
  })
})

describe('PTC tool/ptc-dispatch and SessionProjection folding', () => {
  const fullTools = { render: RENDER_TOOL, patch: PATCH_TOOL, compose: COMPOSE_TOOL, config }

  it('folds native tool/call+tool/result and PTC tool/ptc-dispatch while preserving state identity on unrelated events', () => {
    const unit = createUiSessionProjection(fullTools)
    const s0 = unit.init()
    expect(unit.stateSchema.parse(s0)).toBe(s0)
    expect(() => unit.stateSchema.parse(null)).toThrow()
    // Unrelated events return the exact same state reference (Object.is).
    expect(unit.apply(s0, { type: 'turn/start', seq: 1, data: { turn: 1 } })).toBe(s0)
    expect(unit.apply(s0, { type: 'tool/call', seq: 2, data: { callId: 'rc1', name: 'run_code', arguments: '{}' } })).toBe(s0)
    // PTC sub-call for ui_render (arguments already parsed as an object).
    const s1 = unit.apply(s0, {
      type: 'tool/ptc-dispatch',
      seq: 3,
      data: {
        rootCallId: 'rc1',
        parentCallId: 'rc1',
        subCallId: 'rc1:ptc:1',
        name: RENDER_TOOL,
        arguments: DASHBOARD,
        isError: false,
        content: [{ type: 'text', text: 'rendered' }],
        meta: { ok: true },
      },
    })
    expect(s1.uis['rc1:ptc:1'].version).toBe(1)
    // PTC sub-call for ui_patch updating rc1:ptc:1 in place.
    const s2 = unit.apply(s1, {
      type: 'tool/ptc-dispatch',
      seq: 4,
      data: {
        rootCallId: 'rc2',
        parentCallId: 'rc2',
        subCallId: 'rc2:ptc:1',
        name: PATCH_TOOL,
        arguments: { uiId: 'rc1:ptc:1', baseVersion: 1, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'line' } }] },
        isError: false,
        content: [{ type: 'text', text: 'patched' }],
        meta: { ok: true },
      },
    })
    expect(s2.uis['rc1:ptc:1'].version).toBe(2)
    expect(byId(s2.uis['rc1:ptc:1']).get('chart').props.kind).toBe('line')
  })

  it('allows ui_patch to update PTC-created and compacted UIs via the projection handle when deriveMessages() omits them', async () => {
    const events = [
      {
        type: 'tool/ptc-dispatch',
        seq: 10,
        data: {
          rootCallId: 'rc1',
          parentCallId: 'rc1',
          subCallId: 'rc1:ptc:1',
          name: RENDER_TOOL,
          arguments: DASHBOARD,
          isError: false,
          meta: { ok: true },
        },
      },
    ]
    const map = collectUisFromEvents(events, fullTools)
    const state = { pending: {}, uis: Object.fromEntries(map) }
    const patchWithProjection = createPatchTool(config, () => ({ stateOf: () => state }))
    // deriveMessages() is empty (as in PTC or after /compact), yet ui_patch succeeds from the projection.
    const res = await patchWithProjection.execute(
      { uiId: 'rc1:ptc:1', baseVersion: 1, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] },
      { callId: 'rc2:ptc:1', agent: { session: { deriveMessages: () => [] } } },
    )
    expect(res.ok).toBe(true)
    expect(res.ui.version).toBe(2)
    expect(byId(res.ui).get('chart').props.kind).toBe('area')
  })

  it('folds PTC ui_compose sub-calls and patches one catalog block even if deriveMessages throws', async () => {
    const events = [
      {
        type: 'tool/ptc-dispatch',
        seq: 1,
        data: {
          rootCallId: 'rc1',
          parentCallId: 'rc1',
          subCallId: 'rc1:ptc:1',
          name: COMPOSE_TOOL,
          arguments: {
            title: 'PTC Compose',
            blocks: [
              { id: 'intro', type: 'markdown', text: 'Analysis.' },
              { id: 'panel', type: 'catalog', title: 'Panel', root: 'r', components: [{ id: 'r', type: 'Text', props: { text: 'v1' } }] },
            ],
          },
          isError: false,
          meta: { ok: true },
        },
      },
    ]
    const map = collectUisFromEvents(events, fullTools)
    expect(map.get('rc1:ptc:1#panel')?.version).toBe(1)
    const state = { pending: {}, uis: Object.fromEntries(map) }
    const patchWithAsyncProjection = createPatchTool(config, () => Promise.resolve({ stateOf: () => state }))
    const res = await patchWithAsyncProjection.execute(
      { uiId: 'rc1:ptc:1#panel', baseVersion: 1, ops: [{ op: 'setProps', id: 'r', props: { text: 'v2' } }] },
      { callId: 'rc2:ptc:1', agent: { session: { deriveMessages() { throw new Error('compacted') } } } },
    )
    expect(res.ok).toBe(true)
    expect(res.ui.version).toBe(2)
    expect(byId(res.ui).get('r').props.text).toBe('v2')
  })

  it('guards projection state against __proto__ keys and non-append surfaceOp events', () => {
    const unit = createUiSessionProjection(fullTools)
    let state = unit.init()
    const nonAppend = unit.apply(state, {
      type: 'tool/ptc-dispatch',
      surfaceOp: 'replace',
      seq: 1,
      data: {
        subCallId: 'rc1:ptc:1',
        name: RENDER_TOOL,
        arguments: DASHBOARD,
        isError: false,
        meta: { ok: true },
      },
    })
    expect(nonAppend).toBe(state)

    state = unit.apply(state, {
      type: 'tool/ptc-dispatch',
      seq: 2,
      data: {
        subCallId: '__proto__',
        name: RENDER_TOOL,
        arguments: DASHBOARD,
        isError: false,
        meta: { ok: true },
      },
    })
    expect(Object.getPrototypeOf(state.uis)).toBeNull()
    expect(state.uis['__proto__']?.version).toBe(1)
    expect(({}).version).toBeUndefined()
  })

  it('patches lenientValidation-normalized ui_render UIs even when enableCompose is false', async () => {
    const noComposeConfig = resolveConfig({ enableCompose: false, lenientValidation: true })
    const rawLenientArgs = {
      title: 'Lenient card',
      root: 'c',
      components: [{ id: 'c', type: 'Text', text: 'Before patch' }],
    }
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'show card' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'c-no-compose', name: RENDER_TOOL, arguments: JSON.stringify(rawLenientArgs) }] },
      { role: 'tool', toolCallId: 'c-no-compose', content: [{ type: 'text', text: 'UI "Lenient card" is now displayed.' }] },
    ]
    const patchTool = createPatchTool(noComposeConfig)
    const res = await patchTool.execute(
      { uiId: 'c-no-compose', baseVersion: 1, ops: [{ op: 'setProps', id: 'c', props: { text: 'After patch' } }] },
      { callId: 'p-no-compose', agent: { session: { deriveMessages: () => messages } } },
    )
    expect(res.ok).toBe(true)
    expect(res.ui.version).toBe(2)
    expect(byId(res.ui).get('c').props.text).toBe('After patch')

    // Also verify the plugin's registered sessionProjection receives config when enableCompose is false.
    const { apply } = await import('../src/plugin.js')
    const registeredTools = []
    let registeredProjection
    const fakeCtx = {
      tools: { register: t => registeredTools.push(t) },
      commands: { register: () => {} },
      inject: (names, cb) => {
        if (names.includes('sessionProjections')) {
          cb({
            sessionProjections: {
              register: unit => { registeredProjection = unit; return { stateOf: () => undefined } },
            },
            effect: () => {},
          })
        }
      },
    }
    apply(fakeCtx, { enableCompose: false, lenientValidation: true })
    expect(registeredProjection).toBeDefined()
    let projState = registeredProjection.init()
    projState = registeredProjection.apply(projState, {
      type: 'tool/ptc-dispatch',
      seq: 1,
      data: { subCallId: 'ptc-lenient', name: RENDER_TOOL, arguments: rawLenientArgs, isError: false, meta: { ok: true } },
    })
    expect(projState.uis['ptc-lenient']?.version).toBe(1)
  })

  it('exposes stateVersion 2 and forces full cold-restore replay over stale ver: 1 checkpoints', async () => {
    const { Context } = await import('@deepseek-ai/cordis')
    const { SessionProjectionRegistry } = await import('@deepseek-ai/dsh-session-projection')

    const noComposeCfg = resolveConfig({ enableCatalog: true, enableCompose: false, enableWidget: false })
    const unit = createUiSessionProjection({
      render: RENDER_TOOL,
      patch: PATCH_TOOL,
      compose: COMPOSE_TOOL,
      config: noComposeCfg,
    })
    expect(unit.stateVersion).toBe(2)

    const ctx = new Context()
    const registry = new SessionProjectionRegistry(ctx)
    const dispose = registry.register(unit)
    try {
      const events = [
        { type: 'turn/start', seq: 0, data: { turn: 1 } },
        {
          type: 'tool/ptc-dispatch',
          seq: 1,
          data: {
            rootCallId: 'rc1',
            parentCallId: 'rc1',
            subCallId: 'rc1:ptc:1',
            name: COMPOSE_TOOL,
            arguments: {
              title: 'Legacy PTC Compose',
              blocks: [
                { id: 'panel', type: 'catalog', title: 'Panel', root: 'r', components: [{ id: 'r', type: 'Text', props: { text: 'v1' } }] },
                { id: 'w', type: 'widget', title: 'Widget', html: '<p>ok</p>' },
              ],
            },
            isError: false,
            meta: { ok: true },
          },
        },
      ]

      // Simulate a pre-upgrade ver: 1 checkpoint written under enableCompose: false (missing the PTC ui_compose block).
      const staleV1Checkpoint = {
        [unit.key]: {
          ver: 1,
          seq: 1,
          val: { pending: {}, uis: {} },
        },
      }
      // Mismatched ver: 1 pulls restoreFloor all the way back to 0 instead of trusting seq 1.
      expect(registry.restoreFloor(staleV1Checkpoint)).toBe(0)

      const restored = registry.restore(staleV1Checkpoint, events, 0, {}, 0)
      const refreshedRow = restored.checkpoint[unit.key]
      expect(refreshedRow.ver).toBe(2)
      expect(refreshedRow.seq).toBe(1)
      expect(refreshedRow.val.uis['rc1:ptc:1#panel']?.version).toBe(1)

      // Once upgraded to ver: 2, restoreFloor uses the watermark anchor (seq 1) rather than full replay from 0.
      expect(registry.restoreFloor(restored.checkpoint)).toBe(1)

      // Patching the recovered UI succeeds via the restored projection state even when deriveMessages() is empty.
      const patchRes = await createPatchTool(noComposeCfg, () => ({ stateOf: () => refreshedRow.val })).execute(
        { uiId: 'rc1:ptc:1#panel', baseVersion: 1, ops: [{ op: 'setProps', id: 'r', props: { text: 'v2' } }] },
        { callId: 'rc2:ptc:1', agent: { session: { deriveMessages: () => [] } } },
      )
      expect(patchRes.ok).toBe(true)
      expect(patchRes.ui.version).toBe(2)
      expect(byId(patchRes.ui).get('r').props.text).toBe('v2')
    } finally {
      dispose()
    }
  })

  it('skips session.deriveMessages() when projection hits matching, newer, or non-integer baseVersion', async () => {
    const v1 = snapshotOf('dash', DASHBOARD)
    const v2 = applyPatch(v1, toLine).ui
    const state = { pending: {}, uis: { dash: v2 } }
    const patchWithProjection = createPatchTool(config, () => ({ stateOf: () => state }))

    // 1. version === baseVersion: succeeds without calling deriveMessages
    const deriveExact = vi.fn(() => { throw new Error('should not be called') })
    const exactRes = await patchWithProjection.execute(
      { uiId: 'dash', baseVersion: 2, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] },
      { callId: 'p-exact', agent: { session: { deriveMessages: deriveExact } } },
    )
    expect(exactRes.ok).toBe(true)
    expect(exactRes.ui.version).toBe(3)
    expect(deriveExact).not.toHaveBeenCalled()

    // 2. version > baseVersion: triggers stale rejection without calling deriveMessages
    const deriveStale = vi.fn(() => { throw new Error('should not be called') })
    const staleRes = await patchWithProjection.execute(
      { uiId: 'dash', baseVersion: 1, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] },
      { callId: 'p-stale', agent: { session: { deriveMessages: deriveStale } } },
    )
    expect(staleRes).toMatchObject({ ok: false, code: 'stale' })
    expect(staleRes.errors[0]).toMatch(/is at version 2, not 1/)
    expect(deriveStale).not.toHaveBeenCalled()

    // 3. non-integer baseVersion: triggers invalid rejection without calling deriveMessages
    for (const badBaseVersion of [undefined, '2', 1.5]) {
      const deriveInvalid = vi.fn(() => { throw new Error('should not be called') })
      const invalidRes = await patchWithProjection.execute(
        { uiId: 'dash', baseVersion: badBaseVersion, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] },
        { callId: 'p-invalid', agent: { session: { deriveMessages: deriveInvalid } } },
      )
      expect(invalidRes).toMatchObject({ ok: false, code: 'invalid' })
      expect(invalidRes.errors[0]).toMatch(/baseVersion/)
      expect(deriveInvalid).not.toHaveBeenCalled()
    }
  })

  it('falls back to session.deriveMessages() and merges higher versions when projection is absent, throws, misses uiId, or is behind', async () => {
    const v1 = snapshotOf('dash', DASHBOARD)
    const histV1 = history(dash)
    const histV2 = history(dash, { id: 'p1', name: PATCH_TOOL, args: toLine })

    // 1. getProjection absent
    const deriveAbsent = vi.fn(() => histV1)
    const absentRes = await createPatchTool(config).execute(
      toLine,
      { callId: 'p-absent', agent: { session: { deriveMessages: deriveAbsent } } },
    )
    expect(absentRes.ok).toBe(true)
    expect(absentRes.ui.version).toBe(2)
    expect(deriveAbsent).toHaveBeenCalledTimes(1)

    // 2. getProjection throws / stateOf throws
    const deriveThrowProj = vi.fn(() => histV1)
    const throwProjRes = await createPatchTool(config, () => { throw new Error('projection unavailable') }).execute(
      toLine,
      { callId: 'p-throw-proj', agent: { session: { deriveMessages: deriveThrowProj } } },
    )
    expect(throwProjRes.ok).toBe(true)
    expect(deriveThrowProj).toHaveBeenCalledTimes(1)

    const deriveThrowState = vi.fn(() => histV1)
    const throwStateRes = await createPatchTool(config, () => ({ stateOf() { throw new Error('stateOf failed') } })).execute(
      toLine,
      { callId: 'p-throw-state', agent: { session: { deriveMessages: deriveThrowState } } },
    )
    expect(throwStateRes.ok).toBe(true)
    expect(deriveThrowState).toHaveBeenCalledTimes(1)

    // 3. projected misses target uiId -> falls back to deriveMessages (found in history)
    const otherUi = snapshotOf('other', DASHBOARD)
    const deriveMiss = vi.fn(() => histV1)
    const missFoundRes = await createPatchTool(config, () => ({ stateOf: () => ({ pending: {}, uis: { other: otherUi } }) })).execute(
      toLine,
      { callId: 'p-miss-found', agent: { session: { deriveMessages: deriveMiss } } },
    )
    expect(missFoundRes.ok).toBe(true)
    expect(missFoundRes.ui.version).toBe(2)
    expect(deriveMiss).toHaveBeenCalledTimes(1)

    // 3b. projected misses target uiId and history also misses it -> unknown error merges known UIs (up to 5)
    const deriveUnknown = vi.fn(() => histV1)
    const unknownRes = await createPatchTool(config, () => ({ stateOf: () => ({ pending: {}, uis: { other: otherUi } }) })).execute(
      { uiId: 'nonexistent', baseVersion: 1, ops: toLine.ops },
      { callId: 'p-unknown', agent: { session: { deriveMessages: deriveUnknown } } },
    )
    expect(unknownRes).toMatchObject({ ok: false, code: 'unknown' })
    expect(unknownRes.errors[0]).toMatch(/dash \(v1/)
    expect(unknownRes.errors[0]).toMatch(/other \(v1/)
    expect(deriveUnknown).toHaveBeenCalledTimes(1)

    // 4. projected has lower version (< baseVersion) -> falls back to deriveMessages and keeps higher version
    const deriveBehind = vi.fn(() => histV2)
    const behindRes = await createPatchTool(config, () => ({ stateOf: () => ({ pending: {}, uis: { dash: v1 } }) })).execute(
      { uiId: 'dash', baseVersion: 2, ops: [{ op: 'setProps', id: 'chart', props: { kind: 'area' } }] },
      { callId: 'p-behind', agent: { session: { deriveMessages: deriveBehind } } },
    )
    expect(behindRes.ok).toBe(true)
    expect(behindRes.ui.version).toBe(3)
    expect(byId(behindRes.ui).get('chart').props.kind).toBe('area')
    expect(deriveBehind).toHaveBeenCalledTimes(1)
  })
})
