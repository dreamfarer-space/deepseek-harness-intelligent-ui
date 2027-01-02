/**
 * Protocol Fuzzing (1,000+ malformed/truncated/OOB/cyclic payloads),
 * DoS protection (`expr.js` < 20ms), data/precision/timezone/antimeridian
 * property tests, and RFC 4180 + UTF-8 BOM + formula-neutralized CSV roundtrip.
 */
import { describe, expect, it } from 'vitest'
import { validateTree, LIMITS } from '../src/catalog/catalog.js'
import { applyPatch, snapshotOf } from '../src/catalog/patch.js'
import { validateComposition } from '../src/compose/compose.js'
import { validateWidget } from '../src/tools/widget.js'
import { compileExpression, checkExpression, clearExpressionCache } from '../src/catalog/expr.js'
import { evaluateComputed, resolveComputedProps } from '../src/catalog/computed.js'
import { projectNativeUiEvents } from '../src/portable/artifacts.js'
import { resolveConfig } from '../src/config.js'
import { scanPartialObject, parseArgs } from '../client-src/stream/partial-json.ts'
import { processPartialHtml } from '../client-src/widget/partial-html.ts'
import { toCsv } from '../client-src/catalog/export.ts'
import { compareTyped, inferTypes, parseDate } from '../client-src/catalog/Table.tsx'
import { project } from '../client-src/catalog/GeoMap.tsx'

/** Deterministic PRNG (Mulberry32) so fuzz runs are 100% reproducible across OSes. */
function makeRng(seed = 0x517cc1b7) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Minimal RFC 4180 CSV parser (stripping leading UTF-8 BOM) for roundtrip property verification. */
function parseRfc4180Csv(raw) {
  expect(raw.charCodeAt(0)).toBe(0xfeff)
  const text = raw.slice(1)
  const rows = []
  let row = []
  let cell = ''
  let i = 0
  let inQuotes = false
  while (i < text.length) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue }
        inQuotes = false
        i++
        continue
      }
      cell += ch
      i++
    } else {
      if (ch === '"' && cell === '') { inQuotes = true; i++; continue }
      if (ch === ',') { row.push(cell); cell = ''; i++; continue }
      if (ch === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i += 2; continue }
      if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue }
      cell += ch
      i++
    }
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row) }
  return rows
}

describe('protocol fuzzing (1,000+ malformed, truncated, OOB & cyclic payloads)', () => {
  const config = resolveConfig({})
  const baseSnap = snapshotOf('fuzz-ui', {
    root: 'r',
    components: [
      { id: 'r', type: 'Stack', children: ['t', 'c'] },
      { id: 't', type: 'Text', props: { text: 'hello' } },
      { id: 'c', type: 'Chart', props: { kind: 'bar', labels: ['Q1'], series: [{ name: 'A', values: [1] }] } },
    ],
  })

  it('handles 1,200 generated malformed/OOB/truncated/prototype/cyclic payloads with 0 uncaught crashes', () => {
    const rand = makeRng(20261212)
    const types = ['Card', 'Stack', 'Grid', 'Tabs', 'Table', 'Chart', 'Scatter', 'Heatmap', 'Map', 'Image', 'Gallery', 'Video', 'Plot', 'Choice', 'Form', 'JsonView', 'CodeDiff', 'FileTree', '__proto__', 'constructor', 'UnknownType', null, 123]
    const hostileKeys = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'children', 'props', 'id', 'type', '$computed']
    const badValues = [null, undefined, NaN, Infinity, -Infinity, '', 'x'.repeat(2500), -999999, 1e309, [], {}, true, false, 'javascript:alert(1)', 'http://user:pass@evil.test/x', '<script>alert(1)</script>']
    const pick = arr => arr[Math.floor(rand() * arr.length)]

    let tested = 0
    let crashes = 0
    const beforeProtoKeys = Object.keys(Object.prototype)

    // 1. 400 malformed validateTree payloads (including cyclic graphs, OOB coordinates, bad types, __proto__)
    for (let i = 0; i < 400; i++) {
      tested++
      try {
        const mode = i % 8
        let payload
        if (mode === 0) payload = pick(badValues)
        else if (mode === 1) {
          // Cycle in component children
          payload = {
            root: 'a',
            components: [
              { id: 'a', type: 'Card', children: ['b'] },
              { id: 'b', type: 'Stack', children: ['a'] },
            ],
          }
        } else if (mode === 2) {
          // Hostile JSON.parse __proto__ props
          payload = JSON.parse(`{"root":"n","components":[{"id":"n","type":"Text","props":{"text":"ok","__proto__":{"polluted":true}}}]}`)
        } else if (mode === 3) {
          // Out-of-bounds Map / Chart / Heatmap / Form
          payload = {
            root: 'm',
            components: [{
              id: 'm',
              type: pick(['Map', 'Chart', 'Heatmap', 'Scatter', 'Plot', 'Image', 'Video', 'Choice']),
              props: {
                lat: pick(badValues), lon: pick(badValues),
                markers: [{ id: 'x', lat: pick([91, -91, NaN, 'north']), lon: pick([181, -181, Infinity]), label: 'bad' }],
                labels: [pick(badValues)],
                series: [{ name: 's', values: [pick(badValues), 1, 2] }],
                src: pick(badValues), alt: pick(badValues),
                options: [{ id: '1', label: '  ', prompt: '' }],
              },
            }],
          }
        } else if (mode === 4) {
          // Deeply nested JsonView exceeding depth limit
          let deep = { leaf: 1 }
          for (let d = 0; d < LIMITS.jsonDepth + 5; d++) deep = { child: deep }
          payload = { root: 'j', components: [{ id: 'j', type: 'JsonView', props: { data: deep } }] }
        } else if (mode === 5) {
          // Cyclic JS object (non-JSON-serializable) passed directly into JsonView
          const cyc = { a: 1 }
          cyc.self = cyc
          payload = { root: 'j', components: [{ id: 'j', type: 'JsonView', props: { data: cyc } }] }
        } else {
          // Random fuzzed node tree
          const count = Math.floor(rand() * 5)
          const components = Array.from({ length: count }, (_, idx) => {
            const p = {}
            p[pick(hostileKeys)] = pick(badValues)
            return { id: idx === 0 ? 'r' : `n${idx}`, type: pick(types), props: p, children: rand() > 0.5 ? ['r', `n${idx + 1}`, pick(badValues)] : undefined }
          })
          payload = { root: pick(['r', '', null, 'missing']), components, computed: rand() > 0.5 ? [{ id: pick(hostileKeys), expr: pick(['1/0', 'a+b', '((((1))))', '']) }] : undefined }
        }
        const res = validateTree(payload)
        expect(typeof res.ok).toBe('boolean')
      } catch {
        crashes++
      }
    }

    // 2. 250 malformed applyPatch payloads
    for (let i = 0; i < 250; i++) {
      tested++
      try {
        const op = pick(['setProps', 'replaceNode', 'insertChild', 'removeNode', 'unknown', null, '__proto__'])
        const patch = i % 5 === 0
          ? pick(badValues)
          : {
              uiId: 'fuzz-ui',
              baseVersion: pick([1, 0, 2, -1, '1', NaN, null]),
              ops: i % 4 === 0 ? pick(badValues) : [{
                op,
                id: pick(['r', 't', 'c', 'missing', '', null]),
                parent: pick(['r', 't', 'missing', null]),
                index: pick([-1, 0, 1, 999, 1.5, NaN]),
                props: pick([{ text: 'ok' }, { children: ['t'] }, null, [], JSON.parse('{"__proto__":{"p":1}}')]),
                unset: pick([['text'], ['__proto__'], 'not-array', [123]]),
                node: pick([{ type: 'Text', props: { text: 'x' } }, { id: 'wrong', type: 'Text' }, null]),
              }],
            }
        const res = applyPatch(baseSnap, patch)
        expect(typeof res.ok).toBe('boolean')
      } catch {
        crashes++
      }
    }

    // 3. 200 malformed validateComposition & validateWidget payloads
    for (let i = 0; i < 200; i++) {
      tested++
      try {
        if (i % 2 === 0) {
          const comp = i % 6 === 0
            ? pick(badValues)
            : { blocks: [{ id: pick(['b1', '', '__proto__', null]), type: pick(['markdown', 'catalog', 'widget', 'bad']), text: pick(badValues), html: pick(badValues), root: 'r', components: [] }] }
          const res = validateComposition(comp, config)
          expect(typeof res.ok).toBe('boolean')
        } else {
          const w = i % 6 === 1
            ? pick(badValues)
            : { title: pick(badValues), html: pick(badValues), css: pick(badValues), jsFunctions: pick(badValues), jsExpressions: pick([['1+1'], [123], 'bad']), initialHeight: pick([-5, 0, 99999, NaN]) }
          const errs = validateWidget(w, config)
          expect(Array.isArray(errs)).toBe(true)
        }
      } catch {
        crashes++
      }
    }

    // 4. 250 truncated/malformed streaming JSON & HTML payloads
    const sampleJson = '{"title":"Stream","css":"body{color:red}","html":"<div><b>Hello &amp; world</b><!-- comment --><script>alert(1)</script><img onerror=alert(1) src=x></div>","components":[{"id":"a","type":"Text","props":{"text":"\\uD83D\\uDE00 hi"}}]}'
    for (let i = 0; i < 250; i++) {
      tested++
      try {
        const cut = i < sampleJson.length ? sampleJson.slice(0, i) : `${'{'.repeat((i % 20) + 1)}"${pick(hostileKeys)}":${JSON.stringify(pick(['abc', '\\u12', '<div><script>x']))}`
        const scanned = scanPartialObject(cut)
        expect(typeof scanned).toBe('object')
        parseArgs(cut)
        const sanitized = processPartialHtml(cut)
        expect(typeof sanitized).toBe('string')
        expect(sanitized.toLowerCase()).not.toContain('<script')
      } catch {
        crashes++
      }
    }

    // 5. 100 malformed event streams into projectNativeUiEvents
    for (let i = 0; i < 100; i++) {
      tested++
      try {
        const evs = [
          null,
          undefined,
          { seq: pick([1, 'bad', NaN, -5]), type: pick(['tool/call', 'tool/result', 'unknown']), data: pick(badValues) },
          { seq: 2, type: 'tool/call', data: { name: pick(['ui_render', 'ui_patch', 'ui_compose', 'ui_render_widget']), callId: `c-${i}`, arguments: pick(['{bad', '{}', '{"root":"x"}', 123]) } },
          { seq: 3, type: 'tool/result', data: { callId: `c-${i}`, meta: pick([{ ok: true }, { ok: false }, null]), isError: pick([true, false]) } },
        ]
        const projected = projectNativeUiEvents(evs, { hostId: 'h1', sessionId: 's1' })
        expect(Array.isArray(projected)).toBe(true)
      } catch {
        crashes++
      }
    }

    expect(tested).toBeGreaterThanOrEqual(1000)
    expect(crashes).toBe(0)
    // Zero prototype pollution after 1,200 hostile payloads
    expect(Object.keys(Object.prototype)).toEqual(beforeProtoKeys)
    expect(({}).polluted).toBeUndefined()
  })
})

describe('expr.js anti-DoS (<20ms) & computed precision/isolation', () => {
  it('compiles or rejects extreme nesting & pathological expressions within 20ms', () => {
    clearExpressionCache()
    const pathological = [
      `${'('.repeat(240)}1${')'.repeat(240)}`,
      `${'-'.repeat(400)}1`,
      `${'!'.repeat(400)}x`,
      `min(${Array(120).fill('1').join(',')})`,
      `${'1+'.repeat(240)}1`,
      `${'2^'.repeat(120)}2`,
      'a'.repeat(501), // over MAX_EXPR_LENGTH
      `${'sin('.repeat(90)}x${')'.repeat(90)}`,
    ]
    let maxMs = 0
    for (const expr of pathological) {
      const t0 = performance.now()
      const err = checkExpression(expr, ['x'])
      if (!err) {
        const fn = compileExpression(expr, ['x'])
        fn({ x: 0.5 })
      }
      const elapsed = performance.now() - t0
      if (elapsed > maxMs) maxMs = elapsed
      expect(elapsed, `DoS budget exceeded for ${expr.slice(0, 30)}...`).toBeLessThan(20)
    }
    expect(maxMs).toBeLessThan(20)
  })

  it('scans deeply nested, hostile-key, and mismatched partial JSON safely within 20ms', () => {
    const beforeProtoKeys = Object.keys(Object.prototype)

    // 5,000-level alternating nesting must not overflow the call stack.
    const deep5000 = '{"a":['.repeat(5000)
    const scanned5000 = scanPartialObject(deep5000)
    expect(Object.getPrototypeOf(scanned5000)).toBeNull()
    expect(scanned5000.a?.complete).toBe(false)

    // 800-level alternating nesting must stay linear and finish well under 20ms.
    const deep800 = '{"a":['.repeat(800)
    const t0 = performance.now()
    const scanned800 = scanPartialObject(deep800)
    const elapsed = performance.now() - t0
    expect(elapsed).toBeLessThan(20)
    expect(Object.getPrototypeOf(scanned800)).toBeNull()
    expect(scanned800.a?.complete).toBe(false)

    // "__proto__" key must remain a plain own property on a null-prototype object.
    const protoScanned = scanPartialObject('{"__proto__":{"polluted":true},"ok":1}')
    expect(Object.getPrototypeOf(protoScanned)).toBeNull()
    expect(Object.hasOwn(protoScanned, '__proto__')).toBe(true)
    expect(protoScanned['__proto__']).toEqual({ value: { polluted: true }, complete: true })
    expect(protoScanned.ok).toEqual({ value: 1, complete: true })
    expect(protoScanned.constructor).toBeUndefined()
    expect(protoScanned.toString).toBeUndefined()
    expect(Object.keys(Object.prototype)).toEqual(beforeProtoKeys)
    expect(({}).polluted).toBeUndefined()

    // Mismatched brackets must never produce false complete matches.
    const mismatched = scanPartialObject('{"a":[1,2},"b":3}')
    expect(mismatched.a?.complete).toBe(false)
    expect(mismatched.b).toBeUndefined()
    const nestedMismatch = scanPartialObject('{"a":{"b":[1,2}}')
    expect(nestedMismatch.a?.complete).toBe(false)

    // Escaped quotes and brackets inside strings must not corrupt bracket indexing.
    const escaped = scanPartialObject('{"a":"x\\"}]\\\\","b":[1,2]}')
    expect(escaped.a).toEqual({ value: 'x"}]\\', complete: true })
    expect(escaped.b).toEqual({ value: [1, 2], complete: true, completeItems: 2 })
  })

  it('isolates broken/cyclic/div-by-zero formulas and keeps null/empty distinct from 0', () => {
    const spec = [
      { id: 'healthy', expr: 'price * qty', format: { style: 'decimal', maximumFractionDigits: 2 } },
      { id: 'divZero', expr: 'price / zeroVal' },
      { id: 'downstream', expr: 'divZero + 10' },
      { id: 'cycA', expr: 'cycB + 1' },
      { id: 'cycB', expr: 'cycA + 1' },
      { id: 'missingCmp', expr: 'emptyField == 0' },
      { id: 'missingMath', expr: 'emptyField + 5' },
    ]
    const res = evaluateComputed(spec, { price: 0.1 + 0.2, qty: 10, zeroVal: 0, emptyField: '' })
    expect(res.values.healthy).toBeCloseTo(3, 10)
    expect(res.formatted.healthy).toBe('3')
    // Division by zero -> Infinity -> isolated error (not published as finite value)
    expect(res.values.divZero).toBeUndefined()
    expect(res.errors.divZero).toMatch(/finite/)
    expect(res.errors.downstream).toMatch(/depends on failed/)
    // Cycle isolated without breaking healthy branch
    expect(res.errors.cycA).toMatch(/Cyclic dependency/)
    expect(res.errors.cycB).toMatch(/Cyclic dependency/)
    // Empty/null field MUST NOT silently equal 0
    expect(res.values.missingCmp).toBe(false)
    expect(res.values.missingMath).toBeUndefined()
    expect(res.errors.missingMath).toBeDefined()

    // resolveComputedProps turns failed/missing $computed into undefined (never 0)
    const resolved = resolveComputedProps({ id: 'p', type: 'Progress', props: { value: { $computed: 'divZero' }, label: 'Total: {{healthy}}' } }, res)
    expect(resolved.props.value).toBeUndefined()
    expect(resolved.props.label).toBe('Total: 3')
  })
})

describe('data property invariants (null !== 0, ISO timezones, antimeridian, CSV BOM roundtrip)', () => {
  it('keeps null/empty distinct from 0 in Table type inference and sorting', () => {
    const types = inferTypes(['Val', 'When'], [[null, '2026-01-01'], [0, '2026-01-02'], [-5, null]])
    expect(types).toEqual(['number', 'date'])
    // Null sorts AFTER 0 and negative numbers in BOTH ascending and descending orders
    expect(compareTyped(null, 0, 'number', 1)).toBeGreaterThan(0)
    expect(compareTyped(null, 0, 'number', -1)).toBeGreaterThan(0)
    expect(compareTyped(0, -5, 'number', 1)).toBeGreaterThan(0)
    expect(compareTyped(0, -5, 'number', -1)).toBeLessThan(0)
  })

  it('orders ISO 8601 timestamps accurately across UTC and offset timezones', () => {
    const utcNoon = parseDate('2026-06-15T12:00:00Z')
    const shanghaiSame = parseDate('2026-06-15T20:00:00+08:00')
    const nyEarlier = parseDate('2026-06-15T07:00:00-04:00') // 11:00Z
    const tokyoLater = parseDate('2026-06-15T22:00:00+09:00') // 13:00Z
    expect(utcNoon).toBe(shanghaiSame)
    expect(nyEarlier).toBeLessThan(utcNoon)
    expect(tokyoLater).toBeGreaterThan(utcNoon)
    expect(compareTyped('2026-06-15T07:00:00-04:00', '2026-06-15T22:00:00+09:00', 'date', 1)).toBeLessThan(0)
    expect(parseDate('not-a-date')).toBeUndefined()
  })

  it('projects Web Mercator coordinates cleanly across the antimeridian (+/-180 lon)', () => {
    const [xEast, yEast] = project(179.5, 35)
    const [xWest, yWest] = project(-179.5, 35)
    expect(xEast).toBeGreaterThan(0.99)
    expect(xWest).toBeLessThan(0.01)
    expect(yEast).toBeCloseTo(yWest, 10)
    // Shortest wrap distance across antimeridian is 1 degree = 1/360 in world units
    const shortestDelta = Math.abs((xWest - xEast) + Math.round(xEast - xWest))
    expect(shortestDelta).toBeCloseTo(1 / 360, 8)
    // Extreme latitudes clamp cleanly without Infinity/NaN
    const [, yNorth] = project(0, 90)
    const [, ySouth] = project(0, -90)
    expect(Number.isFinite(yNorth)).toBe(true)
    expect(Number.isFinite(ySouth)).toBe(true)
  })

  it('roundtrips CSV with UTF-8 BOM, RFC 4180 special chars, CJK, and neutralizes formula injection', () => {
    const columns = ['Name, "Quoted"', 'Formula', 'Amount', 'Multiline', 'Empty']
    const rows = [
      ['上海, "浦东"', '=CMD|\' /C calc\'!A0', -42.5, 'line1\nline2', null],
      ['Normal', '+1+1', 0, 'a\r\nb', ''],
      ['AtSign', '@SUM(A1:A2)', 100, 'plain', false],
      ['MinusStr', '-2+3', 999, 'tab\tcell', true],
      ['TabPrefix', '\t=1+1', 1, 'ok', null],
      ['LeadSpaceCmd', ' =CMD|" /C calc"!A0', -1.25, '  plain', null],
      ['LeadSpacePlus', '  +2+2', 2, ' -1+1', '  @SUM(A1:A2)'],
      ['LeadLf', '\n=1+1', 3, '\r=2+2', 'line1\nline2'],
    ]
    const csv = toCsv(columns, rows)
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    const parsed = parseRfc4180Csv(csv)
    expect(parsed[0]).toEqual(columns)
    expect(parsed).toHaveLength(rows.length + 1)
    // Special chars & CJK preserved verbatim
    expect(parsed[1][0]).toBe('上海, "浦东"')
    expect(parsed[1][3]).toBe('line1\nline2')
    expect(parsed[1][4]).toBe('')
    // Numeric negative stays numeric (not apostrophe-prefixed), while string formulas ARE prefixed with '
    expect(parsed[1][2]).toBe('-42.5')
    expect(parsed[1][1]).toBe("'=CMD|' /C calc'!A0")
    expect(parsed[2][1]).toBe("'+1+1")
    expect(parsed[3][1]).toBe("'@SUM(A1:A2)")
    expect(parsed[4][1]).toBe("'-2+3")
    expect(parsed[5][1]).toBe("'\t=1+1")
    // Leading whitespace and leading LF/CR before formula triggers are neutralized, while plain leading-space text and negative numbers stay unchanged
    expect(parsed[6][1]).toBe('\' =CMD|" /C calc"!A0')
    expect(parsed[6][2]).toBe('-1.25')
    expect(parsed[6][3]).toBe('  plain')
    expect(parsed[7][1]).toBe("'  +2+2")
    expect(parsed[7][3]).toBe("' -1+1")
    expect(parsed[7][4]).toBe("'  @SUM(A1:A2)")
    expect(parsed[8][1]).toBe("'\n=1+1")
    expect(parsed[8][3]).toBe("'\r=2+2")
    expect(parsed[8][4]).toBe('line1\nline2')

    // Formula payloads in column headers (including leading space and leading LF) are also neutralized
    const hdrCsv = toCsv(['  plain', ' =HDR2', '\n=HDR3', '=HDR4'], [['  keep', '  +2+2', '\n=1+1', -42.5]])
    const hdrParsed = parseRfc4180Csv(hdrCsv)
    expect(hdrParsed[0]).toEqual(['  plain', "' =HDR2", "'\n=HDR3", "'=HDR4"])
    expect(hdrParsed[1]).toEqual(['  keep', "'  +2+2", "'\n=1+1", '-42.5'])
  })
})
