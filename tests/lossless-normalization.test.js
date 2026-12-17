/**
 * Route A PR-1: Lossless-only server normalization & deep security regression tests.
 * Covers RFC docs/rfc-a2ui-route-a-roadmap.md §3.3 and §4 (PR-1):
 * 1. Case-insensitive enum matching (unique match only; strict mode unchanged).
 * 2. Pure numeric & standard thousands-grouped integer/decimal string conversion.
 * 3. Strict rejection of currency/unit symbols, malformed grouping, and non-finite strings.
 * 4. Single whitelist source of truth (`HARMLESS_NOTES` / `DECORATIVE_PROPS`, e.g. `Chart.series[].note`).
 * 5. Zero lossy drop (`Form.localOnly: 1`, `Form.prompt`, `Choice.multiple`/`minSelect`, `Plot.props.params`).
 * 6. Deep recursive security check first (`__proto__`/`constructor`/`prototype` & 50,000-char `label` in `Plot.props.params`).
 * 7. Replay & portable projection consistency (`collectUis` / `collectUisFromEvents` never resurrect refused calls).
 */
import { describe, expect, it } from 'vitest'
import { validateProps, validateTree } from '../src/catalog/catalog.js'
import { collectUis, collectUisFromEvents } from '../src/catalog/patch.js'
import { projectNativeUiEvents } from '../src/portable/artifacts.js'
import { createRenderTool, RENDER_TOOL } from '../src/tools/render.js'
import { PATCH_TOOL } from '../src/tools/patch.js'
import { resolveConfig } from '../src/config.js'

const tree = (components, root = 'root') => ({ root, components })

describe('Route A PR-1: case-insensitive enum normalization', () => {
  it('normalizes case-insensitive (and whitespace-padded) enum values in lenient mode across top-level, nested objects, and arrays', () => {
    const payload = tree([
      {
        id: 'root',
        type: 'Stack',
        props: { direction: 'HORIZONTAL', align: ' Center ' },
        children: ['ch', 'tbl', 'st', 'fm'],
      },
      {
        id: 'ch',
        type: 'Chart',
        props: {
          kind: 'BAR',
          labels: ['Q1', 'Q2'],
          series: [{ name: 'Sales', values: [10, 20] }],
        },
      },
      {
        id: 'tbl',
        type: 'Table',
        props: {
          columns: ['Name', 'Amount', 'Active'],
          columnTypes: ['TEXT', ' Number ', 'BOOLEAN'],
          rows: [['A', 1, true]],
        },
      },
      {
        id: 'st',
        type: 'Steps',
        props: {
          items: [
            { title: 'Build', status: 'DONE' },
            { title: 'Deploy', status: ' Active ' },
          ],
        },
      },
      {
        id: 'fm',
        type: 'Form',
        props: {
          sessionTarget: 'NEW',
          prompt: 'Run analysis with selected inputs',
          fields: [{ name: 'qty', label: 'Qty', type: 'NUMBER' }],
        },
      },
    ])

    // Strict mode rejects non-canonical casing.
    expect(validateTree(structuredClone(payload)).ok).toBe(false)

    // Lenient mode normalizes to canonical casing and passes strict re-validation.
    const res = validateTree(payload, { lenient: true })
    expect(res.ok).toBe(true)
    expect(res.normalized).toBe(true)
    expect(res.warnings.length).toBeGreaterThanOrEqual(8)

    const byId = new Map(payload.components.map(n => [n.id, n]))
    expect(byId.get('root').props.direction).toBe('horizontal')
    expect(byId.get('root').props.align).toBe('center')
    expect(byId.get('ch').props.kind).toBe('bar')
    expect(byId.get('tbl').props.columnTypes).toEqual(['text', 'number', 'boolean'])
    expect(byId.get('st').props.items.map(x => x.status)).toEqual(['done', 'active'])
    expect(byId.get('fm').props.sessionTarget).toBe('new')
    expect(byId.get('fm').props.fields[0].type).toBe('number')

    // Re-validating normalized payload in strict mode succeeds cleanly.
    expect(validateTree(payload).ok).toBe(true)
  })

  it('rejects invalid or blank enum values even in lenient mode', () => {
    for (const bad of ['scatter', 'BAR_CHART', '', '   ', 123, null]) {
      const res = validateTree(tree([
        {
          id: 'root',
          type: 'Chart',
          props: { kind: bad, labels: ['Q1'], series: [{ name: 'S', values: [1] }] },
        },
      ]), { lenient: true })
      expect(res.ok).toBe(false)
      expect(res.errors.join('\n')).toMatch(/kind: expected one of/)
    }
  })
})

describe('Route A PR-1: lossless pure-numeric & thousands-grouped string conversion', () => {
  it('converts pure numeric and standard thousands-grouped integer/decimal strings in lenient mode', () => {
    const payload = tree([
      { id: 'root', type: 'Grid', props: { columns: '2', gap: ' 16 ' }, children: ['prog', 'ch', 'pl', 'tbl'] },
      { id: 'prog', type: 'Progress', props: { value: '1,200.50', max: '2,000' } },
      {
        id: 'ch',
        type: 'Chart',
        props: {
          kind: 'line',
          labels: ['A', 'B', 'C', 'D'],
          series: [{ name: 'Net', values: ['42', '-0.5', '1,200', '-3,450.25'] }],
          height: '320',
        },
      },
      {
        id: 'pl',
        type: 'Plot',
        props: {
          xMin: '-10',
          xMax: '+10.5',
          functions: [{ expr: 'a*x' }],
          params: [{ name: 'a', min: '-1,000', max: '1,000.50', step: '0.25', value: '-0' }],
        },
      },
      {
        id: 'tbl',
        type: 'Table',
        props: {
          columns: ['Item'],
          rows: [['Row 1']],
          pageSize: '25',
        },
      },
    ])

    // Strict mode rejects numeric strings.
    expect(validateTree(structuredClone(payload)).ok).toBe(false)

    const res = validateTree(payload, { lenient: true })
    expect(res.ok).toBe(true)
    expect(res.normalized).toBe(true)

    const byId = new Map(payload.components.map(n => [n.id, n]))
    expect(byId.get('root').props.columns).toBe(2)
    expect(byId.get('root').props.gap).toBe(16)
    expect(byId.get('prog').props.value).toBe(1200.5)
    expect(byId.get('prog').props.max).toBe(2000)
    expect(byId.get('ch').props.series[0].values).toEqual([42, -0.5, 1200, -3450.25])
    expect(byId.get('ch').props.height).toBe(320)
    expect(byId.get('pl').props.xMin).toBe(-10)
    expect(byId.get('pl').props.xMax).toBe(10.5)
    expect(byId.get('pl').props.params[0]).toMatchObject({ min: -1000, max: 1000.5, step: 0.25, value: 0 })
    expect(Object.is(byId.get('pl').props.params[0].value, 0)).toBe(true)
    expect(byId.get('tbl').props.pageSize).toBe(25)

    // Strict re-validation passes on the normalized tree.
    expect(validateTree(payload).ok).toBe(true)
  })

  it.each([
    '$1,200.50',
    '€1,200.50',
    '¥100',
    '£50.00',
    '100%',
    '120px',
    'USD 100',
    '1,23',
    '1,,000',
    '0,000',
    '1234,567',
    ',100',
    '1,000,',
    '1,000.',
    '.5',
    '',
    '   ',
    'NaN',
    'Infinity',
    '-Infinity',
    '1e309',
    '1e5',
    '0x10',
    '1_000',
    '9'.repeat(400),
  ])('strictly rejects currency/unit, malformed grouping, or non-finite string %j even in lenient mode', (bad) => {
    const res = validateTree(tree([
      { id: 'root', type: 'Progress', props: { value: bad, max: 5000 } },
    ]), { lenient: true })
    expect(res.ok).toBe(false)
    expect(res.errors.join('\n')).toMatch(/expected finite number/)

    const chartRes = validateTree(tree([
      { id: 'root', type: 'Chart', props: { kind: 'bar', labels: ['A'], series: [{ name: 'S', values: [bad] }] } },
    ]), { lenient: true })
    expect(chartRes.ok).toBe(false)
  })

  it('still enforces min/max and integer semantics after numeric string conversion', () => {
    // Grid.columns max is 6
    const oob = validateTree(tree([
      { id: 'root', type: 'Grid', props: { columns: '10' } },
    ]), { lenient: true })
    expect(oob.ok).toBe(false)
    expect(oob.errors.join('\n')).toMatch(/must be <= 6/)

    // Table.pageSize must be integer
    const nonInt = validateTree(tree([
      { id: 'root', type: 'Table', props: { columns: ['A'], rows: [['x']], pageSize: '10.5' } },
    ]), { lenient: true })
    expect(nonInt.ok).toBe(false)
    expect(nonInt.errors.join('\n')).toMatch(/pageSize: expected integer/)
  })
})

describe('Route A PR-1: hard boundaries & regression protection', () => {
  it('preserves Chart.series[].note via existing HARMLESS_NOTES whitelist in both strict and lenient modes', () => {
    const makePayload = () => tree([
      {
        id: 'root',
        type: 'Chart',
        props: {
          kind: 'bar',
          labels: ['Q1', 'Q2'],
          series: [
            { name: 'Revenue', values: [100, 140], note: 'Unaudited preliminary figures' },
          ],
        },
      },
    ])

    const strictRes = validateTree(makePayload())
    expect(strictRes.ok).toBe(true)
    expect(strictRes.warnings.join('\n')).toMatch(/ignored note field "note"/)

    const lenientPayload = makePayload()
    const lenientRes = validateTree(lenientPayload, { lenient: true })
    expect(lenientRes.ok).toBe(true)
    expect(lenientPayload.components[0].props.series).toHaveLength(1)
    expect(lenientPayload.components[0].props.series[0].values).toEqual([100, 140])
  })

  it('never silently drops Form.localOnly: 1 or invalid interactive props (zero lossy drop)', () => {
    const localOnlyNum = validateTree(tree([
      {
        id: 'root',
        type: 'Form',
        props: {
          localOnly: 1,
          fields: [{ name: 'amount', label: 'Amount', type: 'number' }],
        },
      },
    ]), { lenient: true })
    expect(localOnlyNum.ok).toBe(false)
    expect(localOnlyNum.errors.join('\n')).toMatch(/localOnly: expected boolean, got number/)

    const badPrompt = validateTree(tree([
      {
        id: 'root',
        type: 'Form',
        props: {
          prompt: 42,
          fields: [{ name: 'amount', label: 'Amount', type: 'number' }],
        },
      },
    ]), { lenient: true })
    expect(badPrompt.ok).toBe(false)
    expect(badPrompt.errors.join('\n')).toMatch(/prompt: expected string, got number/)

    const badChoice = validateTree(tree([
      {
        id: 'root',
        type: 'Choice',
        props: {
          question: 'Pick',
          multiple: 'true',
          minSelect: 2,
          options: [
            { id: 'a', label: 'A', prompt: 'A' },
            { id: 'b', label: 'B', prompt: 'B' },
          ],
        },
      },
    ]), { lenient: true })
    expect(badChoice.ok).toBe(false)
    expect(badChoice.errors.join('\n')).toMatch(/multiple: expected boolean/)
  })

  it('rejects nested prototype keys and 50,000-character label inside Plot.props.params BEFORE normalization', () => {
    const protoPayload = JSON.parse(JSON.stringify(tree([
      {
        id: 'root',
        type: 'Plot',
        props: {
          functions: [{ expr: 'a * x' }],
          params: [{ name: 'a', min: 0, max: 10, value: 5 }],
        },
      },
    ])))
    Object.defineProperty(protoPayload.components[0].props.params[0], '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
      writable: true,
    })

    for (const opts of [undefined, { lenient: true }]) {
      const res = validateTree(protoPayload, opts)
      expect(res.ok).toBe(false)
      expect(res.errors.join('\n')).toMatch(/params\[0\]\.__proto__/)
      expect(({}).polluted).toBeUndefined()
    }

    for (const forbiddenKey of ['constructor', 'prototype']) {
      const nested = tree([
        {
          id: 'root',
          type: 'Plot',
          props: {
            functions: [{ expr: 'a * x' }],
            params: [{ name: 'a', min: 0, max: 10, value: 5, [forbiddenKey]: { x: 1 } }],
          },
        },
      ])
      expect(validateTree(nested, { lenient: true }).ok).toBe(false)
    }

    const hugeLabel = 'L'.repeat(50_000)
    const hugeLabelTree = tree([
      {
        id: 'root',
        type: 'Plot',
        props: {
          functions: [{ expr: 'a * x' }],
          params: [{ name: 'a', label: hugeLabel, min: 0, max: 10, value: 5 }],
        },
      },
    ])
    expect(validateTree(hugeLabelTree).ok).toBe(false)
    expect(validateTree(hugeLabelTree, { lenient: true }).ok).toBe(false)
    expect(validateProps('Plot', hugeLabelTree.components[0].props, 'props', { lenient: true }).length).toBeGreaterThan(0)
  })

  it('does not rename required prop aliases like Text.content -> Text.text', () => {
    const res = validateTree(tree([
      { id: 'root', type: 'Text', props: { content: 'hello' } },
    ]), { lenient: true })
    expect(res.ok).toBe(false)
    expect(res.errors.join('\n')).toMatch(/text: required/)
  })

  it('never resurrects historically refused ui_render calls in collectUis / collectUisFromEvents and matches projectNativeUiEvents', async () => {
    // A historical payload that would NOW pass lenient validation (`kind: "BAR"`, `values: ["1,200.50"]`),
    // but was refused at execution time (`UI not rendered:` / `meta.ok === false`).
    const historicalArgs = tree([
      {
        id: 'root',
        type: 'Chart',
        props: { kind: 'BAR', labels: ['Q1'], series: [{ name: 'Rev', values: ['1,200.50'] }] },
      },
    ])

    // 1. Session.deriveMessages() replay (`collectUis`)
    const messages = [
      {
        role: 'assistant',
        content: [{ type: 'tool-call', id: 'call-refused', name: RENDER_TOOL, arguments: JSON.stringify(historicalArgs) }],
      },
      {
        role: 'tool',
        toolCallId: 'call-refused',
        isError: false,
        content: [{ type: 'text', text: 'UI not rendered: 2 problem(s). Fix them and call ui_render again.' }],
      },
    ]
    const fromMessages = collectUis(messages, { render: RENDER_TOOL, patch: PATCH_TOOL })
    expect(fromMessages.size).toBe(0)

    // 2. Native SessionEvent replay (`collectUisFromEvents` vs `projectNativeUiEvents`)
    const refusedEvents = [
      {
        seq: 1,
        type: 'tool/call',
        data: { callId: 'call-refused', name: RENDER_TOOL, arguments: JSON.stringify(historicalArgs), turn: 1 },
      },
      {
        seq: 2,
        type: 'tool/result',
        data: {
          callId: 'call-refused',
          meta: { ok: false },
          message: {
            source: { callId: 'call-refused' },
            isError: false,
            content: [{ type: 'text', text: 'UI not rendered: 2 problem(s). Fix them and call ui_render again.' }],
          },
        },
      },
    ]
    const fromEvents = collectUisFromEvents(refusedEvents, { render: RENDER_TOOL, patch: PATCH_TOOL })
    const projectedRefused = projectNativeUiEvents(refusedEvents, { hostId: 'h1', sessionId: 's1' })
    expect(fromEvents.size).toBe(0)
    expect(projectedRefused).toEqual([])

    // 3. Accepted lenient render emits meta.normalized and stays 100% consistent across collectUisFromEvents and projectNativeUiEvents.
    const renderTool = createRenderTool(resolveConfig({ lenientValidation: true }))
    const execVal = await renderTool.execute(structuredClone(historicalArgs), { callId: 'call-accepted' })
    expect(execVal.ok).toBe(true)
    expect(execVal.normalized).toBeDefined()
    const meta = renderTool.output.presentationMeta(historicalArgs, execVal)
    expect(meta.ok).toBe(true)

    const acceptedEvents = [
      {
        seq: 10,
        type: 'tool/call',
        data: { callId: 'call-accepted', name: RENDER_TOOL, arguments: JSON.stringify(historicalArgs), turn: 2 },
      },
      {
        seq: 11,
        type: 'tool/result',
        data: {
          callId: 'call-accepted',
          meta,
          message: {
            source: { callId: 'call-accepted' },
            isError: false,
            content: renderTool.output.render(historicalArgs, execVal),
          },
        },
      },
    ]
    const acceptedFromEvents = collectUisFromEvents(acceptedEvents, { render: RENDER_TOOL, patch: PATCH_TOOL })
    const projectedAccepted = projectNativeUiEvents(acceptedEvents, { hostId: 'h1', sessionId: 's1' })
    expect(acceptedFromEvents.size).toBe(1)
    expect(projectedAccepted).toHaveLength(1)
    expect(acceptedFromEvents.get('call-accepted')?.components[0].props.kind).toBe('bar')
    expect(acceptedFromEvents.get('call-accepted')?.components[0].props.series[0].values).toEqual([1200.5])
    expect(projectedAccepted[0].definition.components[0].props.kind).toBe('bar')
    expect(projectedAccepted[0].definition.components[0].props.series[0].values).toEqual([1200.5])
  })
})
