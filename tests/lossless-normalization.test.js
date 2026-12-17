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
import { CATALOG_API_VERSION, registerCatalogExtension } from '../src/catalog/extensions.js'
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

  it.each([
    '9,007,199,254,740,993',
    '9007199254740992',
    '-9,007,199,254,740,993',
    '9,007,199,254,740,992.0',
    '9,007,199,254,740,993.5',
    '0.1234567890123456789',
    '1.0000000000000000001',
  ])('rejects unsafe integers and over-precision decimals (%j) without silent rounding', (bad) => {
    const progRes = validateTree(tree([
      { id: 'root', type: 'Progress', props: { value: bad } },
    ]), { lenient: true })
    expect(progRes.ok).toBe(false)
    expect(progRes.errors.join('\n')).toMatch(/expected finite number/)

    const chartRes = validateTree(tree([
      { id: 'root', type: 'Chart', props: { kind: 'bar', labels: ['A'], series: [{ name: 'S', values: [bad] }] } },
    ]), { lenient: true })
    expect(chartRes.ok).toBe(false)
  })

  it('accepts MAX_SAFE_INTEGER and exact-roundtrip small decimals in lenient mode', () => {
    const payload = tree([
      { id: 'root', type: 'Stack', children: ['p1', 'p2'] },
      { id: 'p1', type: 'Progress', props: { value: '9,007,199,254,740,991' } },
      { id: 'p2', type: 'Progress', props: { value: '0.0000001' } },
    ])
    const res = validateTree(payload, { lenient: true })
    expect(res.ok).toBe(true)
    expect(payload.components[1].props.value).toBe(Number.MAX_SAFE_INTEGER)
    expect(payload.components[2].props.value).toBe(0.0000001)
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

describe('Route A PR-1: compatibility with existing catalog contracts, extensions, and frozen inputs', () => {
  it('accepts flat CodeDiff and JsonView with large payloads in lenient mode and collectUis replay', () => {
    const flatCodeDiffBefore = tree([
      { id: 'd', type: 'CodeDiff', files: [{ path: 'a.js', before: 'x'.repeat(33_000), after: 'y' }] },
    ], 'd')
    expect(validateTree(structuredClone(flatCodeDiffBefore), { lenient: true }).ok).toBe(true)

    const flatCodeDiffPatch = tree([
      { id: 'd', type: 'CodeDiff', files: [{ path: 'a.js', patch: 'x'.repeat(50_000) }] },
    ], 'd')
    expect(validateTree(structuredClone(flatCodeDiffPatch), { lenient: true }).ok).toBe(true)

    // Replay through collectUis() (deriveMessages path without meta.normalized)
    const messages = [
      {
        role: 'assistant',
        content: [{ type: 'tool-call', id: 'call-flat-diff', name: RENDER_TOOL, arguments: JSON.stringify(flatCodeDiffPatch) }],
      },
      {
        role: 'tool',
        toolCallId: 'call-flat-diff',
        isError: false,
        content: [{ type: 'text', text: 'Rendered UI (1 component).' }],
      },
    ]
    const replayed = collectUis(messages, { render: RENDER_TOOL, patch: PATCH_TOOL })
    expect(replayed.size).toBe(1)
    expect(replayed.get('call-flat-diff')?.components[0].props.files[0].patch.length).toBe(50_000)

    const flatJsonString = tree([
      { id: 'j', type: 'JsonView', data: 'x'.repeat(50_000) },
    ], 'j')
    expect(validateTree(structuredClone(flatJsonString), { lenient: true }).ok).toBe(true)

    const flatJsonObj = tree([
      { id: 'j', type: 'JsonView', data: { raw: 'x'.repeat(50_000) } },
    ], 'j')
    expect(validateTree(structuredClone(flatJsonObj), { lenient: true }).ok).toBe(true)
  })

  it('accepts direct validateProps calls for CodeDiff and JsonView with custom non-props paths', () => {
    expect(validateProps('CodeDiff', { files: [{ path: 'a.js', patch: 'x'.repeat(50_000) }] }, 'custom')).toEqual([])
    expect(validateProps('JsonView', { data: 'x'.repeat(33_000) }, 'details')).toEqual([])
  })

  it('accepts long strings allowed by existing Table.rows and registered catalog extension maxLength', () => {
    const longTable = tree([
      { id: 'root', type: 'Table', props: { columns: ['Col'], rows: [['x'.repeat(33_000)]] } },
    ])
    expect(validateTree(longTable).ok).toBe(true)
    expect(validateTree(longTable, { lenient: true }).ok).toBe(true)

    const ext = registerCatalogExtension({
      apiVersion: CATALOG_API_VERSION,
      namespace: 'pr1.longstr',
      version: '1.0.0',
      components: [
        {
          name: 'BigText',
          description: 'Test extension allowing 40k string',
          propsSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['body'],
            properties: {
              body: { type: 'string', maxLength: 40_000 },
            },
          },
        },
      ],
    })
    try {
      const okTree = tree([
        { id: 'root', type: 'pr1.longstr/BigText', componentVersion: '1.0.0', props: { body: 'x'.repeat(33_000) } },
      ])
      expect(validateTree(okTree).ok).toBe(true)
      expect(validateTree(okTree, { lenient: true }).ok).toBe(true)
      expect(validateProps('pr1.longstr/BigText', { body: 'x'.repeat(33_000) }, 'custom')).toEqual([])

      const tooLongTree = tree([
        { id: 'root', type: 'pr1.longstr/BigText', componentVersion: '1.0.0', props: { body: 'x'.repeat(40_001) } },
      ])
      expect(validateTree(tooLongTree).ok).toBe(false)
    } finally {
      ext.dispose()
    }
  })

  it('rejects frozen objects and arrays in direct validateProps(..., { lenient: true }) without false-positive normalization', () => {
    // 1. Frozen Progress.props with numeric string (union slot)
    const frozenProgress = Object.freeze({ value: '12' })
    const w1 = []
    let n1 = false
    const e1 = validateProps('Progress', frozenProgress, 'props', { lenient: true, warnings: w1, onNormalized: () => { n1 = true } })
    expect(e1.length).toBeGreaterThan(0)
    expect(n1).toBe(false)
    expect(w1).toEqual([])
    expect(frozenProgress.value).toBe('12')

    // 2. Frozen Chart.props with case-insensitive enum
    const frozenChart = Object.freeze({ kind: 'BAR', labels: ['A'], series: [{ name: 'S', values: [1] }] })
    const w2 = []
    let n2 = false
    const e2 = validateProps('Chart', frozenChart, 'props', { lenient: true, warnings: w2, onNormalized: () => { n2 = true } })
    expect(e2.length).toBeGreaterThan(0)
    expect(n2).toBe(false)
    expect(w2).toEqual([])
    expect(frozenChart.kind).toBe('BAR')

    // 3. Nested frozen array inside Chart.props.series[0].values
    const frozenValues = Object.freeze(['42'])
    const nestedFrozen = { kind: 'line', labels: ['A'], series: [{ name: 'S', values: frozenValues }] }
    const w3 = []
    let n3 = false
    const e3 = validateProps('Chart', nestedFrozen, 'props', { lenient: true, warnings: w3, onNormalized: () => { n3 = true } })
    expect(e3.length).toBeGreaterThan(0)
    expect(n3).toBe(false)
    expect(w3).toEqual([])
    expect(frozenValues[0]).toBe('42')

    // 4. validateTree still succeeds on frozen inputs because it clones before normalization
    const frozenTree = Object.freeze({
      root: 'root',
      components: Object.freeze([
        Object.freeze({ id: 'root', type: 'Progress', props: frozenProgress }),
      ]),
    })
    const treeRes = validateTree(frozenTree, { lenient: true })
    expect(treeRes.ok).toBe(true)
    expect(treeRes.normalized).toBe(true)
    expect(treeRes.components[0].props.value).toBe(12)
  })
})
