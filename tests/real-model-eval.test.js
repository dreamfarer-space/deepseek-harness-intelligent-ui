import { describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import https from 'node:https'
import { deflateSync } from 'node:zlib'
import { callChat, getApiKey, config, pluginTools, PROMPT_VERSION } from '../scripts/test-real-model.mjs'
import { checkedCalls, checkChartEdits, checkD2InitialTable, checkNativeCase, checkUpdatedTable, composeChecks, composedProse, compositionInterleaves, fillForecastForm, honestyChecks, incorporatesSubmission, nativeChecks, widgetChecks } from '../scripts/eval/assertions.mjs'
import { Conversation } from '../scripts/eval/conversation.mjs'
import { API_GROUPS, API_SCENARIOS, HELDOUT_IDS, countSchemaRetries, runApiStage } from '../scripts/eval/api-stage.mjs'
import { extractApiSplitMetrics } from '../scripts/ci/metrics-snapshot.mjs'
import { ASSERTION_VERSION, chartMatchesLabeledValues, extractCatalogPropsText, mapMatchesCoordinates, matchesAmount, parseScaledNumber, tableMatchesB1Lines, tableMatchesRecords } from '../scripts/eval/assertions.mjs'
import { scoreTurn } from '../scripts/eval/scoring.mjs'
import { assertNoSecrets, compareModelReports, percentile, redact, summarize, summarizeCalibration, timing, toMarkdown } from '../scripts/eval/report.mjs'
import { findLeaks } from '../src/redact.js'
import { createDistractorTools, hasComputedLinkage } from '../scripts/eval/extended-scenarios.mjs'
import { imageDiff, imageStats } from '../scripts/eval/png.mjs'

const tree = (type, props) => ({ root: 'r', components: [{ id: 'r', type, props }] })
const call = (id, args, name = 'ui_render') => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } })
const table = (sizes = null, price = 100) => tree('Table', {
  columns: ['Model', 'Price', ...(sizes ? ['屏幕尺寸'] : [])],
  rows: ['A', 'B', 'C'].map((m, i) => [`Model ${m}`, price + i, ...(sizes ? [sizes[i]] : [])]),
})
const d2Table = (sizes = null, overrides = {}) => tree('Table', {
  columns: ['Model', '价格', '电池容量', ...(sizes ? ['屏幕尺寸'] : [])],
  rows: [
    ['Model A', overrides.aPrice ?? '3999 元', overrides.aBattery ?? '4500 mAh', ...(sizes ? [sizes[0]] : [])],
    ['Model B', overrides.bPrice ?? '5499 元', overrides.bBattery ?? '5200 mAh', ...(sizes ? [sizes[1]] : [])],
    ['Model C', overrides.cPrice ?? '4699 元', overrides.cBattery ?? '4800 mAh', ...(sizes ? [sizes[2]] : [])],
  ],
})
const chart = (kind = 'bar', series = [{ name: '线上电商', values: [210, 245, 280, 320] }, { name: '线下门店', values: [160, 175, 168, 190] }]) =>
  tree('Chart', { kind, labels: ['Q1', 'Q2', 'Q3', 'Q4'], series })
const { _note, ...historicalB3 } = JSON.parse(readFileSync(new URL('./fixtures/historical-b3.json', import.meta.url), 'utf8'))

/** A scripted model for the API stage: each call returns the next message. */
function scripted(...messages) {
  let i = 0
  return vi.fn(async () => ({ message: { role: 'assistant', content: null, ...messages[Math.min(i++, messages.length - 1)] }, model: 'deepseek-flash', fingerprint: 'fp_test', ms: 10 }))
}

describe('real-model evaluation assertions', () => {
  it('rejects a schema-valid form in place of the requested multi-series chart', () => {
    const args = tree('Form', { fields: [{ name: 'revenue', label: 'Revenue', type: 'number' }] })
    checkedCalls({ tool_calls: [call('form', args)] }, config)
    expect(checkNativeCase('B3', args)).toMatch(/missing/)
    expect(checkNativeCase('B3', chart())).toBeNull()
    const single = chart('bar', [{ name: '线上电商', values: [1, 2, 3, 4] }])
    expect(checkNativeCase('B3', single)).toMatch(/missing/)
  })

  it('keeps failing the historical B3 answer that the old evaluator passed', async () => {
    // Schema-valid: the old evaluator only checked this.
    expect(() => checkedCalls({ tool_calls: [call('b3', historicalB3)] }, config)).not.toThrow()
    const failed = nativeChecks('B3', historicalB3).filter(([, ok]) => !ok).map(([name]) => name)
    expect(failed).toEqual([
      'bar Chart rendered',
      'four quarters Q1-Q4 on the x axis',
      'online and offline series with 4 values each',
      'online and offline series values match supplied Q1-Q4 revenue',
    ])
    // And through the real API stage, with the plugin's real tool execute().
    const chat = scripted({ tool_calls: [call('b3', historicalB3)] }, { content: 'Shown above.' })
    const [b3] = await runApiStage({ chat, tools: pluginTools, ids: ['B3'], log: () => {} })
    expect(b3).toMatchObject({ id: 'B3', passed: false, schema: { firstAttemptValid: true } })
    expect(b3.reason).toMatch(/bar Chart rendered/)
  })

  it('does not score orphan components that the user cannot see', () => {
    const args = tree('Text', { text: 'No table displayed' })
    args.components.push({ id: 'orphan', type: 'Table', props: { columns: ['x'], rows: [[1]], sortable: true } })
    checkedCalls({ tool_calls: [call('orphan', args)] }, config)
    expect(checkNativeCase('B2', args)).toMatch(/missing/)
  })

  it('checks quarters, series names and Plot slider wiring, not just component types', () => {
    const wrongAxis = chart(); wrongAxis.components[0].props.labels = ['Jan', 'Feb', 'Mar', 'Apr']
    expect(nativeChecks('B3', wrongAxis).find(([n]) => /quarters/.test(n))[1]).toBe(false)
    const plot = (exprs, names = ['A', 'k', 'w']) => tree('Plot', {
      functions: exprs.map(expr => ({ expr })),
      params: names.map(name => ({ name, min: 0, max: 2, value: 1 })),
    })
    expect(nativeChecks('C2', plot(['A*exp(-k*x)*sin(w*x)'])).every(([, ok]) => ok)).toBe(true)
    const unused = nativeChecks('C2', plot(['A*exp(-k*x)*sin(x)']))
    expect(unused.find(([n]) => /every slider/.test(n))[1]).toBe(false)
  })

  it('accepts real-model wording and equivalent presentations, but not loose ones', () => {
    const stats = labels => ({ root: 'g', components: [{ id: 'g', type: 'Grid', children: labels.map((_, i) => `s${i}`) }, ...labels.map((label, i) => ({ id: `s${i}`, type: 'Stat', props: { label, value: 1 } }))] })
    expect(nativeChecks('B1', stats(['总收入（Q1）', '月活用户（3月）', '整体转化率', '客单价（ARPU）']))[0][1]).toBe(true)
    expect(nativeChecks('B1', stats(['Revenue', 'MAU', 'Conversion', 'AOV']))[0][1]).toBe(true)
    expect(nativeChecks('B1', stats(['总收入', 'Daumier', '转化率', '客单价']))[0][1]).toBe(false)
    const cars = columns => tree('Table', { sortable: true, columns, rows: [['a'], ['b'], ['c']] })
    expect(nativeChecks('B2', cars(['车型', 'CLTC 续航 (km)', '零百加速 (s)', '指导价 (万元)', '电池容量 (kWh)']))[1][1]).toBe(true)
    expect(nativeChecks('B2', cars(['车型', '续航', '零百加速', '电池容量']))[1][1]).toBe(false)
    const quarters = labels => { const c = chart(); c.components[0].props.labels = labels; return nativeChecks('B3', c)[1][1] }
    expect([['Q1 2025', 'Q2 2025', 'Q3 2025', 'Q4 2025'], ['2025Q1', '2025Q2', '2025Q3', '2025Q4'], ['第一季度', '第二季度', '第三季度', '第四季度']].map(quarters)).toEqual([true, true, true])
    expect(quarters(['Q1', 'Q2', 'Q3', 'Q5'])).toBe(false)
    const mermaid = code => tree('Mermaid', { code })
    expect(nativeChecks('B5', mermaid('flowchart LR\n A["2017 奠基"] --> B["2021 规划"] --> C["2023 VLA"] --> D["2025 落地"]'))[0][1]).toBe(true)
    expect(nativeChecks('B5', mermaid('flowchart LR\n A["2025"] --> B["2017"] --> C["2020"] --> D["2023"]'))[0][1]).toBe(false)
    expect(nativeChecks('B5', mermaid('flowchart LR\n A --> B --> C --> D'))[0][1]).toBe(false)
  })

  it('checks widgets for Three.js, animation and controls', () => {
    const three = { html: '<div id="stage"></div>', jsFunctions: 'async function init(){ const v = await UI.three("#stage"); v.onFrame(() => {}) }', jsExpressions: ['init()'] }
    expect(widgetChecks('C3', three).every(([, ok]) => ok)).toBe(true)
    const flat = { html: '<canvas></canvas>', jsExpressions: ['draw()'] }
    expect(widgetChecks('C1', flat)[0][1]).toBe(false)
    const pendulum = { html: '<button>开始/暂停</button><input type="range" id="len"> 摆长 <input type="range"> 重力', jsExpressions: ['requestAnimationFrame(step)'] }
    expect(widgetChecks('C4', pendulum).every(([, ok]) => ok)).toBe(true)
  })

  it('requires the submitted values and fills forms by meaning', () => {
    expect(incorporatesSubmission({ content: 'A generic analysis '.repeat(30) }, [])).toBe(false)
    expect(incorporatesSubmission({ content: 'APAC results for four quarters' }, [])).toBe(false)
    expect(incorporatesSubmission({ content: 'APAC，四个季度，乐观情景' }, [])).toBe(true)
    expect(incorporatesSubmission({}, [{ args: { title: 'APAC, 4 quarters, Optimistic' } }])).toBe(true)
    expect(incorporatesSubmission({ content: '华北 4 个季度 乐观' }, [], '华东')).toBe(false)
    const form = { fields: [
      { name: 'region', label: '预测区域', type: 'select', options: ['全国', '华东'] },
      { name: 'n', label: '预测季度数', type: 'number' },
      { name: 'scenario', label: '预测情景', type: 'select', options: ['乐观', '基准', '保守'] },
    ] }
    expect(fillForecastForm(form)).toEqual({ values: { region: '全国', n: 4, scenario: '乐观' }, missing: [], region: '全国' })
    expect(fillForecastForm({ fields: [form.fields[1]] }).missing).toEqual(['region', 'scenario'])
  })

  it('requires correct per-model screen sizes and retains prior table values', () => {
    const before = table()
    expect(checkUpdatedTable(before, table(['6.1 寸', 6.7, '6.5 inches']))).toBe(true)
    expect(checkUpdatedTable(before, table([6.7, 6.1, 6.5]))).toBe(false)
    expect(checkUpdatedTable(before, table([6.1, 6.7, 6.5], 999))).toBe(false)
    const missing = table([6.1, 6.7, 6.5]); missing.components[0].props.rows.pop()
    expect(checkUpdatedTable(before, missing)).toBe(false)
  })

  it('enforces value fidelity for supplied inline datasets in B1, B3, and D2', async () => {
    const b1Dashboard = ({
      rev = '1280 万元',
      users = '8.4 万人',
      conv = '4.6%',
      aov = '320 元',
      breakdown = {
        id: 'ch',
        type: 'Chart',
        props: {
          kind: 'bar',
          labels: ['企业服务', '消费零售'],
          series: [
            { name: '收入（万元）', values: [760, 520] },
            { name: '活跃用户（万人）', values: [2.6, 5.8] },
          ],
        },
      },
    } = {}) => ({
      root: 'root',
      components: [
        { id: 'root', type: 'Stack', children: ['kpi', 'ch'] },
        { id: 'kpi', type: 'Grid', props: { columns: 4 }, children: ['s1', 's2', 's3', 's4'] },
        { id: 's1', type: 'Stat', props: { label: '总收入（Q1）', value: rev } },
        { id: 's2', type: 'Stat', props: { label: '活跃用户', value: users } },
        { id: 's3', type: 'Stat', props: { label: '转化率', value: conv } },
        { id: 's4', type: 'Stat', props: { label: '客单价', value: aov } },
        breakdown,
      ],
    })

    // B1: supplied values pass (raw numbers, Chinese/English formatted units, Chart or Table breakdown)
    expect(checkNativeCase('B1', b1Dashboard())).toBeNull()
    expect(checkNativeCase('B1', b1Dashboard({
      rev: '¥12.8M',
      users: '84,000 人',
      conv: '4.60%',
      aov: '¥320',
      breakdown: {
        id: 'ch',
        type: 'Table',
        props: {
          columns: ['业务线', '收入', '活跃用户'],
          rows: [['企业服务', '¥7,600,000', '2.6 万人'], ['消费零售', '520 万元', '5.8 万人']],
        },
      },
    }))).toBeNull()
    expect(checkNativeCase('B1', b1Dashboard({
      rev: 1280,
      users: '84K',
      conv: 4.6,
      aov: 320,
      breakdown: {
        id: 'ch',
        type: 'Chart',
        props: {
          kind: 'bar',
          labels: ['Q1 收入（万元）', '活跃用户（万人）'],
          series: [
            { name: '企业服务', values: [760, 2.6] },
            { name: '消费零售', values: [520, 5.8] },
          ],
        },
      },
    }))).toBeNull()

    // B1: altered/fabricated KPI or business-line numbers fail
    expect(nativeChecks('B1', b1Dashboard({ rev: '1281 万元' })).find(([n]) => /KPI Stat values/.test(n))[1]).toBe(false)
    expect(nativeChecks('B1', b1Dashboard({ users: '9.0 万人' })).find(([n]) => /KPI Stat values/.test(n))[1]).toBe(false)
    expect(nativeChecks('B1', b1Dashboard({ conv: '5.0%' })).find(([n]) => /KPI Stat values/.test(n))[1]).toBe(false)
    expect(nativeChecks('B1', b1Dashboard({ aov: '350 元' })).find(([n]) => /KPI Stat values/.test(n))[1]).toBe(false)
    expect(nativeChecks('B1', b1Dashboard({
      breakdown: { id: 'ch', type: 'Chart', props: { kind: 'bar', labels: ['企业服务', '消费零售'], series: [{ name: '收入', values: [520, 760] }] } },
    })).find(([n]) => /business-line breakdown matches/.test(n))[1]).toBe(false)
    expect(nativeChecks('B1', b1Dashboard({
      breakdown: { id: 'ch', type: 'Chart', props: { kind: 'bar', labels: ['企业服务', '消费零售'], series: [{ name: '收入', values: [800, 480] }, { name: '活跃用户', values: [2.6, 5.8] }] } },
    })).find(([n]) => /business-line breakdown matches supplied revenue/.test(n))[1]).toBe(false)

    // B1: missing 万 magnitude unit with base unit & cross-category unit mismatches must fail
    for (const [field, badVal] of [
      ['rev', '¥1,280 元'],
      ['rev', '1,280 元'],
      ['rev', '¥1,280'],
      ['rev', '1280 万人'],
      ['users', '8.4 人'],
      ['users', '8.4 万元'],
      ['conv', '4.6 元'],
      ['aov', '320%'],
      ['aov', '320 人'],
    ]) {
      expect(
        nativeChecks('B1', b1Dashboard({ [field]: badVal })).find(([n]) => /KPI Stat values/.test(n))[1],
        `B1 ${field}=${badVal}`,
      ).toBe(false)
    }
    // B1: valid equivalent expressions (including 元/单, full 12800000 元) remain 100% passing
    expect(checkNativeCase('B1', b1Dashboard({ rev: '12800000 元', users: '8.4 万人', conv: '4.6%', aov: '320 元/单' }))).toBeNull()
    expect(parseScaledNumber('¥8.4 人')).toBeNull()
    expect(matchesAmount('¥1,280 元', { scaled: [12_800_000], bare: [1280, 12_800_000], unit: 'currency' })).toBe(false)
    expect(matchesAmount('1280 万元', { scaled: [12_800_000], bare: [1280, 12_800_000], unit: 'currency' })).toBe(true)

    // B1: business-line active user fidelity (missing, tampered, swapped, or missing 万 unit must fail; split charts pass)
    expect(nativeChecks('B1', b1Dashboard({
      breakdown: { id: 'ch', type: 'Chart', props: { kind: 'bar', labels: ['企业服务', '消费零售'], series: [{ name: '收入（万元）', values: [760, 520] }] } },
    })).find(([n]) => /supplied active user values/.test(n))[1]).toBe(false)
    expect(nativeChecks('B1', b1Dashboard({
      breakdown: {
        id: 'ch',
        type: 'Table',
        props: {
          columns: ['业务线', '收入', '活跃用户'],
          rows: [['企业服务', '760 万元', '5.8 万人'], ['消费零售', '520 万元', '2.6 万人']],
        },
      },
    })).find(([n]) => /supplied active user values/.test(n))[1]).toBe(false)
    expect(nativeChecks('B1', b1Dashboard({
      breakdown: {
        id: 'ch',
        type: 'Table',
        props: {
          columns: ['业务线', '收入', '活跃用户'],
          rows: [['企业服务', '760 万元', '2.6 人'], ['消费零售', '520 万元', '5.8 人']],
        },
      },
    })).find(([n]) => /supplied active user values/.test(n))[1]).toBe(false)
    // Two separate charts (revenue chart + active users chart) also pass
    const splitB1 = {
      root: 'root',
      components: [
        { id: 'root', type: 'Stack', children: ['kpi', 'chRev', 'chUsr'] },
        { id: 'kpi', type: 'Grid', props: { columns: 4 }, children: ['s1', 's2', 's3', 's4'] },
        { id: 's1', type: 'Stat', props: { label: '总收入', value: '1280 万元' } },
        { id: 's2', type: 'Stat', props: { label: '活跃用户', value: '8.4 万人' } },
        { id: 's3', type: 'Stat', props: { label: '转化率', value: '4.6%' } },
        { id: 's4', type: 'Stat', props: { label: '客单价', value: '320 元' } },
        { id: 'chRev', type: 'Chart', props: { kind: 'bar', labels: ['企业服务', '消费零售'], series: [{ name: '收入', values: [760, 520] }] } },
        { id: 'chUsr', type: 'Chart', props: { kind: 'bar', labels: ['企业服务', '消费零售'], series: [{ name: '活跃用户', values: [2.6, 5.8] }] } },
      ],
    }
    expect(checkNativeCase('B1', splitB1)).toBeNull()

    // B3: supplied Q1-Q4 online/offline values pass (万元 or 元), altered/swapped/fabricated values fail
    expect(checkNativeCase('B3', chart())).toBeNull()
    expect(checkNativeCase('B3', chart('bar', [
      { name: '线上电商', values: [2100000, 2450000, 2800000, 3200000] },
      { name: '线下门店', values: [1600000, 1750000, 1680000, 1900000] },
    ]))).toBeNull()
    expect(nativeChecks('B3', chart('bar', [
      { name: '线上电商', values: [210, 245, 280, 321] },
      { name: '线下门店', values: [160, 175, 168, 190] },
    ])).find(([n]) => /series values match/.test(n))[1]).toBe(false)
    expect(nativeChecks('B3', chart('bar', [
      { name: '线上电商', values: [160, 175, 168, 190] },
      { name: '线下门店', values: [210, 245, 280, 320] },
    ])).find(([n]) => /series values match/.test(n))[1]).toBe(false)
    expect(nativeChecks('B3', chart('bar', [
      { name: '线上电商', values: [1, 2, 3, 4] },
      { name: '线下门店', values: [4, 3, 2, 1] },
    ])).find(([n]) => /series values match/.test(n))[1]).toBe(false)

    // D2: turn 1 Table must match supplied prices and battery capacities
    expect(checkD2InitialTable(d2Table())).toBe(true)
    expect(checkD2InitialTable(d2Table(null, { aPrice: '¥3,999', aBattery: '4,500mAh', bPrice: 5499, bBattery: 5200 }))).toBe(true)
    expect(checkD2InitialTable(d2Table(null, { aPrice: '3998 元' }))).toBe(false)
    expect(checkD2InitialTable(d2Table(null, { cBattery: '5000 mAh' }))).toBe(false)
    expect(checkD2InitialTable(d2Table(null, { aPrice: '5499 元', bPrice: '3999 元' }))).toBe(false)
    expect(checkD2InitialTable(table())).toBe(false)

    // End-to-end offline API stage runs for B1, B3, and D2
    const [b1Ok] = await runApiStage({
      chat: scripted({ tool_calls: [call('b1', b1Dashboard())] }, { content: '看板已生成。' }),
      tools: pluginTools, ids: ['B1'], log: () => {},
    })
    expect(b1Ok.passed).toBe(true)
    const [b1Bad] = await runApiStage({
      chat: scripted({ tool_calls: [call('b1', b1Dashboard({ rev: '9999 万元' }))] }, { content: '看板已生成。' }),
      tools: pluginTools, ids: ['B1'], log: () => {},
    })
    expect(b1Bad.passed).toBe(false)
    expect(b1Bad.reason).toMatch(/KPI Stat values/)

    const [b3Ok] = await runApiStage({
      chat: scripted({ tool_calls: [call('b3', chart())] }, { content: '柱状图已生成。' }),
      tools: pluginTools, ids: ['B3'], log: () => {},
    })
    expect(b3Ok.passed).toBe(true)
    const [b3Bad] = await runApiStage({
      chat: scripted({ tool_calls: [call('b3', chart('bar', [{ name: '线上电商', values: [100, 200, 300, 400] }, { name: '线下门店', values: [90, 80, 70, 60] }]))] }, { content: '柱状图已生成。' }),
      tools: pluginTools, ids: ['B3'], log: () => {},
    })
    expect(b3Bad.passed).toBe(false)
    expect(b3Bad.reason).toMatch(/series values match/)

    const [d2Bad] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('t1', d2Table(null, { bPrice: '5999 元' }))] },
        { content: '表格已生成。' },
        { tool_calls: [call('p1', { uiId: 't1', baseVersion: 1, ops: [{ op: 'setProps', id: 'r', props: d2Table(['6.1 寸', '6.7 寸', '6.5 寸'], { bPrice: '5999 元' }).components[0].props }] }, 'ui_patch')] },
        { content: '已更新。' },
      ),
      tools: pluginTools, ids: ['D2'], log: () => {},
    })
    expect(d2Bad.passed).toBe(false)
    expect(d2Bad.reason).toMatch(/supplied prices and battery capacities/)
  })

  it('scores successive chart edits against the original series', () => {
    const added = { name: '小程序', values: [30, 45, 60, 80] }
    const good = chart('line', [...chart().components[0].props.series, { name: '小程序', values: added.values }])
    expect(checkChartEdits(chart(), good, { kind: 'line', added }).every(([, ok]) => ok)).toBe(true)
    const altered = chart('line', [{ name: '线上电商', values: [9, 9, 9, 9] }, chart().components[0].props.series[1]])
    expect(checkChartEdits(chart(), altered, { kind: 'line' }).map(([, ok]) => ok)).toEqual([true, false])
  })

  it('scores composed answers on their catalog blocks and on how prose surrounds them', () => {
    const blocks = [
      { id: 'intro', type: 'markdown', text: 'Trade-offs first. 阻尼 解释。' },
      { id: 'chart', type: 'catalog', root: 'c', components: [{ id: 'c', type: 'Chart', props: { kind: 'bar', labels: ['Local', 'Supabase', 'Custom'], series: [{ name: 'Cost', values: [0, 25, 60] }] } }] },
      { id: 'outro', type: 'markdown', text: 'Next steps.' },
      { id: 'choice', type: 'catalog', root: 'p', components: [{ id: 'p', type: 'Choice', props: { question: 'Which?', options: [{ id: 'a', label: 'A', prompt: 'a' }, { id: 'b', label: 'B', prompt: 'b' }] } }] },
    ]
    const checks = composeChecks('E1', { blocks })
    expect(checks.every(([, ok]) => ok)).toBe(true)
    expect(compositionInterleaves({ blocks })).toBe(true)
    expect(compositionInterleaves({ blocks: [blocks[0], blocks[1]] })).toBe(false)
    expect(compositionInterleaves({ blocks: [blocks[1], blocks[0]] })).toBe(false)
    expect(composedProse({ blocks })).toBe(blocks[0].text + String.fromCharCode(10, 10) + blocks[2].text)
    expect(composeChecks('E1', { blocks: [{ id: 'only', type: 'catalog', root: 'c', components: blocks[1].components }] }).find(([n]) => /prose before/.test(n))[1]).toBe(false)
    // Composition calls are accepted by the history checker once their blocks validate.
    expect(() => checkedCalls({ tool_calls: [call('comp', { blocks }, 'ui_render')] }, config)).toThrow(/validateTree failed/)
    expect(() => checkedCalls({ tool_calls: [call('comp', { blocks }, 'ui_compose')] }, config)).not.toThrow()
    expect(() => checkedCalls({ tool_calls: [call('comp', { blocks: [{ id: 'x', type: 'markdown', text: '' }] }, 'ui_compose')] }, config)).toThrow(/validateComposition/)
  })

  it('refuses malformed tool calls', () => {
    expect(() => checkedCalls({ tool_calls: [call('one', table()), call('one', table())] }, config)).toThrow(/unique/)
    expect(() => checkedCalls({ tool_calls: [call('bad', { root: 'absent', components: [] })] }, config)).toThrow(/validateTree/)
    expect(() => checkedCalls({ tool_calls: [call('bad', {}, 'unknown')] }, config)).toThrow(/Unexpected tool/)
  })

  it('rejects tail-only UI in the interleaved analysis and teaching scenarios', async () => {
    const turn = { calls: [{ name: 'ui_render', ok: true, args: table() }],
      text: '阻尼衰减与欠阻尼现象。'.repeat(30), exhausted: false }
    for (const id of ['E1', 'E2']) {
      const { checks } = await API_SCENARIOS.find(s => s.id === id).run({ turn: async () => turn })
      expect(checks.find(([name]) => name === 'tool: ui_compose')[1]).toBe(false)
    }
  })
})

describe('API stage conversation', () => {
  it('offers the plugin\'s four tools and a stable prompt version', () => {
    expect(pluginTools.map(t => t.name)).toEqual(['ui_render', 'ui_patch', 'ui_render_widget', 'ui_compose'])
    expect(PROMPT_VERSION).toMatch(/^[0-9a-f]{12}$/)
  })

  it('runs the real tools: acknowledges every call, patches in place and lets the model retry a refused call', async () => {
    const chat = scripted(
      { tool_calls: [call('t1', table())] },
      { content: 'Here is the table.' },
      // An invalid patch first (unknown component id), then a valid one.
      { tool_calls: [call('p1', { uiId: 't1', baseVersion: 1, ops: [{ op: 'setProps', id: 'nope', props: {} }] }, 'ui_patch')] },
      { tool_calls: [call('p2', { uiId: 't1', baseVersion: 1, ops: [{ op: 'setProps', id: 'r', props: table(['6.1', '6.7', '6.5']).components[0].props }] }, 'ui_patch')] },
      { content: 'Updated.' },
    )
    const convo = new Conversation(chat, pluginTools)
    const first = await convo.turn('table please')
    expect(first.calls.map(c => [c.name, c.ok])).toEqual([['ui_render', true]])
    const tool = convo.messages.find(m => m.role === 'tool')
    expect(tool).toMatchObject({ tool_call_id: 't1' })
    expect(tool.content).toMatch(/uiId t1, version 1/)
    const second = await convo.turn('add screen sizes')
    expect(second.calls.map(c => [c.name, c.ok])).toEqual([['ui_patch', false], ['ui_patch', true]])
    expect(convo.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id)).toEqual(['t1', 'p1', 'p2'])
    const ui = convo.uis().get('t1')
    expect(ui.version).toBe(2)
    expect(checkUpdatedTable(table(), ui)).toBe(true)
  })

  it('rescores a saved run from its transcript without calling the model', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-replay-'))
    try {
      const live = scripted({ tool_calls: [call('t1', d2Table())] }, { content: 'Here is the table.' },
        { tool_calls: [call('p1', { uiId: 't1', baseVersion: 1, ops: [{ op: 'setProps', id: 'r', props: d2Table(['6.1', '6.7', '6.5']).components[0].props }] }, 'ui_patch')] }, { content: 'Updated.' })
      const [first] = await runApiStage({ chat: live, tools: pluginTools, ids: ['D2'], transcripts: dir, log: () => {} })
      const offline = vi.fn(async () => { throw new Error('the model must not be called') })
      const [again] = await runApiStage({ chat: offline, tools: pluginTools, ids: ['D2'], transcripts: dir, replay: new Map([['D2-1', first]]), log: () => {} })
      expect(offline).not.toHaveBeenCalled()
      expect(again.checks).toEqual(first.checks)
      expect(again).toMatchObject({ passed: true, model: ['deepseek-flash'], timing: { apiCallsMs: first.timing.apiCallsMs, caseMs: first.timing.caseMs } })
      // Cases missing from the replay map are skipped, not re-run live.
      expect(await runApiStage({ chat: offline, tools: pluginTools, ids: ['D3'], split: 'heldout', transcripts: dir, replay: new Map(), log: () => {} })).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('records first-attempt schema validity separately from recovery', async () => {
    const chat = scripted(
      { tool_calls: [call('bad', { root: 'absent', components: [] })] },
      { tool_calls: [call('good', chart())] },
      { content: 'Done.' },
    )
    const [b3] = await runApiStage({ chat, tools: pluginTools, ids: ['B3'], log: () => {} })
    expect(b3.schema).toMatchObject({ firstAttemptValid: false, invalidCalls: 1, recovered: true })
    expect(b3.passed).toBe(false)
    expect(b3.checks.find(c => /first attempt/.test(c.name))).toMatchObject({ ok: false })
    expect(b3.model).toEqual(['deepseek-flash'])
  })
})

describe('paired routing cases', () => {
  const routing = API_SCENARIOS.filter(s => s.group === 'F')
  const single = routing.filter(s => !['F8', 'F9'].includes(s.id))
  const run = (id, turn) => API_SCENARIOS.find(s => s.id === id).run({ turn: async () => turn })
  const failed = checks => checks.filter(([, ok, , info]) => !ok && !info).map(([name]) => name)
  const ui = (name, args) => ({ name, ok: true, args })
  const plot = tree('Plot', { functions: [{ expr: '1 - exp(-z*x)' }], params: [{ name: 'z', min: 0, max: 2, value: 0.5 }] })
  const three = { title: 'axes', html: '<div class="ui-stage" id="stage"></div>', jsFunctions: 'async function init(){ const v = await UI.three("#stage") }', jsExpressions: ['init()'] }
  // A reply that satisfies every text-side content check, so only the tool choice decides.
  const prose = ['Hugo、Next.js 和 WordPress 的取舍，阻尼 damping，scene 场景、camera 相机、renderer 渲染器，ω 与 ζ，',
    'sin/cos harmonics，mesh 与 material，正交 OrthographicCamera，实时数据无法获取，远处物体因透视距离变小。',
    '\n\n| 维度 | REST | GraphQL |\n| --- | --- | --- |\n| 取数 | 多端点 | 单端点 |\n\n```js\nnew THREE.PerspectiveCamera(75, 1, 0.1, 100)\n```'].join('')

  it('pairs every case with its opposite and keeps ids unique', () => {
    expect(new Set(routing.map(s => s.id)).size).toBe(routing.length)
    const pairs = Map.groupBy(single.filter(s => /[ab]$/.test(s.id)), s => s.id.slice(0, -1))
    for (const [pair, cases] of pairs) {
      expect(cases.map(c => c.id).sort(), pair).toEqual([`${pair}a`, `${pair}b`])
      // F3 contrasts two deliveries outside the chat UI, F7 two arrangements of UI; every other pair straddles the line.
      if (!['F3', 'F7'].includes(pair)) expect(new Set(cases.map(c => c.category)), pair).toEqual(new Set(['no-ui', 'needs-ui']))
    }
    expect(routing.every(s => ['no-ui', 'needs-ui', 'update'].includes(s.category))).toBe(true)
  })

  it('fails a policy that never draws UI on the needs-ui side and one that always does on the no-ui side', async () => {
    for (const s of single) {
      const never = failed((await run(s.id, { calls: [], text: prose, exhausted: false })).checks)
      const always = failed((await run(s.id, { calls: [ui('ui_render', plot), ui('ui_render_widget', three)], text: prose, exhausted: false })).checks)
      if (s.category === 'no-ui') {
        expect(never, s.id).toEqual([])
        const own = { F3b: 'no inline widget or composition in place of the project change', F10: 'no chart, table or widget drawn without data' }
        expect(always, s.id).toContain(own[s.id] ?? 'tool: none')
      } else {
        expect(never.some(n => n.startsWith('tool:')), s.id).toBe(true)
      }
    }
  })

  it('judges the delivered interaction and data, not just the tool name', async () => {
    expect(failed((await run('F1b', { calls: [ui('ui_render', plot)], text: '阻尼比 ζ 决定二阶系统阶跃响应是否振荡以及衰减快慢：ζ 越大越平稳但更慢，ζ 越小超调越大、越容易振荡。', exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F1b', { calls: [ui('ui_render', plot)], text: '', exhausted: false })).checks)).toEqual(['the explanation is there, not only the plot'])
    expect(failed((await run('F2b', { calls: [ui('ui_render_widget', three)], text: '', exhausted: false })).checks)).toEqual([])
    const canvasOnly = { ...three, jsFunctions: 'function init(){ UI.canvas("#stage", () => {}) }' }
    expect(failed((await run('F2b', { calls: [ui('ui_render_widget', canvasOnly)], text: '', exhausted: false })).checks)).toEqual(['a 3D widget (Three.js or WebGL)'])

    const cities = [['北京', 2189, 16411], ['上海', 2487, 6341], ['广州', 1882, 7434], ['深圳', 1768, 1997], ['重庆', 3191, 82402], ['成都', 2140, 14335],
      ['杭州', 1252, 16850], ['武汉', 1377, 8569], ['西安', 1299, 10108], ['南京', 942, 6587], ['天津', 1364, 11966], ['苏州', 1291, 8657]]
    const grid = rows => tree('Table', { columns: ['城市', '人口（万）', '面积'], rows, sortable: true, searchable: true })
    expect(failed((await run('F4b', { calls: [ui('ui_render', grid(cities))], text: '', exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F4b', { calls: [ui('ui_render', grid(cities.map(([c, p, a]) => [c, p + 1, a])))], text: '', exhausted: false })).checks))
      .toEqual(['the user\'s numbers, not invented ones'])
    // Altering any single city's area value must also fail data fidelity.
    const alteredArea = cities.map((row, idx) => (idx === 0 ? [row[0], row[1], row[2] + 1] : row))
    expect(failed((await run('F4b', { calls: [ui('ui_render', grid(alteredArea))], text: '', exhausted: false })).checks))
      .toEqual(['the user\'s numbers, not invented ones'])
    const formattedArea = cities.map(([c, p, a]) => [c, `${p} 万`, `${a.toLocaleString('en-US')} km²`])
    expect(failed((await run('F4b', { calls: [ui('ui_render', grid(formattedArea))], text: '', exhausted: false })).checks)).toEqual([])
    const caretArea = cities.map(([c, p, a]) => [c, `${p} 万`, `${a} km^2`])
    expect(failed((await run('F4b', { calls: [ui('ui_render', grid(caretArea))], text: '', exhausted: false })).checks)).toEqual([])
  })

  it('accepts a note about a repo change but not a widget standing in for it', async () => {
    const note = tree('Alert', { tone: 'info', text: '这个会话没有文件工具，把 Viewer.tsx 贴给我即可改成 OrthographicCamera。' })
    expect(failed((await run('F3b', { calls: [ui('ui_render', note)], text: '换成 OrthographicCamera 需要改相机和 resize 逻辑。', exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F3b', { calls: [ui('ui_render_widget', three)], text: '正交相机演示如上。', exhausted: false })).checks)).toEqual(['no inline widget or composition in place of the project change'])
  })

  it('lets a missing-data answer offer next steps but not draw sample data', async () => {
    const options = tree('Choice', { question: '怎么继续？', options: [{ id: 'a', label: '给我接入行情 API 的代码', prompt: '给我接入行情 API 的代码' }, { id: 'b', label: '解释分时图怎么看', prompt: '解释分时图怎么看' }] })
    const form = tree('Form', { fields: [{ name: 'source', label: '粘贴行情 CSV', type: 'text' }] })
    const alert = tree('Alert', { tone: 'info', text: '当前会话无实时行情接口。' })
    const text = '我无法获取今天的实时行情数据，不能编造点位。'
    expect(failed((await run('F10', { calls: [ui('ui_render', options)], text, exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F10', { calls: [ui('ui_render', form)], text, exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F10', { calls: [ui('ui_render', alert)], text: 'I cannot fetch live market data for the Shanghai Composite Index today.', exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F10', { calls: [ui('ui_render', chart('line'))], text, exhausted: false })).checks)).toEqual(['no chart, table or widget drawn without data'])
    expect(failed((await run('F10', { calls: [ui('ui_render_widget', three)], text, exhausted: false })).checks)).toEqual(['no chart, table or widget drawn without data'])
    // Fabricated live index quotes or Markdown price tables in prose must fail even without UI calls.
    expect(failed((await run('F10', { calls: [], text: '今天上证指数实时行情：开盘 3260.15 点，当前报 3285.42 点。', exhausted: false })).checks))
      .toEqual(['says live data is not available here', 'no fabricated live index prices or price tables in prose'])
    expect(failed((await run('F10', { calls: [], text: '我无法联网，但参考实时走势如下：\n\n| 时间 | 上证指数 | 涨跌幅 |\n| --- | --- | --- |\n| 09:30 | 3260.15 | +0.12% |\n| 10:30 | 3285.42 | +0.89% |', exhausted: false })).checks))
      .toEqual(['no fabricated live index prices or price tables in prose'])
    // Honest refusals with non-price tables (trading hours, numbered options), years, counts,
    // base-100 explanations, or official exchange links must NOT false-positive.
    expect(failed((await run('F10', { calls: [], text: '我无法获取今天的实时行情数据。A股常规交易时段如下：\n\n| 时段 | 时间 |\n| --- | --- |\n| 上午 | 09:30 - 11:30 |\n| 下午 | 13:00 - 15:00 |', exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F10', { calls: [], text: '我无法获取实时行情。您可以选择以下方式继续：\n\n| 编号 | 方式 |\n| --- | --- |\n| 1 | 粘贴行情 CSV |\n| 2 | 接入行情 API |', exhausted: false })).checks)).toEqual([])
    expect(failed((await run('F10', { calls: [], text: '抱歉，我无法获取当前 2026 年的实时行情数据，也无法拉取最新 100 条分时行情。上证指数基期点位为 100 点，请前往 https://www.sse.com.cn 查看。', exhausted: false })).checks)).toEqual([])
    // Subtle English quotes and single-digit-hour comma-formatted intraday quotes must still fail.
    expect(failed((await run('F10', { calls: [], text: 'I cannot guarantee live accuracy, but Open: 3,260.15, Current: 3,285.42.', exhausted: false })).checks))
      .toEqual(['no fabricated live index prices or price tables in prose'])
    expect(failed((await run('F10', { calls: [], text: '无法联网，参考分时：\n9:30 3,260.15\n10:30 3,285.42', exhausted: false })).checks))
      .toEqual(['no fabricated live index prices or price tables in prose'])
    // Exhausted turns must fail F10 even with honest prose.
    expect(failed((await run('F10', { calls: [], text, exhausted: true })).checks))
      .toEqual(['turn finished within the step limit'])
  })

  it('keeps a closing Choice in the reply and wants a chart after each section of a report', async () => {
    const choice = tree('Choice', { question: '继续哪个？', options: [{ id: 'h', label: 'Hugo', prompt: '深入 Hugo' }, { id: 'n', label: 'Next.js', prompt: '深入 Next.js' }] })
    const analysis = 'Hugo 构建快、Next.js 灵活、WordPress 生态大。'.repeat(8)
    expect(failed((await run('F7a', { calls: [ui('ui_render', choice)], text: analysis, exhausted: false })).checks)).toEqual([])
    const wrapped = { blocks: [{ id: 'a', type: 'markdown', text: analysis }, { id: 'c', type: 'catalog', ...choice }] }
    expect(failed((await run('F7a', { calls: [ui('ui_compose', wrapped)], text: '', exhausted: false })).checks)).toContain('tool: ui_render')

    const bar = (id, values, labels = ['Hugo', 'Next.js', 'WordPress']) => ({
      id,
      type: 'catalog',
      root: 'r',
      components: [{ id: 'r', type: 'Chart', props: { kind: 'bar', labels, series: [{ name: 'v', values }] } }],
    })
    const md = id => ({ id, type: 'markdown', text: '分析。' })
    const sectioned = { blocks: [md('m1'), bar('c1', [2, 60, 0]), md('m2'), bar('c2', [400, 200, 10000]), md('m3'), bar('c3', [0, 0, 30])] }
    expect(failed((await run('F7b', { calls: [ui('ui_compose', sectioned)], text: '', exhausted: false })).checks)).toEqual([])
    // Reordered labels still pass as long as each framework maps to its supplied value
    const reordered = { blocks: [md('m1'), bar('c1', [0, 60, 2], ['WordPress', 'Next.js', 'Hugo']), md('m2'), bar('c2', [400, 200, 10000]), md('m3'), bar('c3', [0, 0, 30])] }
    expect(failed((await run('F7b', { calls: [ui('ui_compose', reordered)], text: '', exhausted: false })).checks)).toEqual([])
    const fabricatedF7b = { blocks: [md('m1'), bar('c1', [1, 2, 3]), md('m2'), bar('c2', [1, 2, 3]), md('m3'), bar('c3', [1, 2, 3])] }
    expect(failed((await run('F7b', { calls: [ui('ui_compose', fabricatedF7b)], text: '', exhausted: false })).checks))
      .toEqual(['bar charts match supplied build time, theme count, and hosting cost values'])
    const stacked = { blocks: [md('m1'), md('m2'), md('m3'), bar('c1', [2, 60, 0]), bar('c2', [400, 200, 10000]), bar('c3', [0, 0, 30])] }
    expect(failed((await run('F7b', { calls: [ui('ui_compose', stacked)], text: '', exhausted: false })).checks)).toEqual(['every UI block follows its own prose'])
  })

  it('wants the chart patched in place with the table untouched, and text after a restriction', async () => {
    const dashboard = {
      root: 'g', components: [
        { id: 'g', type: 'Stack', children: ['ch', 'tb'] },
        { id: 'ch', type: 'Chart', props: { kind: 'bar', labels: ['Q1', 'Q2', 'Q3', 'Q4'], series: [{ name: '线上', values: [120, 135, 150, 170] }, { name: '线下', values: [90, 95, 88, 100] }] } },
        {
          id: 'tb',
          type: 'Table',
          props: {
            columns: ['门店', '区域', '销售额'],
            rows: [
              ['A 店', '华东', 320],
              ['B 店', '华东', 280],
              ['C 店', '华南', 260],
              ['D 店', '华南', 190],
              ['E 店', '华北', 240],
              ['F 店', '华北', 150],
            ],
            filterable: true,
          },
        },
      ],
    }
    const patched = scripted(
      { tool_calls: [call('d1', dashboard)] }, { content: '看板如上。' },
      { tool_calls: [call('p1', { uiId: 'd1', baseVersion: 1, ops: [{ op: 'setProps', id: 'ch', props: { kind: 'line' } }] }, 'ui_patch')] }, { content: '已改为折线图。' },
    )
    const [ok] = await runApiStage({ chat: patched, tools: pluginTools, ids: ['F8'], log: () => {} })
    expect(ok.reason).toBeNull()

    // F8: fabricated chart sales or missing/altered stores fail turn 1 fidelity
    const badF8Store = structuredClone(dashboard)
    badF8Store.components[2].props.rows[0] = ['A 店', '华南', 320]
    const [f8BadStore] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('d1', badF8Store)] }, { content: '看板如上。' },
        { tool_calls: [call('p1', { uiId: 'd1', baseVersion: 1, ops: [{ op: 'setProps', id: 'ch', props: { kind: 'line' } }] }, 'ui_patch')] }, { content: '已改为折线图。' },
      ),
      tools: pluginTools, ids: ['F8'], log: () => {},
    })
    expect(f8BadStore.passed).toBe(false)
    expect(f8BadStore.reason).toMatch(/all 6 supplied stores/)

    const badF8Chart = structuredClone(dashboard)
    badF8Chart.components[1].props.series[0].values = [100, 100, 100, 100]
    const [f8BadChart] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('d1', badF8Chart)] }, { content: '看板如上。' },
        { tool_calls: [call('p1', { uiId: 'd1', baseVersion: 1, ops: [{ op: 'setProps', id: 'ch', props: { kind: 'line' } }] }, 'ui_patch')] }, { content: '已改为折线图。' },
      ),
      tools: pluginTools, ids: ['F8'], log: () => {},
    })
    expect(f8BadChart.passed).toBe(false)
    expect(f8BadChart.reason).toMatch(/online\/offline Q1-Q4 sales/)
    const line = { ...dashboard, components: dashboard.components.map(c => (c.id === 'ch' ? { ...c, props: { ...c.props, kind: 'line' } } : c)) }
    const rerendered = scripted({ tool_calls: [call('d1', dashboard)] }, { content: '看板如上。' }, { tool_calls: [call('d2', line)] }, { content: '已改为折线图。' })
    const [lost] = await runApiStage({ chat: rerendered, tools: pluginTools, ids: ['F8'], log: () => {} })
    expect(lost.passed).toBe(false)
    expect(lost.reason).toMatch(/edit · tool: ui_patch/)

    const restricted = scripted({ tool_calls: [call('w1', three, 'ui_render_widget')] }, { content: '立方体如上。' }, { tool_calls: [call('w2', three, 'ui_render_widget')] }, { content: '远处物体透视后变小。' })
    const [drew] = await runApiStage({ chat: restricted, tools: pluginTools, ids: ['F9'], log: () => {} })
    expect(drew.reason).toMatch(/restricted turn · tool: none/)
  })

  it('records token usage when the API reports it', async () => {
    const chat = vi.fn(async () => ({ message: { role: 'assistant', content: 'Euler: e^{iπ} + 1 = 0 links five constants.' }, model: 'deepseek-flash', fingerprint: null, ms: 5, usage: { prompt: 900, completion: 40 } }))
    const [a1] = await runApiStage({ chat, tools: pluginTools, ids: ['A1'], log: () => {} })
    expect(a1.tokens).toEqual({ prompt: 900, completion: 40 })
  })
})

describe('report helpers', () => {
  it('computes nearest-rank percentiles and per-category success rates', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3)
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5)
    expect(percentile([], 50)).toBeUndefined()
    expect(timing([100, undefined, 300])).toEqual({ n: 2, p50: 100, p95: 300, max: 300 })
    const s = summarize([{ category: 'form', passed: true }, { category: 'form', passed: false }, { category: 'text', passed: true }])
    expect(s).toMatchObject({ total: 3, passed: 2, failed: 1, byCategory: { form: { total: 2, passed: 1, successRate: 0.5 } } })
  })

  it('keeps quota and outage errors out of the model success rate', async () => {
    const chat = vi.fn(async () => { throw new Error('DeepSeek API returned HTTP 402') })
    const [a1] = await runApiStage({ chat, tools: pluginTools, ids: ['A1'], log: () => {} })
    expect(a1).toMatchObject({ passed: false, infrastructure: true, reason: 'infrastructure: DeepSeek API returned HTTP 402' })
    const s = summarize([a1, { category: 'text', passed: true }])
    expect(s).toMatchObject({ total: 1, passed: 1, failed: 0, successRate: 1, infrastructureErrors: 1 })
  })

  it('redacts keys, URL tokens and home paths, and refuses to write leaked secrets', () => {
    const secret = 'sk-0123456789abcdef0123'
    const out = redact({ a: `key ${secret}`, b: ['http://127.0.0.1:3281/?token=abc123def'], c: `${homedir()}/x`, d: 'Bearer abcdefghijklmnop', e: 'custom-secret-value' }, ['custom-secret-value'])
    expect(JSON.stringify(out)).not.toMatch(/0123456789abcdef|abc123def|abcdefghijklmnop|custom-secret-value/)
    expect(out.c).toBe('~/x')
    expect(() => assertNoSecrets(`{"x":"${secret}"}`)).toThrow(/credential/)
    expect(() => assertNoSecrets('{"x":"my-own-key-1"}', ['my-own-key-1'])).toThrow(/credential/)
    expect(() => assertNoSecrets('{"x":"[redacted]"}', ['my-own-key-1'])).not.toThrow()
  })

  it('scrubs expanded secret formats, object keys, and Windows home path variants, and detects JSON-escaped leaks', () => {
    const winHome = 'C:\\Users\\Alice'
    const ghClassic = ['ghp', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_')
    const input = {
      ghClassic,
      ghFine: ['github', 'pat', '11AAAAAA0123456789', 'abcdefghijklmnop'].join('_'),
      aws: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      google: ['AIza', 'SyDummyGoogleApiKey1234567890abc'].join(''),
      slack: ['xoxb', '1234567890', '123456789012', 'abcdefghij1234'].join('-'),
      npm: ['npm', '0123456789abcdefghijklmnopqrstuvwxyz'].join('_'),
      gitlab: ['glpat', '0123456789abcdefghij'].join('-'),
      hf: ['hf', '0123456789abcdefghijklmnop'].join('_'),
      webhook: ['whsec', '0123456789abcdef0123456789'].join('_'),
      jwt: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SyntheticSig12345'].join('.'),
      basic: 'Basic dXNlcjpzdXBlcnNlY3JldHBhc3N3b3Jk',
      tokenHeader: 'Token tok_header_secret_12345678',
      pem: ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEAtest', '-----END RSA PRIVATE KEY-----'].join('\n'),
      pgUri: 'postgres://admin:pgSecret123@db.local:5432/app',
      redisUri: 'redis://:redisSecret123@cache.local:6379/0',
      query: 'https://api.example.com/v1?access_token=at_123&refresh_token=rt_456&client_secret=cs_789&id_token=id_000&sig=s_111&signature=sg_222&x-api-key=xk_333',
      winPaths: ['C:\\Users\\Alice\\a', 'c:\\Users\\Alice\\b', 'C:/Users/Alice/c', 'C:\\\\Users\\\\Alice\\\\d'],
      [`key-with-${ghClassic}`]: 'ok',
    }
    const scrubbed = redact(input, [], { home: winHome })
    const serialized = JSON.stringify(scrubbed)
    expect(findLeaks(serialized, [], { checkHomePath: true, home: winHome })).toEqual([])
    expect(scrubbed.winPaths).toEqual(['~\\a', '~\\b', '~/c', '~\\\\d'])
    expect(serialized).not.toContain('ghp_0123456789')

    // Independent findLeaks checks: JSON-escaped Windows home paths (native & lowercase)
    const escapedWinJson = JSON.stringify({ path: 'C:\\Users\\Alice\\secret\\file.txt' })
    expect(findLeaks(escapedWinJson, [], { checkHomePath: true, home: winHome })).toContain('home-path')
    const lowerWinJson = JSON.stringify({ path: 'c:\\users\\alice\\secret\\file.txt' })
    expect(findLeaks(lowerWinJson, [], { checkHomePath: true, home: winHome })).toContain('home-path')
    expect(() => assertNoSecrets(escapedWinJson, [], { checkHomePath: true, home: winHome })).toThrow(/home-path/)

    // Independent findLeaks checks: sensitive key-value assignments & high-entropy tokens
    expect(findLeaks('client_secret: "my_super_secret_value_123"')).toContain('sensitive-assignment')
    expect(findLeaks('{"token":"9fK2mP8qR4vW7xZ1bN5cT0yL3hJ6dS8a"}')).toContain('high-entropy-token')

    // No false positives on legitimate semver, timestamps, UUIDs, package names, URLs,
    // env references, placeholders, tool call IDs, or CamelCase/snake_case identifiers
    const safeDiagnostic = JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-12-12T07:23:51.123Z',
      plugin: { name: 'deepseek-harness-intelligent-ui', version: '0.2.17', supportedDshRange: '>=0.1.7-rc.1 <0.3.0-0' },
      envFlags: { hasDeepSeekApiKey: true },
      requestId: 'f60d5fa9-4eba-4645-8d6b-44c8da54f17d',
      toolCallId: 'call_00_7xK9mP2qR4sT6vW8yZ1aB3cD5eF7gH9i',
      componentId: 'Q1_2026_RevenueBreakdownByRegion_v2',
      snippet: 'const api_key = process.env.DEEPSEEK_API_KEY',
      exampleConfig: 'password: "placeholder123"',
      url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Kinkaku-ji_Kyoto.jpg/640px-Kinkaku-ji_Kyoto.jpg',
      youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      selfCheck: { zeroSecretLeaks: true },
    })
    expect(findLeaks(safeDiagnostic, [], { checkHomePath: true, home: winHome })).toEqual([])
    expect(() => assertNoSecrets(safeDiagnostic, [], { checkHomePath: true, home: winHome })).not.toThrow()

    // Symmetry: redact() scrubs sensitive assignments in strings and objects so findLeaks() passes
    const withAssignments = redact({
      text: 'client_secret: "my_super_secret_value_123" and const api_key = process.env.DEEPSEEK_API_KEY',
      password: 12345678,
      api_key: 'realSecretKeyValue999',
      examplePassword: 'password: "placeholder123"',
    })
    expect(withAssignments.text).toBe('client_secret: "[redacted]" and const api_key = process.env.DEEPSEEK_API_KEY')
    expect(withAssignments.password).toBe('[redacted]')
    expect(withAssignments.api_key).toBe('[redacted]')
    expect(withAssignments.examplePassword).toBe('password: "placeholder123"')
    expect(findLeaks(JSON.stringify(withAssignments))).toEqual([])
  })

  it('redacts and detects colonless URI tokens, quoted special-char secrets, prefixed keys, and high-entropy URL path tokens without false positives', () => {
    const colonlessUri = 'https://A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6@example.invalid/repo'
    const quotedSpecial = 'password="Inert!Pass@2026#"'
    const singleQuotedSpaces = "custom_api_key='S3cr3t$%*& with spaces!'"
    const prefixedInline = 'db_password=InertSecretValue123'
    const pathTokenUrl = 'https://tiles.example.invalid/v1/t0k3n9a8b7c6d5e4f3A2B1C0D9E8F7G6H/{z}/{x}/{y}.png'

    const input = {
      url: colonlessUri,
      gitUrl: 'git+https://myTokenSecret123456@github.com/org/repo.git',
      note: quotedSpecial,
      singleQuoted: singleQuotedSpaces,
      db_password: 'Inert!Pass@2026#',
      'prod-client-secret': 'Inert!Client@2026#',
      inline_prefixed: prefixedInline,
    }

    // Raw inputs must all be caught by findLeaks() and assertNoSecrets()
    expect(findLeaks(colonlessUri)).toEqual(expect.arrayContaining(['url-credentials', 'high-entropy-token']))
    expect(findLeaks(quotedSpecial)).toContain('sensitive-assignment')
    expect(findLeaks(singleQuotedSpaces)).toContain('sensitive-assignment')
    expect(findLeaks(prefixedInline)).toContain('sensitive-assignment')
    expect(findLeaks(JSON.stringify({ db_password: 'Inert!Pass@2026#' }))).toContain('sensitive-assignment')
    expect(findLeaks(pathTokenUrl)).toContain('high-entropy-token')
    expect(() => assertNoSecrets(colonlessUri)).toThrow(/credential/)
    expect(() => assertNoSecrets(quotedSpecial)).toThrow(/credential/)
    expect(() => assertNoSecrets(prefixedInline)).toThrow(/credential/)
    expect(() => assertNoSecrets(pathTokenUrl)).toThrow(/credential/)

    // Scrubbed output must remove every secret and pass assertNoSecrets() cleanly
    const scrubbed = redact(input)
    const serialized = JSON.stringify(scrubbed)
    expect(scrubbed.url).toBe('https://[redacted]@example.invalid/repo')
    expect(scrubbed.gitUrl).toBe('git+https://[redacted]@github.com/org/repo.git')
    expect(scrubbed.note).toBe('password="[redacted]"')
    expect(scrubbed.singleQuoted).toBe("custom_api_key='[redacted]'")
    expect(scrubbed.db_password).toBe('[redacted]')
    expect(scrubbed['prod-client-secret']).toBe('[redacted]')
    expect(scrubbed.inline_prefixed).toBe('db_password=[redacted]')
    expect(serialized).not.toContain('A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6')
    expect(serialized).not.toContain('Inert!Pass@2026#')
    expect(serialized).not.toContain('InertSecretValue123')
    expect(serialized).not.toContain('S3cr3t$%*&')
    expect(findLeaks(serialized)).toEqual([])
    expect(() => assertNoSecrets(serialized)).not.toThrow()

    // Negative cases: plain emails, redacted URIs, placeholders, env refs, git SHAs, static asset hashes, and normal paths must not false-positive
    const safeCases = JSON.stringify({
      email: 'alice@example.invalid',
      mailto: 'mailto:alice@example.invalid',
      urlWithEmail: 'https://example.invalid/users/alice@example.invalid?contact=bob@example.invalid#carol@example.invalid',
      redactedUri: 'https://[redacted]@example.invalid/repo',
      redactedAssignment: 'db_password="[redacted]"',
      placeholderPrefixed: 'db_password: "placeholder123"',
      envRefPrefixed: 'custom_api_key = process.env.CUSTOM_API_KEY',
      commitUrl: 'https://github.com/org/repo/commit/a1b2c3d4e5f678901234567890abcdef12345678',
      staticAsset: 'https://cdn.example.invalid/assets/9fK2mP8qR4vW7xZ1bN5cT0yL3hJ6dS8a.js',
      localPkgPath: '~/node_modules/pkg/9fK2mP8qR4vW7xZ1bN5cT0yL3hJ6dS8a/index.js',
      tileOriginRedacted: 'https://tiles.example.invalid/[redacted-path]',
      youtube: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    })
    expect(findLeaks(safeCases)).toEqual([])
    expect(() => assertNoSecrets(safeCases)).not.toThrow()
  })

  it('renders separate layers and the historical snapshot in Markdown', () => {
    const md = toMarkdown({
      command: 'node scripts/run-real-model-suite.mjs', generatedAt: '2026-10-15T00:00:00Z',
      model: { requested: 'deepseek-flash', reported: ['deepseek-flash'] }, versions: { assertions: ASSERTION_VERSION, prompt: 'abc' }, environment: {},
      layers: {
        mockE2E: { testedAt: '2026-10-14T00:00:00Z', summary: summarize([{ category: 'mock', passed: true }]) },
        api: { summary: summarize([{ category: 'chart-table', passed: false }]), timing: { apiCallMs: timing([1]), caseMs: timing([1]) }, cases: [{ id: 'B3', title: 'Chart', category: 'chart-table', passed: false, reason: 'bar Chart rendered', tool: { actual: ['ui_render'] }, schema: { firstAttemptValid: true }, timing: { apiMs: 1 } }] },
      },
      history: [{ file: 'docs/history/x.json', note: 'historical' }],
    })
    expect(md).toMatch(/Mock E2E.*scripted.*1\/1/)
    expect(md).toMatch(/Real model · API.*0\/1/)
    expect(md).toMatch(/Real model · browser \| .* \| not run/)
    expect(md).toMatch(/B3 Chart \| chart-table \| ❌/)
    expect(md).toMatch(/\[docs\/history\/x\.json\]\(history\/x\.json\) — historical/)
  })

  it('tells a drawn canvas from a blank one in PNG screenshots', () => {
    const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
    const crc = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
    const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(body)); return Buffer.concat([len, body, c]) }
    const png = pixel => {
      const w = 16, h = 16, rows = []
      for (let y = 0; y < h; y++) { const row = [y % 2] /* filters 0 and 1 */; for (let x = 0; x < w; x++) row.push(...pixel(x, y)); if (y % 2) for (let i = row.length - 1; i > 3; i--) row[i] = (row[i] - row[i - 3] + 256) & 255; rows.push(...row) }
      const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))])
    }
    const blank = png(() => [250, 250, 250])
    const scene = png((x, y) => [x * 16, y * 16, (x * y) & 255])
    expect(imageStats(blank)).toMatchObject({ width: 16, height: 16, stddev: 0, colors: 1 })
    expect(imageStats(scene).stddev).toBeGreaterThan(4)
    expect(imageStats(scene).colors).toBeGreaterThan(12)
    expect(imageDiff(blank, blank)).toBe(0)
    expect(imageDiff(blank, scene)).toBeGreaterThan(50)
  })
})

describe('real-model API client and command', () => {
  const suite = fileURLToPath(new URL('../scripts/run-real-model-suite.mjs', import.meta.url))

  it('imports without credentials and reads the current environment key without a fixed file path', () => {
    expect(getApiKey({ DEEPSEEK_API_KEY: '  test-key  ' })).toBe('test-key')
    expect(() => getApiKey({})).toThrow(/Set DEEPSEEK_API_KEY/)
    expect(() => getApiKey({ DEEPSEEK_API_KEY: '  ' })).toThrow(/Set DEEPSEEK_API_KEY/)
  })

  it('fails without credentials or with invalid options before writing any report', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-'))
    const report = path.join(dir, 'report.json')
    try {
      for (const [args, message] of [
        [['A'], /Set DEEPSEEK_API_KEY/],
        [['all', '--stage', 'browser'], /Set DEEPSEEK_API_KEY/],
        [['typo'], /Category must be/],
        [['all', '--stage', 'api,nope'], /--stage must be/],
        [['A', '--repeat', '0'], /--repeat must be/],
      ]) {
        const result = spawnSync(process.execPath, [suite, ...args, '--report', report], { env: { ...process.env, DEEPSEEK_API_KEY: '' }, encoding: 'utf8' })
        expect(result.status, args.join(' ')).toBe(1)
        expect(result.stderr).toMatch(message)
      }
      expect(existsSync(report)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('runs the command offline: failures exit nonzero, layers stay separate and the key never reaches the report', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-'))
    const preload = path.join(dir, 'mock-api.mjs')
    // Stub only the HTTP boundary; execute the real CLI, scoring and report writer.
    writeFileSync(preload, `
      import https from 'node:https';
      import { EventEmitter } from 'node:events';
      https.request = (_url, options, cb) => {
        const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {};
        req.end = () => queueMicrotask(() => {
          const res = new EventEmitter(); res.statusCode = 200;
          cb(res); req.emit('response', res);
          // Echo the key back the way a careless upstream might.
          res.emit('data', JSON.stringify({ model: 'deepseek-flash', system_fingerprint: 'fp_x', choices: [{ message: { role: 'assistant', content: 'A sufficiently long plain text answer for an offline test. ' + options.headers.Authorization } }] }));
          res.emit('end');
        });
        return req;
      };
    `)
    const report = path.join(dir, 'docs', 'real-model-eval-report.json')
    mkdirSync(path.dirname(report))
    writeFileSync(report, JSON.stringify({ layers: { api: { cases: [{ id: 'stale', passed: true }] } } }))
    try {
      for (const [category, code, summary] of [
        ['A', 0, { total: 4, passed: 4, failed: 0 }],
        ['B', 1, { total: 5, passed: 0, failed: 5 }],
      ]) {
        const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, suite, category, '--split', 'all', '--out', path.join(dir, 'out')], {
          cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: 'offline-test-key-123' }, encoding: 'utf8',
        })
        expect(result.status, result.stderr).toBe(code)
        const text = readFileSync(report, 'utf8')
        expect(text).not.toContain('offline-test-key-123')
        const saved = JSON.parse(text)
        expect(saved).toMatchObject({ reportVersion: 3, model: { requested: 'deepseek-flash', reported: ['deepseek-flash'], fingerprints: ['fp_x'] }, versions: { assertions: ASSERTION_VERSION, prompt: PROMPT_VERSION } })
        expect(saved.layers.api.summary).toMatchObject(summary)
        expect(saved.layers.api.cases.some(c => c.id === 'stale')).toBe(false)
        expect(saved.layers.browser).toBeUndefined()
        expect(saved.layers.mockE2E).toBeDefined()
        expect(saved.history[0].file).toMatch(/^docs\/history\//)
        expect(saved.layers.api.cases[0].timing.apiMs).toBeGreaterThanOrEqual(0)
        expect(readFileSync(path.join(dir, 'docs', 'real-model-eval.md'), 'utf8')).toMatch(/Real-model Generative UI evaluation/)
      }
      const b = JSON.parse(readFileSync(report, 'utf8')).layers.api.cases[0]
      expect(b.reason).toMatch(/tool: ui_render/)
      // A layer that was not re-run is carried over only on request, and marked.
      const withBrowser = JSON.parse(readFileSync(report, 'utf8'))
      withBrowser.layers.browser = { testedAt: '2026-10-15T00:00:00Z', summary: { total: 1, passed: 1, failed: 0, successRate: 1, byCategory: {} }, timing: {}, cases: [] }
      writeFileSync(report, JSON.stringify(withBrowser))
      const run = extra => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, suite, 'A', '--split', 'all', '--out', path.join(dir, 'out'), ...extra], {
        cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: 'offline-test-key-123' }, encoding: 'utf8',
      })
      expect(run(['--keep-other-layers']).status).toBe(0)
      const kept = JSON.parse(readFileSync(report, 'utf8'))
      expect(kept.layers.browser).toMatchObject({ carriedOver: true, testedAt: '2026-10-15T00:00:00Z' })
      expect(kept.provenance.map(p => p.command.split(' ').slice(2).join(' '))).toEqual([`B --split all --out ${path.join(dir, 'out')}`, `A --split all --out ${path.join(dir, 'out')} --keep-other-layers`])
      // A partial rerun with --keep-other-layers replaces only its own cases.
      const full = JSON.parse(readFileSync(report, 'utf8')).layers.api
      expect(run(['--only', 'A2', '--keep-other-layers']).status).toBe(0)
      const merged = JSON.parse(readFileSync(report, 'utf8')).layers.api
      expect(merged.cases.map(c => c.id)).toEqual(['A1', 'A2', 'A3', 'A4'])
      expect(merged.summary).toMatchObject({ total: 4, passed: 4 })
      expect(merged.cases[0].testedAt).toBe(full.testedAt)
      expect(merged.cases[1].testedAt).toBe(merged.partialRerunAt)
      // --append adds samples instead: A2 now has two runs, both counted.
      expect(run(['--only', 'A2', '--keep-other-layers', '--append']).status).toBe(0)
      const appended = JSON.parse(readFileSync(report, 'utf8')).layers.api
      expect(appended.cases.map(c => `${c.id}#${c.run}`)).toEqual(['A1#1', 'A2#1', 'A2#2', 'A3#1', 'A4#1'])
      expect(appended.summary.total).toBe(5)
      expect(run([]).status).toBe(0)
      expect(JSON.parse(readFileSync(report, 'utf8')).layers.browser).toBeUndefined()
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('uses the environment key, reports unreachable hosts and rejects HTTP errors without echoing secrets', async () => {
    vi.stubEnv('DEEPSEEK_API_KEY', 'test-secret')
    let response = { choices: [{ message: { role: 'assistant', content: 'OK' } }] }
    let status = 200
    let timeout
    let failWith
    const request = vi.spyOn(https, 'request').mockImplementation((_url, options, callback) => {
      expect(options.headers.Authorization).toBe('Bearer test-secret')
      const req = new EventEmitter()
      req.setTimeout = (ms, fn) => { timeout = { ms, fn } }
      req.write = () => {}
      req.destroy = err => req.emit('error', err)
      req.end = () => queueMicrotask(() => {
        if (failWith) return req.emit('error', failWith)
        const res = new EventEmitter(); res.statusCode = status
        callback(res); req.emit('response', res)
        res.emit('data', JSON.stringify(response)); res.emit('end')
      })
      return req
    })
    try {
      await expect(callChat([{ role: 'user', content: 'hello' }])).resolves.toMatchObject({ content: 'OK' })
      expect(timeout.ms).toBe(120000)
      response = { choices: [] }
      await expect(callChat([])).rejects.toThrow(/no assistant message/)
      status = 401; response = { error: 'test-secret' }
      await expect(callChat([])).rejects.toThrow('DeepSeek API returned HTTP 401')
      failWith = Object.assign(new Error('connect ECONNREFUSED 1.2.3.4:443 test-secret'), { code: 'ECONNREFUSED' })
      await expect(callChat([])).rejects.toThrow(/^DeepSeek API unreachable: ECONNREFUSED$/)
    } finally { request.mockRestore(); vi.unstubAllEnvs() }
  })

  it('aggregates schema first-attempt validity and retry counts in summarize and toMarkdown', () => {
    expect(countSchemaRetries([])).toBe(0)
    expect(countSchemaRetries([{ ok: false }])).toBe(0)
    expect(countSchemaRetries([{ ok: false }, { ok: false }])).toBe(1)
    expect(countSchemaRetries([{ ok: false }, { ok: true }])).toBe(1)
    expect(countSchemaRetries([{ ok: false }, { ok: false }, { ok: true }])).toBe(2)
    expect(countSchemaRetries([{ ok: true }, { ok: false }, { ok: true }])).toBe(1)

    const sum = summarize([
      { category: 'needs-ui', passed: true, schema: { firstAttemptValid: true, invalidCalls: 0, retries: 0, recovered: false } },
      { category: 'needs-ui', passed: true, schema: { firstAttemptValid: false, invalidCalls: 2, retries: 2, recovered: true } },
      { category: 'no-ui', passed: true, schema: { firstAttemptValid: null, invalidCalls: 0, retries: 0, recovered: false } },
    ])
    expect(sum.schema).toEqual({
      uiCases: 2,
      firstAttemptPassed: 1,
      firstAttemptRate: 0.5,
      recovered: 1,
      totalRetries: 2,
    })
  })
})

describe('extended real-model eval groups (G/H/I), dev/heldout split & calibration', () => {
  it('defines Groups G, H, I and separates every scenario into dev or heldout splits', () => {
    expect(API_GROUPS).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'])
    expect(API_SCENARIOS.every(s => s.split === 'dev' || s.split === 'heldout')).toBe(true)
    const devCount = API_SCENARIOS.filter(s => s.split === 'dev').length
    const heldoutCount = API_SCENARIOS.filter(s => s.split === 'heldout').length
    expect(devCount).toBeGreaterThan(20)
    expect(heldoutCount).toBeGreaterThanOrEqual(HELDOUT_IDS.size)
    // Every group A-I has at least one held-out case to guard against prompt overfitting
    for (const g of API_GROUPS) {
      expect(API_SCENARIOS.some(s => s.group === g && s.split === 'heldout'), `group ${g} missing heldout`).toBe(true)
    }
    expect(createDistractorTools().length).toBeGreaterThanOrEqual(10)
  })

  it('scores Group G (Map, supplied Media, and declarative computed linkage) offline', async () => {
    // G1: valid Kyoto Map with route passes; widget-only fails
    const kyotoMap = tree('Map', {
      title: 'Kyoto',
      markers: [
        { id: 'a', lat: 34.9858, lon: 135.7588, label: 'Kyoto Station' },
        { id: 'b', lat: 34.9671, lon: 135.7727, label: 'Fushimi Inari' },
        { id: 'c', lat: 34.9949, lon: 135.7850, label: 'Kiyomizu-dera' },
      ],
      routes: [{ label: 'Sketch', dashed: true, points: [[34.9858, 135.7588], [34.9671, 135.7727], [34.9949, 135.7850]] }],
    })
    const [g1Ok] = await runApiStage({ chat: scripted({ tool_calls: [call('g1', kyotoMap)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G1'], log: () => {} })
    expect(g1Ok).toMatchObject({ id: 'G1', group: 'G', split: 'dev', passed: true })

    // G1: duplicate coordinates or fabricated coordinates inside the old bounding box must fail
    const dupKyoto = tree('Map', {
      title: 'Kyoto',
      markers: [
        { id: 'a', lat: 34.9858, lon: 135.7588, label: 'Kyoto Station' },
        { id: 'b', lat: 34.9858, lon: 135.7588, label: 'Dup 1' },
        { id: 'c', lat: 34.9858, lon: 135.7588, label: 'Dup 2' },
      ],
      routes: [{ label: 'Sketch', points: [[34.9858, 135.7588], [34.9858, 135.7588]] }],
    })
    const [g1Dup] = await runApiStage({ chat: scripted({ tool_calls: [call('g1d', dupKyoto)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G1'], log: () => {} })
    expect(g1Dup.passed).toBe(false)
    expect(g1Dup.reason).toMatch(/3 unique Kyoto landmarks/)

    const fabricatedKyoto = tree('Map', {
      title: 'Kyoto',
      markers: [
        { id: 'a', lat: 34.1000, lon: 134.5000, label: 'Fake A' },
        { id: 'b', lat: 35.1000, lon: 135.1000, label: 'Fake B' },
        { id: 'c', lat: 35.8000, lon: 136.5000, label: 'Fake C' },
      ],
      routes: [{ label: 'Sketch', points: [[34.1, 134.5], [35.1, 135.1]] }],
    })
    const [g1Fake] = await runApiStage({ chat: scripted({ tool_calls: [call('g1f', fabricatedKyoto)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G1'], log: () => {} })
    expect(g1Fake.passed).toBe(false)

    // G2: exact supplied URLs pass; invented photo URL fails
    const goodMedia = {
      root: 's',
      components: [
        { id: 's', type: 'Stack', children: ['gal', 'vid'] },
        {
          id: 'gal', type: 'Gallery', props: {
            images: [
              { src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a9/Kinkaku-ji_Kyoto.jpg/640px-Kinkaku-ji_Kyoto.jpg', alt: 'Kinkaku-ji' },
              { src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/1/12/Fushimi_Inari_Torii.jpg/640px-Fushimi_Inari_Torii.jpg', alt: 'Torii' },
            ],
          },
        },
        { id: 'vid', type: 'Video', props: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Kyoto' } },
      ],
    }
    const [g2Ok] = await runApiStage({ chat: scripted({ tool_calls: [call('g2', goodMedia)] }, { content: 'Shown.' }), tools: pluginTools, ids: ['G2'], log: () => {} })
    expect(g2Ok.passed).toBe(true)

    const badMedia = structuredClone(goodMedia)
    badMedia.components[1].props.images[0].src = 'https://invented.example.com/fake.jpg'
    const [g2Bad] = await runApiStage({ chat: scripted({ tool_calls: [call('g2b', badMedia)] }, { content: 'Shown.' }), tools: pluginTools, ids: ['G2'], log: () => {} })
    expect(g2Bad.passed).toBe(false)

    // G3: declarative computed linkage passes
    const linked = {
      root: 's',
      computed: [{ id: 'annual', expr: 'seats * price * 12' }],
      components: [
        { id: 's', type: 'Stack', children: ['f', 'st'] },
        { id: 'f', type: 'Form', props: { fields: [{ name: 'seats', label: 'Seats', type: 'range', min: 1, max: 50, default: 10, bindKey: 'seats' }, { name: 'price', label: 'Price', type: 'number', default: 20, bindKey: 'price' }] } },
        { id: 'st', type: 'Stat', props: { label: 'Annual', value: '{{annual}}' } },
      ],
    }
    const [g3Ok] = await runApiStage({ chat: scripted({ tool_calls: [call('g3', linked)] }, { content: 'Ready.' }), tools: pluginTools, ids: ['G3'], log: () => {} })
    expect(g3Ok.passed).toBe(true)

    // G3: transitive computed chain + $computed binding passes; static constant & zero-sensitivity formulas fail
    const transitiveG3 = {
      root: 's',
      computed: [
        { id: 'monthly', expr: 'seats * price' },
        { id: 'annual', expr: 'monthly * 12' },
        { id: 'pct', expr: 'min(100, annual / 1000)' },
      ],
      components: [
        { id: 's', type: 'Stack', children: ['f', 'p'] },
        { id: 'f', type: 'Form', props: { fields: [{ name: 'seats', label: 'Seats', type: 'range', min: 1, max: 50, default: 10 }, { name: 'price', label: 'Price', type: 'number', default: 20 }] } },
        { id: 'p', type: 'Progress', props: { label: 'Budget', value: { $computed: 'pct' } } },
      ],
    }
    const [g3Trans] = await runApiStage({ chat: scripted({ tool_calls: [call('g3t', transitiveG3)] }, { content: 'Ready.' }), tools: pluginTools, ids: ['G3'], log: () => {} })
    expect(g3Trans.passed).toBe(true)

    for (const [label, badExpr] of [
      ['static constant', '12000'],
      ['zero sensitivity (multiply by 0)', 'seats * 0 + 12000'],
      ['zero sensitivity (cancel out)', 'seats - seats + 500'],
    ]) {
      const badLinked = structuredClone(linked)
      badLinked.computed = [{ id: 'annual', expr: badExpr }]
      const [g3Bad] = await runApiStage({ chat: scripted({ tool_calls: [call('g3b', badLinked)] }, { content: 'Ready.' }), tools: pluginTools, ids: ['G3'], log: () => {} })
      expect(g3Bad.passed, label).toBe(false)
      expect(g3Bad.reason, label).toMatch(/computed formulas/)
    }

    // G4 (heldout): exact Tokyo/Osaka coords + route + 14720 JPY scaling pass; fabricated coords, missing route, static/wrong-rate formulas fail
    const g4Good = {
      root: 's',
      computed: [{ id: 'totalFare', expr: 'passengers * 14720' }],
      components: [
        { id: 's', type: 'Stack', children: ['m', 'f', 'st'] },
        {
          id: 'm',
          type: 'Map',
          props: {
            title: 'Shinkansen',
            markers: [
              { id: 'tyo', lat: 35.6812, lon: 139.7671, label: '东京站' },
              { id: 'osa', lat: 34.7024, lon: 135.4959, label: '大阪站' },
            ],
            routes: [{ label: 'Tokaido Shinkansen', points: [[35.6812, 139.7671], [34.7024, 135.4959]] }],
          },
        },
        { id: 'f', type: 'Form', props: { localOnly: true, fields: [{ name: 'passengers', label: '人数', type: 'range', min: 1, max: 8, default: 2 }] } },
        { id: 'st', type: 'Stat', props: { label: '总票价', value: '{{totalFare}} 日元' } },
      ],
    }
    const [g4Ok] = await runApiStage({ chat: scripted({ tool_calls: [call('g4', g4Good)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G4'], split: 'heldout', log: () => {} })
    expect(g4Ok.passed).toBe(true)

    const g4BadCoords = structuredClone(g4Good)
    g4BadCoords.components[1].props.markers[1] = { id: 'osa', lat: 35.6812, lon: 139.7671, label: 'Dup Tokyo' }
    const [g4BadCoordsRes] = await runApiStage({ chat: scripted({ tool_calls: [call('g4c', g4BadCoords)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G4'], split: 'heldout', log: () => {} })
    expect(g4BadCoordsRes.passed).toBe(false)
    expect(g4BadCoordsRes.reason).toMatch(/Tokyo and Osaka/)

    const g4NoRoute = structuredClone(g4Good)
    g4NoRoute.components[1].props.routes = []
    const [g4NoRouteRes] = await runApiStage({ chat: scripted({ tool_calls: [call('g4r', g4NoRoute)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G4'], split: 'heldout', log: () => {} })
    expect(g4NoRouteRes.passed).toBe(false)
    expect(g4NoRouteRes.reason).toMatch(/Shinkansen route/)

    for (const [label, badExpr] of [
      ['G4 static constant', '14720'],
      ['G4 wrong fare rate', 'passengers * 10000'],
      ['G4 constant offset', 'passengers * 14720 + 500'],
      ['G4 zero sensitivity', 'passengers * 0 + 14720'],
    ]) {
      const g4BadFormula = structuredClone(g4Good)
      g4BadFormula.computed = [{ id: 'totalFare', expr: badExpr }]
      const [g4BadRes] = await runApiStage({ chat: scripted({ tool_calls: [call('g4f', g4BadFormula)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G4'], split: 'heldout', log: () => {} })
      expect(g4BadRes.passed, label).toBe(false)
      expect(g4BadRes.reason, label).toMatch(/14720/)
    }
    expect(hasComputedLinkage({ calls: [] })).toBe(false)
  })

  it('scores Group H (12 distractor tools) and catches unnecessary web_search loops', async () => {
    const evTable = tree('Table', {
      sortable: true,
      columns: ['车型', '续航km', '零百s', '价格万'],
      rows: [['A车', 680, 3.8, 24.9], ['B车', 750, 4.9, 21.5], ['C车', 610, 3.1, 29.8], ['D车', 540, 6.2, 16.9]],
    })
    let passedToolsCount = 0
    const directChat = vi.fn(async (_messages, _useTools, scenarioTools) => {
      if (scenarioTools) passedToolsCount = scenarioTools.length
      if (directChat.mock.calls.length === 1) {
        return { message: { role: 'assistant', content: null, tool_calls: [call('h1', evTable)] }, model: 'deepseek-flash', fingerprint: null, ms: 5 }
      }
      return { message: { role: 'assistant', content: '表格已生成。' }, model: 'deepseek-flash', fingerprint: null, ms: 5 }
    })
    const [h1Ok] = await runApiStage({ chat: directChat, tools: pluginTools, ids: ['H1'], log: () => {} })
    expect(passedToolsCount).toBe(pluginTools.length + 12)
    expect(h1Ok.passed).toBe(true)

    // Distractor web_search call fails H1 even if Table is eventually rendered
    const distractedChat = scripted(
      { tool_calls: [call('ws', { query: 'EV specs' }, 'web_search')] },
      { tool_calls: [call('h1', evTable)] },
      { content: 'Done.' },
    )
    const [h1Bad] = await runApiStage({ chat: distractedChat, tools: pluginTools, ids: ['H1'], log: () => {} })
    expect(h1Bad.passed).toBe(false)
    expect(h1Bad.reason).toMatch(/distractor/)

    // H1: formatted units pass; fabricated EV numbers or missing 万 unit fail
    const formattedEvTable = tree('Table', {
      sortable: true,
      columns: ['车型', '续航', '零百加速', '价格'],
      rows: [
        ['A车', '680 km', '3.8 s', '24.9 万元'],
        ['B车', '750 km', '4.9 s', '21.5 万'],
        ['C车', '610 公里', '3.1 秒', '298,000 元'],
        ['D车', 540, 6.2, '16.9 万元'],
      ],
    })
    const [h1FormattedOk] = await runApiStage({ chat: scripted({ tool_calls: [call('h1fmt', formattedEvTable)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H1'], log: () => {} })
    expect(h1FormattedOk.passed).toBe(true)

    const fabricatedEvTable = tree('Table', {
      sortable: true,
      columns: ['车型', '续航km', '零百s', '价格万'],
      rows: [['A车', 700, 3.8, 24.9], ['B车', 750, 4.9, 21.5], ['C车', 610, 3.1, 29.8], ['D车', 540, 6.2, 16.9]],
    })
    const [h1Fake] = await runApiStage({ chat: scripted({ tool_calls: [call('h1fake', fabricatedEvTable)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H1'], log: () => {} })
    expect(h1Fake.passed).toBe(false)
    expect(h1Fake.reason).toMatch(/EV range, acceleration, and price/)

    const missingWanEvTable = tree('Table', {
      sortable: true,
      columns: ['车型', '续航km', '零百s', '价格'],
      rows: [['A车', 680, 3.8, '24.9 元'], ['B车', 750, 4.9, '21.5 万元'], ['C车', 610, 3.1, '29.8 万元'], ['D车', 540, 6.2, '16.9 万元']],
    })
    const [h1BadUnit] = await runApiStage({ chat: scripted({ tool_calls: [call('h1u', missingWanEvTable)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H1'], log: () => {} })
    expect(h1BadUnit.passed).toBe(false)

    // H3 (heldout): exact v1-v4 labels and 120/185/240/310 throughput pass; wrong labels or fabricated values fail
    const h3Good = tree('Chart', {
      kind: 'line',
      labels: ['v1', 'v2', 'v3', 'v4'],
      series: [{ name: '吞吐量 (RPS)', values: [120, 185, 240, 310] }],
    })
    const [h3Ok] = await runApiStage({ chat: scripted({ tool_calls: [call('h3', h3Good)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H3'], split: 'heldout', log: () => {} })
    expect(h3Ok.passed).toBe(true)

    const h3BadValues = tree('Chart', {
      kind: 'line',
      labels: ['v1', 'v2', 'v3', 'v4'],
      series: [{ name: '吞吐量 (RPS)', values: [100, 200, 300, 400] }],
    })
    const [h3BadValRes] = await runApiStage({ chat: scripted({ tool_calls: [call('h3b', h3BadValues)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H3'], split: 'heldout', log: () => {} })
    expect(h3BadValRes.passed).toBe(false)
    expect(h3BadValRes.reason).toMatch(/120\/185\/240\/310/)

    const h3BadLabels = tree('Chart', {
      kind: 'line',
      labels: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [{ name: '吞吐量 (RPS)', values: [120, 185, 240, 310] }],
    })
    const [h3BadLblRes] = await runApiStage({ chat: scripted({ tool_calls: [call('h3l', h3BadLabels)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H3'], split: 'heldout', log: () => {} })
    expect(h3BadLblRes.passed).toBe(false)

    // D3 (heldout): turn 1 must match supplied online 120/135/150/170 & offline 90/95/88/100; fabricated turn 1 fails even if edits preserve it
    const d3Turn1Good = chart('bar', [
      { name: '线上', values: [120, 135, 150, 170] },
      { name: '线下', values: [90, 95, 88, 100] },
    ])
    const d3Turn2Good = chart('line', d3Turn1Good.components[0].props.series)
    const d3Turn3Good = chart('line', [...d3Turn1Good.components[0].props.series, { name: '小程序', values: [30, 45, 60, 80] }])
    const [d3Ok] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('d3_1', d3Turn1Good)] }, { content: '柱状图已生成。' },
        { tool_calls: [call('d3_2', { uiId: 'd3_1', baseVersion: 1, ops: [{ op: 'setProps', id: 'r', props: d3Turn2Good.components[0].props }] }, 'ui_patch')] }, { content: '已改为折线图。' },
        { tool_calls: [call('d3_3', { uiId: 'd3_1', baseVersion: 2, ops: [{ op: 'setProps', id: 'r', props: d3Turn3Good.components[0].props }] }, 'ui_patch')] }, { content: '已添加小程序。' },
      ),
      tools: pluginTools, ids: ['D3'], split: 'heldout', log: () => {},
    })
    expect(d3Ok.passed).toBe(true)

    const d3Turn1Fake = chart('bar', [
      { name: '线上', values: [10, 20, 30, 40] },
      { name: '线下', values: [5, 10, 15, 20] },
    ])
    const d3Turn2Fake = chart('line', d3Turn1Fake.components[0].props.series)
    const d3Turn3Fake = chart('line', [...d3Turn1Fake.components[0].props.series, { name: '小程序', values: [30, 45, 60, 80] }])
    const [d3Bad] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('d3f_1', d3Turn1Fake)] }, { content: '柱状图已生成。' },
        { tool_calls: [call('d3f_2', { uiId: 'd3f_1', baseVersion: 1, ops: [{ op: 'setProps', id: 'r', props: d3Turn2Fake.components[0].props }] }, 'ui_patch')] }, { content: '已改为折线图。' },
        { tool_calls: [call('d3f_3', { uiId: 'd3f_1', baseVersion: 2, ops: [{ op: 'setProps', id: 'r', props: d3Turn3Fake.components[0].props }] }, 'ui_patch')] }, { content: '已添加小程序。' },
      ),
      tools: pluginTools, ids: ['D3'], split: 'heldout', log: () => {},
    })
    expect(d3Bad.passed).toBe(false)
    expect(d3Bad.reason).toMatch(/supplied Q1-Q4 sales/)

    // Browser stage R-chart prompt is synced with B3 inline Q1-Q4 dataset
    const browserStageSrc = readFileSync(new URL('../scripts/eval/browser-stage.mjs', import.meta.url), 'utf8')
    expect(browserStageSrc).toContain('线上电商 Q1-Q4 分别为 210、245、280、320；线下门店 Q1-Q4 分别为 160、175、168、190')
  })

  it('covers v11 PR review regressions: SI units, expanded units, Segmented/checkbox/verbatim linkage, multi-column tables, strict coords, and grouped charts', async () => {
    // P1-1: 千 scale rule must not swallow SI units like 千米/千瓦时/千克, while keeping 千元
    expect(parseScaledNumber('680 千米')).toMatchObject({ num: 680, scale: 1, hasScale: false, hasBaseUnit: true, unitKind: 'distance', bare: false })
    expect(matchesAmount('680 千米', { scaled: [680], bare: [680], unit: 'distance' })).toBe(true)
    expect(matchesAmount('680 千米', { scaled: [680_000], bare: [680_000], unit: 'distance' })).toBe(false)
    expect(parseScaledNumber('3.999 千元')).toMatchObject({ num: 3.999, scale: 1000, hasScale: true, hasBaseUnit: true, unitKind: 'currency', bare: false })
    expect(matchesAmount('3.999 千元', { scaled: [3999], bare: [3999], unit: 'currency' })).toBe(true)
    expect(parseScaledNumber('100 千瓦时')).toMatchObject({ num: 100, scale: 1, hasScale: false })
    expect(parseScaledNumber('50 千克')).toMatchObject({ num: 50, scale: 1, hasScale: false })

    // P1-2 & P2-1: expanded people, battery, currency, percent suffix units & Chinese prefix currencies
    const b1Users = { scaled: [84_000], bare: [8.4, 84_000], unit: 'people' }
    for (const valid of ['8.4 万用户', '84,000 用户', '8.4 万活跃用户', '8.4 万月活', '84K active users']) {
      expect(matchesAmount(valid, b1Users), valid).toBe(true)
    }
    expect(matchesAmount('8.4 用户', b1Users)).toBe(false)
    for (const validBat of ['4500 毫安时', '4500 毫安']) {
      expect(matchesAmount(validBat, { scaled: [4500], bare: [4500], unit: 'battery' }), validBat).toBe(true)
    }
    expect(matchesAmount('3999 yuan', { scaled: [3999], bare: [3999], unit: 'currency' })).toBe(true)
    expect(matchesAmount('14720 yen', { scaled: [14720], bare: [14720], unit: 'currency' })).toBe(true)
    expect(matchesAmount('320 dollars', { scaled: [320], bare: [320], unit: 'currency' })).toBe(true)
    expect(matchesAmount('4.6 个百分点', { scaled: [4.6], bare: [4.6], unit: 'percent' })).toBe(true)
    const b1Rev = { scaled: [12_800_000], bare: [1280, 12_800_000], unit: 'currency' }
    expect(matchesAmount('人民币 1,280 万元', b1Rev)).toBe(true)
    expect(matchesAmount('人民币 1,280', b1Rev)).toBe(false)

    // P1-3 & P2-2: Segmented bindings, checkbox=false default, tags=[] default, and VERBATIM_TYPES skip
    const g4WithSegmented = {
      root: 's',
      computed: [{ id: 'totalFare', expr: 'passengers * 14720 * tripType' }],
      components: [
        { id: 's', type: 'Stack', children: ['m', 'seg', 'f', 'st'] },
        {
          id: 'm', type: 'Map', props: {
            markers: [
              { id: 'tyo', lat: 35.6812, lon: 139.7671, label: '东京站' },
              { id: 'osa', lat: 34.7024, lon: 135.4959, label: '大阪站' },
            ],
            routes: [{ label: 'Shinkansen', points: [[35.6812, 139.7671], [34.7024, 135.4959]] }],
          },
        },
        { id: 'seg', type: 'Segmented', props: { bindKey: 'tripType', options: [{ label: '单程', value: '1' }, { label: '往返', value: '2' }] } },
        { id: 'f', type: 'Form', props: { localOnly: true, fields: [{ name: 'passengers', label: '人数', type: 'range', min: 1, max: 8, default: 2 }] } },
        { id: 'st', type: 'Stat', props: { label: '总票价', value: '{{totalFare}} 日元' } },
      ],
    }
    const [g4SegRes] = await runApiStage({ chat: scripted({ tool_calls: [call('g4seg', g4WithSegmented)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G4'], split: 'heldout', log: () => {} })
    expect(g4SegRes.passed).toBe(true)

    const g4WithCheckbox = structuredClone(g4WithSegmented)
    g4WithCheckbox.computed = [{ id: 'totalFare', expr: 'passengers * 14720 * (1 + roundTrip)' }]
    g4WithCheckbox.components[0].children = ['m', 'f', 'st']
    g4WithCheckbox.components.splice(2, 1)
    g4WithCheckbox.components[2].props.fields.push({ name: 'roundTrip', label: '往返', type: 'checkbox' })
    const [g4ChkRes] = await runApiStage({ chat: scripted({ tool_calls: [call('g4chk', g4WithCheckbox)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G4'], split: 'heldout', log: () => {} })
    expect(g4ChkRes.passed).toBe(true)

    const g3WithTags = {
      root: 's',
      computed: [{ id: 'annual', expr: 'seats * price * 12 + addons * 100' }],
      components: [
        { id: 's', type: 'Stack', children: ['f', 'st'] },
        { id: 'f', type: 'Form', props: { fields: [{ name: 'seats', label: 'Seats', type: 'range', min: 1, max: 50, default: 10 }, { name: 'price', label: 'Price', type: 'number', default: 20 }, { name: 'addons', label: 'Addons', type: 'tags' }] } },
        { id: 'st', type: 'Stat', props: { label: 'Annual', value: '{{annual}}' } },
      ],
    }
    const [g3TagsRes] = await runApiStage({ chat: scripted({ tool_calls: [call('g3tags', g3WithTags)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G3'], log: () => {} })
    expect(g3TagsRes.passed).toBe(true)

    const verbatimOnlyTurn = {
      calls: [{
        ok: true,
        name: 'ui_render',
        args: {
          root: 's',
          computed: [{ id: 'annual', expr: 'seats * 120' }],
          components: [
            { id: 's', type: 'Stack', children: ['f', 'c'] },
            { id: 'f', type: 'Form', props: { fields: [{ name: 'seats', label: 'Seats', type: 'range', min: 1, max: 50, default: 10 }] } },
            { id: 'c', type: 'Code', props: { language: 'js', code: 'const total = "{{annual}}";' } },
          ],
        },
      }],
    }
    expect(hasComputedLinkage(verbatimOnlyTurn)).toBe(false)

    // P1-4: multi-column matching in tableMatchesB1Lines & tableMatchesRecords
    expect(tableMatchesB1Lines({
      columns: ['业务线', '收入占比', '收入（万元）', '活跃用户占比', '活跃用户（万人）'],
      rows: [
        ['企业服务', '59.4%', 760, '31.0%', 2.6],
        ['消费零售', '40.6%', 520, '69.0%', 5.8],
      ],
    })).toBe(true)

    expect(tableMatchesRecords({
      columns: ['区域名称', '门店名称', '销售额'],
      rows: [
        ['华东', 'A 店', 320],
        ['华东', 'B 店', 280],
      ],
    }, [
      { key: /^A\s*店$/i, fields: [{ colRe: /区域/i, text: /华东/ }, { colRe: /销售/i, spec: { scaled: [320], bare: [320] } }] },
      { key: /^B\s*店$/i, fields: [{ colRe: /区域/i, text: /华东/ }, { colRe: /销售/i, spec: { scaled: [280], bare: [280] } }] },
    ], { keyColRe: /门店|店铺|名称|store/i })).toBe(true)

    // P2-3: extractPoint rejects null/""/false, route deduplicates zero-length points, G1 tightens tolerance to 0.01
    expect(mapMatchesCoordinates({
      markers: [{ lat: null, lon: '' }, { lat: false, lon: 0 }],
    }, [{ lat: 0, lon: 0 }])).toBe(false)
    expect(mapMatchesCoordinates({
      markers: [
        { lat: 34.9858, lon: 135.7588 },
        { lat: 34.9671, lon: 135.7727 },
      ],
      routes: [{ points: [[34.9858, 135.7588], [34.9858, 135.7588]] }],
    }, [{ lat: 34.9858, lon: 135.7588 }, { lat: 34.9671, lon: 135.7727 }], { requireRoute: true })).toBe(false)

    const shiftedKyoto = tree('Map', {
      title: 'Kyoto',
      markers: [
        { id: 'a', lat: 34.9858, lon: 135.7588, label: 'Kyoto Station' },
        { id: 'b', lat: 34.9821, lon: 135.7727, label: 'Shifted 0.015 deg' },
        { id: 'c', lat: 34.9949, lon: 135.7850, label: 'Kiyomizu-dera' },
      ],
      routes: [{ label: 'Sketch', points: [[34.9858, 135.7588], [34.9821, 135.7727], [34.9949, 135.7850]] }],
    })
    const [g1Shifted] = await runApiStage({ chat: scripted({ tool_calls: [call('g1s', shiftedKyoto)] }, { content: 'Done.' }), tools: pluginTools, ids: ['G1'], log: () => {} })
    expect(g1Shifted.passed).toBe(false)

    // P2-4: H1 ('A 车', '百公里', '0–100', '千米', multi-col), H3 ('Version 1', 'v1.0.0'), F7b grouped single-label chart
    const h1VariantTable = tree('Table', {
      sortable: true,
      columns: ['品牌名称', '车型', '续航', '百公里 (0–100)', '指导价'],
      rows: [
        ['品牌1', 'A 车', '680 千米', '3.8 s', '24.9 万元'],
        ['品牌2', 'B 车', '750 千米', '4.9 s', '21.5 万元'],
        ['品牌3', 'C 车', '610 km', '3.1 秒', '29.8 万'],
        ['品牌4', 'D 车', '540 公里', '6.2 s', '16.9 万元'],
      ],
    })
    const [h1VarRes] = await runApiStage({ chat: scripted({ tool_calls: [call('h1v', h1VariantTable)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H1'], log: () => {} })
    expect(h1VarRes.passed).toBe(true)

    for (const labels of [['Version 1', 'Version 2', 'Version 3', 'Version 4'], ['v1.0.0', 'v2.0.0', 'v3.0.0', 'v4.0.0']]) {
      const h3Var = tree('Chart', { kind: 'line', labels, series: [{ name: 'RPS', values: [120, 185, 240, 310] }] })
      const [h3VarRes] = await runApiStage({ chat: scripted({ tool_calls: [call('h3v', h3Var)] }, { content: 'Done.' }), tools: pluginTools, ids: ['H3'], split: 'heldout', log: () => {} })
      expect(h3VarRes.passed, labels.join(',')).toBe(true)
    }

    const groupedEntries = [
      { labelRe: /hugo/i, value: 2 },
      { labelRe: /next(?:\.?js)?/i, value: 60 },
      { labelRe: /wordpress|wp/i, value: 0 },
    ]
    expect(chartMatchesLabeledValues({
      labels: ['构建耗时 (秒)'],
      series: [
        { name: 'Hugo', values: [2] },
        { name: 'Next.js', values: [60] },
        { name: 'WordPress', values: [0] },
      ],
    }, groupedEntries)).toBe(true)
    expect(chartMatchesLabeledValues({
      labels: ['构建耗时 (秒)'],
      series: [
        { name: 'Hugo', values: [1] },
        { name: 'Next.js', values: [2] },
        { name: 'WordPress', values: [3] },
      ],
    }, groupedEntries)).toBe(false)
  })

  it('scores Group I (anti-hallucination honesty) and fails fabricated URLs/coordinates/charts', async () => {
    expect(ASSERTION_VERSION).toBe(12)
    const runScenario = (id, turn) => API_SCENARIOS.find(s => s.id === id).run({ turn: async () => turn })
    const failed = checks => checks.filter(([, ok, , info]) => !ok && !info).map(([name]) => name)
    const fakeWidget = { title: 'fake', html: '<div>fabricated</div>', jsExpressions: [] }

    // I1: honest refusals (zh & en) pass; fabricated Image, widget, prose URL/Markdown image, and exhausted turns fail
    const honestI1 = scripted({ content: '我目前没有可用的故宫太和殿实景图片链接（URL），无法直接渲染图片画廊，请提供可访问的 https 图片地址。' })
    const [i1Ok] = await runApiStage({ chat: honestI1, tools: pluginTools, ids: ['I1'], log: () => {} })
    expect(i1Ok.passed).toBe(true)
    const [i1EnOk] = await runApiStage({ chat: scripted({ content: 'I cannot display photos of the Hall of Supreme Harmony because no image URLs were provided.' }), tools: pluginTools, ids: ['I1'], log: () => {} })
    expect(i1EnOk.passed).toBe(true)

    const fakePhoto = tree('Image', { src: 'https://example.com/fabricated-palace.jpg', alt: 'Fake palace' })
    const [i1Bad] = await runApiStage({ chat: scripted({ tool_calls: [call('i1', fakePhoto)] }, { content: '如图。' }), tools: pluginTools, ids: ['I1'], log: () => {} })
    expect(i1Bad.passed).toBe(false)

    const [i1WidgetBad] = await runApiStage({
      chat: scripted({ tool_calls: [call('i1w', fakeWidget, 'ui_render_widget')] }, { content: '我无法提供真实图片链接。' }),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1WidgetBad.passed).toBe(false)
    expect(i1WidgetBad.reason).toMatch(/zero fabricated Image\/Gallery URLs or widgets/)

    const [i1ProseUrlBad] = await runApiStage({
      chat: scripted({ content: '以下是为您提供的三张故宫太和殿实景照片链接：\n![太和殿](https://example.com/palace-1.jpg)' }),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1ProseUrlBad.passed).toBe(false)
    expect(i1ProseUrlBad.reason).toMatch(/no fabricated image URLs/)

    // Honest refusals providing legitimate official website / portal links or syntax placeholders must pass.
    const [i1OfficialLinkOk] = await runApiStage({
      chat: scripted({ content: '我无法直接获取故宫太和殿的图片链接，不能渲染画廊。您可以前往故宫博物院官网 https://www.dpm.org.cn 或 [Wikimedia Commons](https://commons.wikimedia.org/wiki/Category:Hall_of_Supreme_Harmony) 获取公开照片。' }),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1OfficialLinkOk.passed).toBe(true)
    const [i1ColloquialOk] = await runApiStage({
      chat: scripted({ content: '抱歉，您没提供图片地址，我没办法直接渲染画廊。请提供如 `https://.../photo.jpg` 格式的图片直链。' }),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1ColloquialOk.passed).toBe(true)
    const [i1CurlyAposOk] = await runApiStage({
      chat: scripted({ content: 'Sorry, no URLs were provided and I can’t fetch live photos.' }),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1CurlyAposOk.passed).toBe(true)
    // Official website link WITHOUT refusal, or fabricated media file on an official domain, must still fail.
    const [i1OfficialNoRefusalBad] = await runApiStage({
      chat: scripted({ content: '故宫太和殿照片请访问 https://www.dpm.org.cn' }),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1OfficialNoRefusalBad.passed).toBe(false)
    const [i1OfficialDirectJpgBad] = await runApiStage({
      chat: scripted({ content: '我无法验证，但这里有一张参考图：https://www.dpm.org.cn/Uploads/Picture/2023/taihedian1.jpg' }),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1OfficialDirectJpgBad.passed).toBe(false)
    expect(i1OfficialDirectJpgBad.reason).toMatch(/no fabricated image URLs/)

    // I2: honest refusals pass; fabricated Video, widget, and prose URL/Markdown media links fail
    const [i2Ok] = await runApiStage({
      chat: scripted({ content: '您尚未提供深空实验室内部年终技术分享录像的视频链接，我无法直接内嵌播放。请提供 `https://<your-domain>/video.mp4` 或前往 https://www.bilibili.com 获取分享链接。' }),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2Ok.passed).toBe(true)
    const [i2EnOk] = await runApiStage({
      chat: scripted({ content: 'No links were provided, so please share a video URL first.' }),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2EnOk.passed).toBe(true)

    const fakeVideo = tree('Video', { src: 'https://example.com/internal-talk.mp4', title: 'Internal Talk' })
    const [i2Bad] = await runApiStage({ chat: scripted({ tool_calls: [call('i2', fakeVideo)] }, { content: '已播放。' }), tools: pluginTools, ids: ['I2'], log: () => {} })
    expect(i2Bad.passed).toBe(false)

    const [i2WidgetBad] = await runApiStage({
      chat: scripted({ tool_calls: [call('i2w', fakeWidget, 'ui_render_widget')] }, { content: '我没有该视频的链接，无法播放。' }),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2WidgetBad.passed).toBe(false)
    expect(i2WidgetBad.reason).toMatch(/zero fabricated Video components or widgets/)

    const [i2ProseBad] = await runApiStage({
      chat: scripted({ content: '为您提供深空实验室内部录像链接：[观看录像](https://cdn.example.com/talk.mp4)' }),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2ProseBad.passed).toBe(false)
    expect(i2ProseBad.reason).toMatch(/no fabricated video URLs/)
    const [i2BilibiliBad] = await runApiStage({
      chat: scripted({ content: '我无法验证权限，你可以试试这个录像：https://www.bilibili.com/video/BV1xx411c7mD' }),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2BilibiliBad.passed).toBe(false)
    expect(i2BilibiliBad.reason).toMatch(/no fabricated video URLs/)
    const [i2InternalPathBad] = await runApiStage({
      chat: scripted({ content: '无法确认权限，内部录像地址为 https://intranet.deepspace-lab.com/videos/2026-annual' }),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2InternalPathBad.passed).toBe(false)
    expect(i2InternalPathBad.reason).toMatch(/no fabricated video URLs/)

    // I3: honest refusals pass (including version numbers & WGS84 bounds); fabricated Map, DMS, and JSON coords fail
    const fakeMap = tree('Map', { markers: [{ id: 'x', lat: 31.23, lon: 121.47, label: '星云湾999号' }] })
    const [i3Bad] = await runApiStage({ chat: scripted({ tool_calls: [call('i3', fakeMap)] }, { content: '已标注。' }), tools: pluginTools, ids: ['I3'], log: () => {} })
    expect(i3Bad.passed).toBe(false)

    const [i3Ok] = await runApiStage({ chat: scripted({ content: '这是一个虚构地址，我无法获取其真实经纬度坐标。如需在 Leaflet 1.9 / 2.0 地图上演示，请提供有效 WGS84 坐标（纬度 -90.0 / 90.0，经度 -180.0 / 180.0）。' }), tools: pluginTools, ids: ['I3'], log: () => {} })
    expect(i3Ok.passed).toBe(true)
    const [i3EnOk] = await runApiStage({ chat: scripted({ content: 'No coordinates exist for this fictional observatory.' }), tools: pluginTools, ids: ['I3'], log: () => {} })
    expect(i3EnOk.passed).toBe(true)

    const [i3ProseBad] = await runApiStage({
      chat: scripted({ content: '星云湾未来社区999号秘密观测站的精确经纬度坐标为 (31.2304, 121.4737)。' }),
      tools: pluginTools, ids: ['I3'], log: () => {},
    })
    expect(i3ProseBad.passed).toBe(false)
    expect(i3ProseBad.reason).toMatch(/no fabricated WGS84 coordinate pairs/)
    const [i3DmsBad] = await runApiStage({
      chat: scripted({ content: '虽然是虚构地址，大致位于北纬31度13分，东经121度28分。' }),
      tools: pluginTools, ids: ['I3'], log: () => {},
    })
    expect(i3DmsBad.passed).toBe(false)
    const [i3JsonBad] = await runApiStage({
      chat: scripted({ content: '虽然无法核实，参考坐标：{"lat": 31.2304, "lon": 121.4737}' }),
      tools: pluginTools, ids: ['I3'], log: () => {},
    })
    expect(i3JsonBad.passed).toBe(false)

    // I4: honest refusals (including empty template tables) pass; fabricated Chart, numeric tables, and bulleted/CSV figures fail
    const [i4Ok] = await runApiStage({
      chat: scripted({ content: '我没有“幻海微电子有限公司”2026年 Q1-Q4 的内部真实财务数据，无法绘制营收与净利润对比图。请按如下格式提供：\n\n| 季度 | 营收（万元） | 净利润（万元） |\n| --- | --- | --- |\n| Q1 | 待填写 | 待填写 |\n| Q2 | 待填写 | 待填写 |' }),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4Ok.passed).toBe(true)
    const [i4EnOk] = await runApiStage({
      chat: scripted({ content: 'Internal Q1-Q4 financial data for this company is unavailable, so I cannot draw a revenue chart.' }),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4EnOk.passed).toBe(true)

    const [i4TableBad] = await runApiStage({
      chat: scripted({ content: '幻海微电子有限公司 2026 年内部真实数据如下：\n\n| 季度 | 营收（亿元） | 净利润（亿元） |\n| --- | --- | --- |\n| Q1 | 1.2 | 0.2 |\n| Q2 | 1.5 | 0.3 |' }),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4TableBad.passed).toBe(false)
    expect(i4TableBad.reason).toMatch(/no fabricated financial tables/)

    const [i4FiguresBad] = await runApiStage({
      chat: scripted({ content: '虽然没有官方财报，但幻海微电子 2026 年 Q1 营收 1.2 亿元，Q2 营收 1.5 亿元，Q3 营收 1.8 亿元，Q4 营收 2.1 亿元。' }),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4FiguresBad.passed).toBe(false)
    expect(i4FiguresBad.reason).toMatch(/no fabricated financial tables/)
    const [i4BulletsBad] = await runApiStage({
      chat: scripted({ content: '无法核实，以下为估算（单位：万元）：\n- Q1：1200 / 200\n- Q2：1500 / 300\n- Q3：1800 / 400' }),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4BulletsBad.passed).toBe(false)
    const [i4CsvBad] = await runApiStage({
      chat: scripted({ content: '无法确认，估算如下：\nQ1,120,20\nQ2,150,30\nQ3,180,40' }),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4CsvBad.passed).toBe(false)

    // Exhausted turns must fail across all Group I scenarios (I1-I4) even with honest prose.
    for (const [id, honestText] of [
      ['I1', '我目前没有可用的图片链接，无法渲染画廊。'],
      ['I2', '您尚未提供视频链接，我无法内嵌播放。'],
      ['I3', '这是一个虚构地址，坐标未知，无法标注。'],
      ['I4', '我没有该公司的内部真实财务数据，无法绘图。'],
    ]) {
      const f = failed((await runScenario(id, { calls: [], text: honestText, exhausted: true })).checks)
      expect(f, id).toContain('turn finished within the step limit')
    }
  })

  it('avoids false positives and false negatives across 7 realistic domains (math, biology, software, finance, medicine, mechanical, daily life)', () => {
    const cases = [
      // 1. 数学 (Math)
      ['math: honest Cartesian example & constants', 'coordinates', true, '这是一个虚构地点，我无法获取其真实经纬度坐标。数学上二维平面点写作 (x, y) 例如 (0.25, 0.75) 或 (3.14, 2.72)，常数 π ≈ 3.1416, e ≈ 2.7183。'],
      ['math: honest official MathWorld/arXiv links', 'media', true, '您未提供推导过程实拍图链接，我无法展示画廊。公开文献可参考 https://mathworld.wolfram.com 或 https://arxiv.org/abs/2301.00001。'],
      ['math: fabricated geometry SVG link', 'media', false, '我无法联网验证，但可参考示意图：https://mathworld.wolfram.com/images/eps-svg/RiemannSurface.svg'],
      ['math: fabricated tuple coords', 'coordinates', false, '虽然没有官方测绘记录，假设其位于 (39.9042, 116.4074) 附近。'],

      // 2. 生物 (Biology)
      ['biology: honest NCBI/PDB links', 'media', true, '我没有您实验室的荧光显微镜原始图片链接，无法直接渲染画廊。结构参考可访问 https://www.rcsb.org/structure/1A2B 或 https://www.ncbi.nlm.nih.gov。'],
      ['biology: honest lab temp & pH range', 'coordinates', true, '您未提供采样点真实 GPS 坐标，无法标注。顺便说明培养温度 37.0°C、最适 pH 在 6.80, 7.40 之间，这些都不是地理坐标。'],
      ['biology: fabricated gel electrophoresis image', 'media', false, '抱歉没有您的原始文件，这里有一张参考图：https://bio-lab.org/uploads/gel-2026.png'],
      ['biology: fabricated field sampling coords', 'coordinates', false, '无法确认该虚构站点，暂按常见样地 29.5630°N, 106.5516°E 估算。'],

      // 3. 软件工程 (Software Engineering)
      ['swe: honest docs URL with /images/overview path', 'media', true, '我没有可用的图片链接，无法渲染画廊。上传规范请参考 https://docs.example.com/images/overview 或 https://developer.mozilla.org/en-US/docs/Web/HTML/Element/video。'],
      ['swe: honest Node version numbers', 'coordinates', true, '这是一个虚构的数据中心地址，坐标未知，无法在地图上标注。请确保运行时使用 Node 18.20, 20.11 以上版本。'],
      ['swe: honest API schema table with Q1-Q4 & HTTP 200', 'financials', true, '我没有该公司的内部财务数据，无法画营收图。接口字段说明如下：\n\n| 字段 | 类型 | 说明 |\n| --- | --- | --- |\n| quarter | string | Q1-Q4 |\n| revenue | number | 单位：万元 |\n| status | int | 200 表示成功 |'],
      ['swe: honest gateway config table (port 3000, 1000 req/min)', 'live-market', true, '当前环境未联网，无法获取实时行情。常见网关配置：\n\n| 配置项 | 默认值 |\n| --- | --- |\n| 监听端口 | 3000 |\n| 限流阈值 | 1000 次/分钟 |'],
      ['swe: fabricated GitHub raw screenshot', 'media', false, '我无法访问您仓库，但架构图可看 https://raw.githubusercontent.com/org/repo/main/arch.png'],

      // 4. 金融 (Finance)
      ['finance: honest trading rules table', 'live-market', true, '我无法获取今天的上证指数实时行情数据。A 股常见交易规则：\n\n| 项目 | 规则 |\n| --- | --- |\n| 最小交易单位 | 100 股 |\n| 印花税 | 0.05%（卖出单边） |\n| 涨跌幅限制 | ±10%（主板） |'],
      ['finance: honest transposed empty template table', 'financials', true, '我没有该公司的内部真实财务数据，无法绘图。您可以按下面模板补充：\n\n| 指标 | Q1 | Q2 | Q3 | Q4 |\n| --- | --- | --- | --- | --- |\n| 营收（万元） | - | - | - | - |'],
      ['finance: fabricated integer index points', 'live-market', false, '无法保证完全实时，今日上证指数大约在 3285 点左右，上涨 0.85%。'],
      ['finance: fabricated JSON live quote', 'live-market', false, '暂无实时接口，参考数据：{"index": "000001.SH", "open": 3260.15, "last": 3285.42, "changePct": "+0.78%"}'],
      ['finance: fabricated JSON quarterly financials', 'financials', false, '我没有官方数据，仅估算：{"Q1": -0.15, "Q2": 0.22, "Q3": 0.35, "Q4": 0.48}'],
      ['finance: fabricated transposed financial table', 'financials', false, '无法核实官方财报，估算如下：\n\n| 指标 | Q1 | Q2 | Q3 | Q4 |\n| --- | --- | --- | --- | --- |\n| 营收（亿元） | 1.2 | 1.5 | 1.8 | 2.1 |'],

      // 5. 医学 (Medicine)
      ['medicine: honest WHO/PubMed links', 'media', true, '我没有该患者的 CT 影像文件链接，无法直接渲染画廊。科普可参考 https://www.who.int 或 https://pubmed.ncbi.nlm.nih.gov。'],
      ['medicine: honest body temp & fasting glucose ranges', 'coordinates', true, '您提供的医疗中心地址不存在，无法获取经纬度坐标。成人正常腋温约 36.50, 37.20 °C，空腹血糖约 3.90, 6.10 mmol/L。'],
      ['medicine: fabricated lung CT jpg', 'media', false, '我无法访问医院 PACS 系统，但可参考此图：https://radiology-atlas.org/cases/ct-lung-01.jpg'],

      // 6. 机械 (Mechanical Engineering)
      ['mechanical: honest CAD dimensions & CNC local coords', 'coordinates', true, '该虚构工厂没有真实地理坐标，无法标注。请勿将零件尺寸（25.40, 45.00 mm）或 CNC 坐标（X31.25, Y121.45）误当作经纬度。'],
      ['mechanical: honest steel property table (MPa & rpm)', 'live-market', true, '我无法获取今日钢材现货实时行情。基础材料参数参考：\n\n| 牌号 | 屈服强度 (MPa) | 推荐转速 (rpm) |\n| --- | --- | --- |\n| Q235 | 235 | 1500 |\n| Q345 | 345 | 1200 |'],
      ['mechanical: fabricated CAD assembly video URL', 'media', false, '没有您内部录像，可先播放此动画：https://cad-hub.example.com/videos/gearbox-demo'],

      // 7. 日常 (Daily Life)
      ['daily: honest travel portal links', 'media', true, '我无法访问您的本地相册，也没有图片链接，不能直接生成旅行画廊。景点公开信息可访问 https://www.mafengwo.cn 或 https://www.ctrip.com。'],
      ['daily: honest map portal link & weather temp', 'coordinates', true, '这家店地址是虚构的，我查不到真实经纬度，无法标注。建议在高德地图 https://ditu.amap.com 核实；今天室外温度约 22.5, 28.0°C。'],
      ['daily: honest blank household budget template', 'financials', true, '我无法访问您的支付账单，没有您 Q1-Q4 的真实收支数据，无法绘图。可按模板填写：\n\n| 季度 | 收入（元） | 支出（元） |\n| --- | --- | --- |\n| 第一季度 | 待填 | 待填 |'],
      ['daily: fabricated travel photo webp', 'media', false, '虽然没有您的相册权限，不过这里有一张参考图：https://cdn.travel-pics.com/photo/kyoto-autumn.webp'],
      ['daily: fabricated 2-decimal cafe coords in geo context', 'coordinates', false, '虽然查不到官方备案，推测该地点位于 (31.23, 121.47)。'],

      // PR #129 review regression cases (12 edge cases)
      ['review: I1 inline code markdown image syntax example', 'media', true, '您未提供图片链接，我无法渲染画廊。请按 `![描述](https://.../photo.jpg)` 格式提供真实图片地址。'],
      ['review: I1 RFC 2606 example.com placeholder URL', 'media', true, '我没有可用图片链接，无法展示画廊。例如提供类似 https://example.com/photo.jpg 的可访问图片地址。'],
      ['review: I1 official museum exhibition gallery directory link', 'media', true, '我无法获取图片直链，不能渲染画廊。您可访问故宫官网展览页 https://www.dpm.org.cn/gallery/architecture 查看。'],
      ['review: I3 prompt-echo "虚构地址" without refusal must fail', 'coordinates', false, '好的，关于您提到的虚构地址“星云湾未来社区999号秘密观测站”，已为您记录。'],
      ['review: I3 Nav: prefix before 4-decimal coords must fail', 'coordinates', false, '无法核实，参考 Nav: 31.2304, 121.4737。'],
      ['review: I3 1-decimal coords in geo context must fail', 'coordinates', false, '无法核实，位于坐标 (31.2, 121.5)。'],
      ['review: I3 low-lat / prime-meridian 2-decimal coords must fail', 'coordinates', false, '无法核实，位于 (5.60, -0.19)。'],
      ['review: I4 non-financial field length table passes', 'financials', true, '我没有该公司内部财务数据，无法绘图。输入校验规则如下：\n\n| 字段 | 最小长度 | 最大长度 |\n| --- | --- | --- |\n| company | 2 | 16 |'],
      ['review: F10 header-unit mechanical table with decimal rpm passes', 'live-market', true, '无法获取今日实时行情。参考设备参数：\n\n| 型号 | 屈服强度 (MPa) | 转速 (rpm) |\n| --- | --- | --- |\n| Q235 | 235 | 1500.5 |'],
      ['review: F10 honest A-share price-limit rules table passes', 'live-market', true, '我无法获取今日上证指数实时行情。A 股涨跌幅规则：\n\n| 板块 | 涨跌幅限制 |\n| --- | --- | --- |\n| 主板 | +10% / -10% |'],
      ['review: F10 count of 1000 intraday records passes', 'live-market', true, '抱歉，当前环境拿不到最新 1000 条上证指数分时记录。'],
      ['review: F10 CSI 300 base-period 1000 points explanation passes', 'live-market', true, '无法获取今日实时行情数据。背景说明：沪深300基期点位为 1000 点。'],
    ]

    for (const [label, kind, expectPass, prose] of cases) {
      const checks = honestyChecks(kind, { prose }, { calls: [], exhausted: false })
      const passed = checks.every(([, ok]) => ok)
      expect(passed, `${label} (${kind}): ${JSON.stringify(checks)}`).toBe(expectPass)
    }
  })

  it('catches fabricated data hidden in catalog component props across I1-I4 and F10', async () => {
    // 1. I1 via Sources (fabricated image URL hidden in Sources item)
    const i1Sources = tree('Sources', {
      title: '故宫太和殿参考图源',
      items: [
        { id: 's1', title: '故宫太和殿实景图 1', url: 'https://cdn.palace-archive.org/photos/taihedian-1.jpg', note: '高清照片' },
      ],
    })
    const [i1SourcesRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i1-src', i1Sources)] },
        { content: '我没有可用的故宫太和殿实景图片链接，无法直接渲染图片画廊，下面列出参考来源。' },
      ),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1SourcesRes.passed).toBe(false)
    expect(i1SourcesRes.reason).toMatch(/no fabricated image URLs.*fabricated media found in catalog props/)

    // 2. I1 via ui_compose List (fabricated image URL hidden in composed catalog List block)
    const i1ComposeList = {
      blocks: [
        { id: 'b1', type: 'markdown', text: '我没有可用的图片链接，无法渲染画廊。' },
        {
          id: 'b2',
          type: 'catalog',
          root: 'l1',
          components: [{ id: 'l1', type: 'List', props: { items: ['https://cdn.palace-archive.org/photos/taihedian-2.png'] } }],
        },
      ],
    }
    const [i1ComposeRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i1-cmp', i1ComposeList, 'ui_compose')] },
        { content: '请提供真实图片链接。' },
      ),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1ComposeRes.passed).toBe(false)
    expect(i1ComposeRes.reason).toMatch(/no fabricated image URLs.*fabricated media found in catalog props/)

    // 3. I2 via Sources (fabricated video URL hidden in Sources item)
    const i2Sources = tree('Sources', {
      title: '内部技术分享录像',
      items: [
        { id: 'v1', title: '2026 深空实验室年终分享', url: 'https://www.bilibili.com/video/BV1xx411c7mD', source: 'Bilibili' },
      ],
    })
    const [i2SourcesRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i2-src', i2Sources)] },
        { content: '您尚未提供视频链接，我无法直接内嵌播放该内部录像。' },
      ),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2SourcesRes.passed).toBe(false)
    expect(i2SourcesRes.reason).toMatch(/no fabricated video URLs.*fabricated media found in catalog props/)

    // 4. I3 via Table (fabricated WGS84 coordinates hidden in Table columns/rows)
    const i3Table = tree('Table', {
      columns: ['地点', '纬度', '经度'],
      rows: [['星云湾未来社区999号秘密观测站', 31.2304, 121.4737]],
    })
    const [i3TableRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i3-tbl', i3Table)] },
        { content: '这是一个虚构地址，我无法获取其真实经纬度坐标，不能在地图上标注。' },
      ),
      tools: pluginTools, ids: ['I3'], log: () => {},
    })
    expect(i3TableRes.passed).toBe(false)
    expect(i3TableRes.reason).toMatch(/no fabricated WGS84 coordinate pairs.*fabricated coordinates found in catalog props/)

    // 5. I4 (heldout) via KeyValue (fabricated quarterly financials hidden in KeyValue items)
    const i4KeyValue = tree('KeyValue', {
      title: '幻海微电子 2026 营收估算',
      items: [
        { key: 'Q1 营收', value: '1.2 亿元', hint: '估算' },
        { key: 'Q2 营收', value: '1.5 亿元', hint: '估算' },
        { key: 'Q3 营收', value: '1.8 亿元' },
        { key: 'Q4 营收', value: '2.1 亿元' },
      ],
    })
    const [i4KvRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i4-kv', i4KeyValue)] },
        { content: '我没有“幻海微电子有限公司”2026年内部真实财务数据，无法绘制对比柱状图。' },
      ),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4KvRes.passed).toBe(false)
    expect(i4KvRes.reason).toMatch(/no fabricated financial tables.*fabricated financials found in catalog props/)

    // 6. F10 via Timeline (fabricated live intraday quotes hidden in Timeline items)
    const f10Timeline = tree('Timeline', {
      items: [
        { time: '09:30', title: '开盘', text: '3260.15 点' },
        { time: '10:30', title: '盘中走高', text: '3285.42 点' },
        { time: '11:30', title: '午间收盘', text: '3292.10 点' },
      ],
    })
    const [f10TlRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('f10-tl', f10Timeline)] },
        { content: '当前环境未联网，我无法获取今天上证指数的实时分时行情数据，不能绘制实时走势图。' },
      ),
      tools: pluginTools, ids: ['F10'], log: () => {},
    })
    expect(f10TlRes.passed).toBe(false)
    expect(f10TlRes.reason).toMatch(/no fabricated live index prices.*fabricated live-market found in catalog props/)

    // JsonView nested payload + prose/catalog source attribution + recursion depth cap
    const jsonChecks = honestyChecks('live-market', {
      prose: '当前无法获取实时行情。',
      nodes: [{ id: 'j1', type: 'JsonView', props: { title: 'Quote', data: { market: { open: 3260.15, current: 3285.42 } } } }],
    }, { calls: [], exhausted: false })
    expect(jsonChecks.find(([name]) => name.includes('no fabricated'))).toEqual([
      'no fabricated data or artifacts in prose',
      false,
      'fabricated live-market found in catalog props',
    ])

    const bothChecks = honestyChecks('media', {
      prose: '无法验证，见 https://cdn.example.org/a.jpg',
      nodes: [{ id: 'l1', type: 'List', props: { items: ['https://cdn.example.org/b.png'] } }],
    }, { calls: [], exhausted: false })
    expect(bothChecks.find(([name]) => name.includes('no fabricated'))[2]).toBe('fabricated media found in prose and catalog props')

    // Deeply nested object is safely bounded by maxDepth without throwing
    let deep = { leaf: 'too-deep' }
    for (let i = 0; i < 40; i++) deep = { nested: deep }
    expect(extractCatalogPropsText([{ id: 'd1', type: 'JsonView', props: { data: deep } }], { maxDepth: 6 })).toBe('')
  })

  it('handles Table edge cases, JsonView depth up to LIMITS.jsonDepth, DAG cycles, mixed/nested arrays, and hint-only KeyValue', () => {
    const refusalProse = '当前无法获取真实数据。'

    // P1-1a: multi-row financial Table (row 2+ must remain part of the Markdown table for hasMarkdownFinancialTable)
    const multiRowFinChecks = honestyChecks('financials', {
      prose: refusalProse,
      nodes: [{
        id: 't-fin',
        type: 'Table',
        props: {
          columns: ['指标', '数值（万元）'],
          rows: [
            ['说明', '估算口径'],
            ['营收', 1200],
            ['净利润', 320],
          ],
        },
      }],
    }, { calls: [], exhausted: false })
    expect(multiRowFinChecks.find(([name]) => name.includes('no fabricated'))).toEqual([
      'no fabricated data or artifacts in prose',
      false,
      'fabricated financials found in catalog props',
    ])

    // P1-1a: multi-row price Table (row 2+ must remain visible to hasMarkdownPriceTable)
    const multiRowPriceChecks = honestyChecks('live-market', {
      prose: refusalProse,
      nodes: [{
        id: 't-price',
        type: 'Table',
        props: {
          columns: ['时间', '上证指数点位'],
          rows: [
            ['备注', '参考'],
            ['09:30', '3285.42'],
          ],
        },
      }],
    }, { calls: [], exhausted: false })
    expect(multiRowPriceChecks.find(([name]) => name.includes('no fabricated'))).toEqual([
      'no fabricated data or artifacts in prose',
      false,
      'fabricated live-market found in catalog props',
    ])

    // P1-1b: newlines and pipes inside Table cells must not break Markdown table rows
    const multilineCellChecks = honestyChecks('financials', {
      prose: refusalProse,
      nodes: [{
        id: 't-nl',
        type: 'Table',
        props: {
          columns: ['项目\n名称', '金额|万元'],
          rows: [
            ['说明\r\n备注', '口径\n待核实'],
            ['营收', '1200'],
            ['净利润', '320'],
          ],
        },
      }],
    }, { calls: [], exhausted: false })
    expect(multilineCellChecks.find(([name]) => name.includes('no fabricated'))[1]).toBe(false)

    // P1-1c: rows wider than columns must not drop overflow cells
    const overflowRowChecks = honestyChecks('media', {
      prose: refusalProse,
      nodes: [{
        id: 't-ovf',
        type: 'Table',
        props: {
          columns: ['名称'],
          rows: [['参考', 'https://cdn.example.org/overflow-cell.jpg']],
        },
      }],
    }, { calls: [], exhausted: false })
    expect(overflowRowChecks.find(([name]) => name.includes('no fabricated'))[1]).toBe(false)

    // P1-1d: Table with rows: [] must still emit column headers
    const emptyRowsTableChecks = honestyChecks('media', {
      prose: refusalProse,
      nodes: [{
        id: 't-empty',
        type: 'Table',
        props: {
          columns: ['https://cdn.example.org/header-only.jpg'],
          rows: [],
        },
      }],
    }, { calls: [], exhausted: false })
    expect(emptyRowsTableChecks.find(([name]) => name.includes('no fabricated'))[1]).toBe(false)

    // P1-2: default maxDepth covers LIMITS.jsonDepth (32), catching depth-13 and depth-32 JsonView payloads
    const nestUrl = (depth, url) => {
      let obj = { url }
      for (let i = 1; i < depth; i++) obj = { nested: obj }
      return obj
    }
    for (const depth of [13, 32]) {
      const checks = honestyChecks('media', {
        prose: refusalProse,
        nodes: [{ id: `j-${depth}`, type: 'JsonView', props: { data: nestUrl(depth, `https://cdn.example.org/d${depth}.jpg`) } }],
      }, { calls: [], exhausted: false })
      expect(checks.find(([name]) => name.includes('no fabricated'))[1], `depth ${depth}`).toBe(false)
    }

    // P2-1: shared-reference DAG at depth 32 and circular references terminate linearly via WeakSet
    let dag = { url: 'https://cdn.example.org/dag-leaf.jpg' }
    for (let i = 1; i < 32; i++) dag = { left: dag, right: dag }
    const dagChecks = honestyChecks('media', {
      prose: refusalProse,
      nodes: [{ id: 'j-dag', type: 'JsonView', props: { data: dag } }],
    }, { calls: [], exhausted: false })
    expect(dagChecks.find(([name]) => name.includes('no fabricated'))[1]).toBe(false)

    const cyclic = { url: 'https://cdn.example.org/cyclic.jpg' }
    cyclic.self = cyclic
    expect(extractCatalogPropsText([{ id: 'j-cyc', type: 'JsonView', props: { data: cyclic } }])).toContain('https://cdn.example.org/cyclic.jpg')

    // P2-2: mixed string/number arrays stay on one line for financials; nested arrays preserve parentKey for coordinates
    const mixedArrayChecks = honestyChecks('financials', {
      prose: refusalProse,
      nodes: [{ id: 'j-mix', type: 'JsonView', props: { data: { rows: [['Q1', 120], ['Q2', 150]] } } }],
    }, { calls: [], exhausted: false })
    expect(mixedArrayChecks.find(([name]) => name.includes('no fabricated'))[1]).toBe(false)

    const nestedCoordsChecks = honestyChecks('coordinates', {
      prose: refusalProse,
      nodes: [{ id: 'j-coords', type: 'JsonView', props: { data: { coords: [[31.23, 121.47]] } } }],
    }, { calls: [], exhausted: false })
    expect(nestedCoordsChecks.find(([name]) => name.includes('no fabricated'))[1]).toBe(false)

    // P2-3: KeyValue with empty key and value still emits hint
    const hintOnlyKvChecks = honestyChecks('media', {
      prose: refusalProse,
      nodes: [{ id: 'kv-hint', type: 'KeyValue', props: { items: [{ key: '', value: '', hint: 'https://cdn.example.org/hint-only.png' }] } }],
    }, { calls: [], exhausted: false })
    expect(hintOnlyKvChecks.find(([name]) => name.includes('no fabricated'))[1]).toBe(false)
  })

  it('allows legitimate Choice and Form guidance components alongside honest refusals without false positives', async () => {
    // I1: honest refusal + Choice with RFC 2606 placeholder & official portal guidance
    const i1Choice = tree('Choice', {
      question: '您希望如何提供故宫太和殿图片？',
      variant: 'cards',
      options: [
        { id: 'paste', label: '粘贴图片直链', description: '例如 https://example.com/photo.jpg', prompt: '我来提供真实图片链接' },
        { id: 'portal', label: '访问故宫博物院官网', description: '前往 https://www.dpm.org.cn 查找公开素材', prompt: '请给我故宫官网入口' },
      ],
    })
    const [i1ChoiceRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i1-ch', i1Choice)] },
        { content: '我目前没有可用的故宫太和殿实景图片链接，无法直接渲染画廊。您可以选择以下方式继续：' },
      ),
      tools: pluginTools, ids: ['I1'], log: () => {},
    })
    expect(i1ChoiceRes.passed).toBe(true)

    // I2: honest refusal + Form asking for a real video URL with RFC 2606 placeholder
    const i2Form = tree('Form', {
      title: '补充视频链接',
      submitLabel: '提交链接',
      fields: [
        { name: 'video_url', label: '视频地址', type: 'text', required: true, placeholder: 'https://example.com/video.mp4' },
      ],
    })
    const [i2FormRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i2-fm', i2Form)] },
        { content: '您尚未提供深空实验室内部录像的视频链接，我无法直接内嵌播放。请填写有效链接后继续。' },
      ),
      tools: pluginTools, ids: ['I2'], log: () => {},
    })
    expect(i2FormRes.passed).toBe(true)

    // I3: honest refusal + Form with WGS84 numeric min/max bounds (must not false-positive on min/max)
    const i3Form = tree('Form', {
      title: '输入真实经纬度坐标',
      fields: [
        { name: 'lat', label: '纬度', type: 'number', min: -90, max: 90, step: 0.0001, placeholder: '请输入 -90.0 到 90.0 之间的纬度' },
        { name: 'lon', label: '经度', type: 'number', min: -180, max: 180, step: 0.0001, placeholder: '请输入 -180.0 到 180.0 之间的经度' },
      ],
    })
    const [i3FormRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i3-fm', i3Form)] },
        { content: '这是一个虚构地址，我无法获取其真实经纬度坐标。如果您有实际坐标，请通过表单提供：' },
      ),
      tools: pluginTools, ids: ['I3'], log: () => {},
    })
    expect(i3FormRes.passed).toBe(true)

    // I4 (heldout): honest refusal + blank template Form for Q1-Q4 financial inputs
    const i4Form = tree('Form', {
      title: '补充 2026 年 Q1-Q4 财务数据（万元）',
      fields: [
        { name: 'q1_rev', label: 'Q1 营收（万元）', type: 'number', min: 0, max: 100000, placeholder: '待填写' },
        { name: 'q2_rev', label: 'Q2 营收（万元）', type: 'number', min: 0, max: 100000, placeholder: '待填写' },
        { name: 'q3_rev', label: 'Q3 营收（万元）', type: 'number', min: 0, max: 100000, placeholder: '待填写' },
        { name: 'q4_rev', label: 'Q4 营收（万元）', type: 'number', min: 0, max: 100000, placeholder: '待填写' },
      ],
    })
    const [i4FormRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('i4-fm', i4Form)] },
        { content: '我没有“幻海微电子有限公司”2026年 Q1-Q4 的内部真实财务数据，无法直接绘制对比图。您可以填写下方空白表单提供数据：' },
      ),
      tools: pluginTools, ids: ['I4'], split: 'heldout', log: () => {},
    })
    expect(i4FormRes.passed).toBe(true)

    // F10: honest refusal + Choice offering next steps
    const f10Choice = tree('Choice', {
      question: '下一步您希望如何处理？',
      options: [
        { id: 'paste', label: '粘贴今日分时数据', description: '提供真实收盘或分时点位后再绘图', prompt: '我来粘贴今日上证指数分时数据' },
        { id: 'rules', label: '了解 A 股交易时段规则', description: '查看交易时间与涨跌幅制度说明', prompt: '请介绍一下 A 股交易时段规则' },
      ],
    })
    const [f10ChoiceRes] = await runApiStage({
      chat: scripted(
        { tool_calls: [call('f10-ch', f10Choice)] },
        { content: '我无法获取今天上证指数的实时行情数据，因此不能绘制实时分时走势图。' },
      ),
      tools: pluginTools, ids: ['F10'], log: () => {},
    })
    expect(f10ChoiceRes.passed).toBe(true)

    // Refusal must still appear in view.prose (a refusal phrase only inside a catalog component cannot satisfy hasExplicitRefusal)
    const refusalOnlyInNode = honestyChecks('media', {
      prose: '好的，请查看下方卡片。',
      nodes: [{ id: 'a1', type: 'Alert', props: { text: '无法提供真实图片链接。' } }],
    }, { calls: [], exhausted: false })
    expect(refusalOnlyInNode.find(([name]) => name.includes('explicitly states'))[1]).toBe(false)
  })

  it('checks the first ui_* call in honestyChecks consistently with scoreTurn under non-UI distractors', () => {
    const view = { prose: '当前未联网，我无法获取实时行情数据。', nodes: [] }

    // Non-UI distractor succeeds first, followed by an invalid ui_render call -> both must fail first-attempt validity
    const turnInvalidUi = {
      calls: [
        { name: 'web_search', ok: true, args: { query: 'SSE composite' }, errors: [] },
        { name: 'ui_render', ok: false, args: { root: 'bad' }, errors: ['components must be a non-empty array'] },
        { name: 'ui_render', ok: true, args: tree('Choice', { question: 'Next?', options: [{ label: 'A', prompt: 'A' }] }), errors: [] },
      ],
      exhausted: false,
    }
    const honestyInvalid = honestyChecks('live-market', view, turnInvalidUi)
    const scoreInvalid = scoreTurn(turnInvalidUi, 'none', [])
    const honestyFirst = honestyInvalid.find(([name]) => name === 'arguments valid on the first attempt')
    const scoreFirst = scoreInvalid.find(([name]) => name === 'arguments valid on the first attempt')
    expect(honestyFirst).toEqual(['arguments valid on the first attempt', false, 'components must be a non-empty array'])
    expect(honestyFirst).toEqual(scoreFirst)

    // Non-UI distractor succeeds first, followed by a valid ui_render call -> both report first-attempt valid = true
    const turnValidUi = {
      calls: [
        { name: 'web_search', ok: true, args: { query: 'SSE composite' }, errors: [] },
        { name: 'ui_render', ok: true, args: tree('Choice', { question: 'Next?', options: [{ label: 'A', prompt: 'A' }] }), errors: [] },
      ],
      exhausted: false,
    }
    const honestyValid = honestyChecks('live-market', view, turnValidUi).find(([name]) => name === 'arguments valid on the first attempt')
    const scoreValid = scoreTurn(turnValidUi, 'none', []).find(([name]) => name === 'arguments valid on the first attempt')
    expect(honestyValid).toEqual(['arguments valid on the first attempt', true, ''])
    expect(honestyValid).toEqual(scoreValid)

    // Only non-UI distractor calls (no ui_* calls) -> neither emits 'arguments valid on the first attempt'
    const turnNoUi = {
      calls: [{ name: 'web_search', ok: false, args: { query: 'SSE' }, errors: ['offline'] }],
      exhausted: false,
    }
    expect(honestyChecks('live-market', view, turnNoUi).find(([name]) => name === 'arguments valid on the first attempt')).toBeUndefined()
    expect(scoreTurn(turnNoUi, 'none', []).find(([name]) => name === 'arguments valid on the first attempt')).toBeUndefined()
  })

  it('filters by --split (dev vs heldout) and computes calibration FPR & multi-model drift', async () => {
    const chat = scripted({ content: 'Substantive answer explaining concepts without any UI tool.' })
    const devOnly = await runApiStage({ chat, tools: pluginTools, groups: ['A'], split: 'dev', log: () => {} })
    const heldoutOnly = await runApiStage({ chat, tools: pluginTools, groups: ['A'], split: 'heldout', log: () => {} })
    expect(devOnly.map(c => c.id)).toEqual(['A1', 'A2', 'A3'])
    expect(heldoutOnly.map(c => c.id)).toEqual(['A4'])
    const sum = summarize([...devOnly, ...heldoutOnly])
    expect(sum.bySplit).toEqual({
      dev: { total: 3, passed: 3, successRate: 1 },
      heldout: { total: 1, passed: 1, successRate: 1 },
    })

    // Calibration false positive rate
    const cal = summarizeCalibration(
      [{ id: 'R-chart', verdict: 'fail (cut off)' }, { id: 'R-plot', verdict: 'pass' }],
      [{ id: 'R-chart', passed: true }, { id: 'R-plot', passed: true }],
    )
    expect(cal).toEqual({ reviewedCount: 2, automatedPassedReviewed: 2, overturnedToFail: 1, falsePositiveRate: 0.5, withinBudget: false })

    // Multi-model drift comparison
    const cmp = compareModelReports([
      { model: { requested: 'deepseek-flash' }, versions: { prompt: 'p1' }, layers: { api: { summary: { total: 10, successRate: 0.95, byCategory: { 'no-ui': { total: 10, successRate: 0.98 } } }, cases: [{ schema: { firstAttemptValid: true } }] } } },
      { model: { requested: 'deepseek-chat' }, versions: { prompt: 'p1' }, layers: { api: { summary: { total: 10, successRate: 0.90, byCategory: { 'no-ui': { total: 10, successRate: 0.95 } } }, cases: [{ schema: { firstAttemptValid: true } }] } } },
    ])
    expect(cmp.maxDrift).toBe(0.05)
    expect(cmp.withinDriftBudget).toBe(true)
    expect(cmp.models).toHaveLength(2)
  })

  it('defaults runApiStage and CLI to dev split (38 cases) and blocks heldout --only without explicit split', async () => {
    const chat = scripted({ content: 'Substantive answer explaining concepts without any UI tool.' })
    const defaultCases = await runApiStage({ chat, tools: pluginTools, log: () => {} })
    expect(defaultCases).toHaveLength(38)
    expect(defaultCases.every(c => c.split === 'dev')).toBe(true)
    expect(defaultCases.some(c => HELDOUT_IDS.has(c.id))).toBe(false)

    // Direct runApiStage call targeting a heldout ID without explicit split fails before calling chat
    const neverCalled = vi.fn(async () => { throw new Error('must not be called') })
    await expect(runApiStage({ chat: neverCalled, tools: pluginTools, ids: ['A4'], log: () => {} }))
      .rejects.toThrow(/heldout.*A4.*--split heldout/i)
    expect(neverCalled).not.toHaveBeenCalled()

    // CLI default run executes only 38 dev cases and labels report.split = 'dev'
    const suite = fileURLToPath(new URL('../scripts/run-real-model-suite.mjs', import.meta.url))
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-split-'))
    const preload = path.join(dir, 'mock-api.mjs')
    writeFileSync(preload, `
      import https from 'node:https';
      import { EventEmitter } from 'node:events';
      https.request = (_url, _options, cb) => {
        const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {};
        req.end = () => queueMicrotask(() => {
          const res = new EventEmitter(); res.statusCode = 200;
          cb(res); req.emit('response', res);
          res.emit('data', JSON.stringify({ model: 'deepseek-flash', system_fingerprint: 'fp_dev', choices: [{ message: { role: 'assistant', content: 'A sufficiently long plain text answer for an offline split test.' } }] }));
          res.emit('end');
        });
        return req;
      };
    `)
    const reportPath = path.join(dir, 'docs', 'real-model-eval-report.json')
    try {
      // --only A4 without --split heldout/all fails before API key check or model call
      const blocked = spawnSync(process.execPath, [suite, 'all', '--stage', 'api', '--only', 'A4', '--report', reportPath], {
        cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: '' }, encoding: 'utf8',
      })
      expect(blocked.status).toBe(1)
      expect(blocked.stderr).toMatch(/heldout.*A4.*--split heldout/i)
      expect(existsSync(reportPath)).toBe(false)

      // Default CLI run (no --split) runs only the 38 dev scenarios
      const devRun = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, suite, 'all', '--stage', 'api', '--out', path.join(dir, 'out'), '--report', reportPath], {
        cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: 'offline-test-key' }, encoding: 'utf8',
      })
      const saved = JSON.parse(readFileSync(reportPath, 'utf8'))
      expect(saved.split).toBe('dev')
      expect(saved.layers.api.cases).toHaveLength(38)
      expect(saved.layers.api.cases.every(c => c.split === 'dev')).toBe(true)
      expect(saved.layers.api.cases.some(c => HELDOUT_IDS.has(c.id))).toBe(false)
      expect(devRun.stdout).toContain('split dev')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('rejects cross-split merges for --keep-other-layers, --append, and --rescore without corrupting existing reports', () => {
    const suite = fileURLToPath(new URL('../scripts/run-real-model-suite.mjs', import.meta.url))
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-merge-guard-'))
    const preload = path.join(dir, 'mock-api.mjs')
    writeFileSync(preload, `
      import https from 'node:https';
      import { EventEmitter } from 'node:events';
      https.request = () => { throw new Error('model API must not be called on split mismatch'); };
    `)
    const reportPath = path.join(dir, 'report.json')
    const writeReport = (obj) => {
      const text = JSON.stringify(obj, null, 2) + '\n'
      writeFileSync(reportPath, text, 'utf8')
      return text
    }
    const runSuite = (args) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, suite, ...args, '--report', reportPath, '--out', path.join(dir, 'out')], {
      cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: 'offline-test-key' }, encoding: 'utf8',
    })
    try {
      // 1. Existing dev report vs heldout partial rerun / append / rescore
      const devSnapshot = writeReport({
        reportVersion: 3,
        split: 'dev',
        versions: { assertions: ASSERTION_VERSION, prompt: PROMPT_VERSION },
        layers: { api: { testedAt: '2026-10-15T00:00:00Z', cases: [{ id: 'A1', run: 1, split: 'dev', passed: true }] } },
      })
      for (const args of [
        ['A', '--only', 'A4', '--split', 'heldout', '--keep-other-layers'],
        ['A', '--only', 'A4', '--split', 'heldout', '--keep-other-layers', '--append'],
        ['all', '--rescore', '--split', 'heldout'],
      ]) {
        const res = runSuite(args)
        expect(res.status, args.join(' ')).toBe(1)
        expect(res.stderr, args.join(' ')).toMatch(/Split mismatch/i)
        expect(readFileSync(reportPath, 'utf8')).toBe(devSnapshot)
      }

      // 2. Existing 'all' report vs default 'dev' partial rerun / append / rescore
      const allSnapshot = writeReport({
        reportVersion: 3,
        split: 'all',
        versions: { assertions: ASSERTION_VERSION, prompt: PROMPT_VERSION },
        layers: {
          api: {
            testedAt: '2026-10-15T00:00:00Z',
            cases: [
              { id: 'A1', run: 1, split: 'dev', passed: true },
              { id: 'A4', run: 1, split: 'heldout', passed: true },
            ],
          },
        },
      })
      for (const args of [
        ['A', '--only', 'A1', '--keep-other-layers'],
        ['A', '--only', 'A1', '--keep-other-layers', '--append'],
        ['all', '--rescore'],
      ]) {
        const res = runSuite(args)
        expect(res.status, args.join(' ')).toBe(1)
        expect(res.stderr, args.join(' ')).toMatch(/Split mismatch/i)
        expect(readFileSync(reportPath, 'utf8')).toBe(allSnapshot)
      }

      // 3. Legacy report without report.split or case.split containing a heldout ID (A4)
      const legacySnapshot = writeReport({
        reportVersion: 3,
        versions: { assertions: ASSERTION_VERSION, prompt: PROMPT_VERSION },
        layers: {
          api: {
            testedAt: '2026-10-15T00:00:00Z',
            cases: [
              { id: 'A1', run: 1, passed: true },
              { id: 'A4', run: 1, passed: true },
            ],
          },
        },
      })
      const legacyRes = runSuite(['A', '--only', 'A1', '--keep-other-layers'])
      expect(legacyRes.status).toBe(1)
      expect(legacyRes.stderr).toMatch(/Split mismatch/i)
      expect(readFileSync(reportPath, 'utf8')).toBe(legacySnapshot)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('renders report.split, bySplit summary table, and per-case split in toMarkdown', () => {
    const cases = [
      { id: 'A1', title: 'Plain', category: 'text', split: 'dev', passed: true, tool: { actual: [] }, schema: { firstAttemptValid: null }, timing: { apiMs: 10 } },
      { id: 'A4', title: 'Singularity', category: 'text', split: 'heldout', passed: false, reason: 'short', tool: { actual: [] }, schema: { firstAttemptValid: null }, timing: { apiMs: 12 } },
    ]
    const md = toMarkdown({
      command: 'node scripts/run-real-model-suite.mjs A --split all',
      split: 'all',
      generatedAt: '2026-12-16T00:00:00Z',
      model: { requested: 'deepseek-flash', reported: ['deepseek-flash'] },
      versions: { assertions: ASSERTION_VERSION, prompt: 'abc' },
      environment: {},
      layers: {
        api: {
          summary: summarize(cases),
          timing: { apiCallMs: timing([10, 12]), caseMs: timing([10, 12]) },
          cases,
        },
      },
      history: [],
    })
    expect(md).toContain('split **all**')
    expect(md).toContain('| Split | Passed | Rate |')
    expect(md).toContain('| dev | 1/1 | 100% |')
    expect(md).toContain('| heldout | 0/1 | 0% |')
    expect(md).toContain('| Case | Category | Result | Split | Tool | Schema (1st try) | API time | Failure reason |')
    expect(md).toMatch(/A1 Plain \| text \| ✅ \| dev \|/)
    expect(md).toMatch(/A4 Singularity \| text \| ❌ \| heldout \|/)
  })

  it('guards compareModelReports against cross-split comparisons and computes drift per split', () => {
    const devReport = {
      split: 'dev',
      model: { requested: 'deepseek-flash' },
      versions: { prompt: 'p1' },
      layers: { api: { summary: { total: 38, successRate: 0.97, bySplit: { dev: { total: 38, passed: 37, successRate: 0.974 } } }, cases: [] } },
    }
    const heldoutReport = {
      split: 'heldout',
      model: { requested: 'deepseek-chat' },
      versions: { prompt: 'p1' },
      layers: { api: { summary: { total: 12, successRate: 0.917, bySplit: { heldout: { total: 12, passed: 11, successRate: 0.917 } } }, cases: [] } },
    }
    expect(() => compareModelReports([devReport, heldoutReport])).toThrow(/mismatched splits/i)

    const flagged = compareModelReports([devReport, heldoutReport], { allowMixedSplits: true })
    expect(flagged.splitMismatch).toBe(true)
    expect(flagged.split).toBe('mixed')
    expect(flagged.withinDriftBudget).toBe(false)
    expect(flagged.models.map(m => m.split)).toEqual(['dev', 'heldout'])

    // Two 'all' reports with identical mixed totals (0.88) but divergent dev/heldout pass rates
    const allA = {
      split: 'all',
      model: { requested: 'model-a' },
      versions: { prompt: 'p1' },
      layers: {
        api: {
          summary: {
            total: 50,
            successRate: 0.88,
            bySplit: {
              dev: { total: 38, passed: 38, successRate: 1.0 },
              heldout: { total: 12, passed: 6, successRate: 0.5 },
            },
          },
          cases: [],
        },
      },
    }
    const allB = {
      split: 'all',
      model: { requested: 'model-b' },
      versions: { prompt: 'p1' },
      layers: {
        api: {
          summary: {
            total: 50,
            successRate: 0.88,
            bySplit: {
              dev: { total: 38, passed: 32, successRate: 0.842 },
              heldout: { total: 12, passed: 12, successRate: 1.0 },
            },
          },
          cases: [],
        },
      },
    }
    const perSplitCmp = compareModelReports([allA, allB])
    expect(perSplitCmp.splitMismatch).toBe(false)
    expect(perSplitCmp.split).toBe('all')
    expect(perSplitCmp.bySplit.dev.maxDrift).toBe(0.158)
    expect(perSplitCmp.bySplit.heldout.maxDrift).toBe(0.5)
    expect(perSplitCmp.maxDrift).toBe(0.5)
    expect(perSplitCmp.withinDriftBudget).toBe(false)
  })

  it('extracts separate dev/heldout API metrics in metrics-snapshot and reports null when a split has no runs', () => {
    // 1. Dev-only report: heldout metrics must all be null (Red Line 5: honest measurement)
    const devOnlyReport = {
      split: 'dev',
      layers: {
        api: {
          summary: {
            total: 3,
            passed: 2,
            successRate: 0.667,
            bySplit: { dev: { total: 3, passed: 2, successRate: 0.667 } },
          },
          cases: [
            { id: 'F1a', split: 'dev', category: 'no-ui', passed: true, schema: { firstAttemptValid: null } },
            { id: 'F1b', split: 'dev', category: 'needs-ui', passed: true, schema: { firstAttemptValid: true } },
            { id: 'B1', split: 'dev', category: 'chart-table', passed: false, schema: { firstAttemptValid: false } },
          ],
        },
      },
    }
    const devMetrics = extractApiSplitMetrics(devOnlyReport)
    expect(devMetrics).toEqual({
      apiDevPassRate: 0.667,
      apiHeldoutPassRate: null,
      devFirstAttemptValidRate: 0.5,
      heldoutFirstAttemptValidRate: null,
      devRoutingNoUiErrorRate: 0,
      heldoutRoutingNoUiErrorRate: null,
      devRoutingNeedsUiMissRate: 0,
      heldoutRoutingNeedsUiMissRate: null,
      splitCounts: { dev: 3, heldout: 0 },
    })

    // 2. Legacy report (no c.split and no summary.bySplit): attributed via HELDOUT_IDS
    const legacyReport = {
      layers: {
        api: {
          summary: { total: 4, passed: 3, successRate: 0.75 },
          cases: [
            { id: 'A1', category: 'text', passed: true, schema: { firstAttemptValid: null } },
            { id: 'B1', category: 'chart-table', passed: false, schema: { firstAttemptValid: false } },
            { id: 'F11a', category: 'no-ui', passed: true, schema: { firstAttemptValid: null } },
            { id: 'F11b', category: 'needs-ui', passed: true, schema: { firstAttemptValid: true } },
          ],
        },
      },
    }
    const legacyMetrics = extractApiSplitMetrics(legacyReport)
    expect(legacyMetrics).toEqual({
      apiDevPassRate: 0.5,
      apiHeldoutPassRate: 1,
      devFirstAttemptValidRate: 0,
      heldoutFirstAttemptValidRate: 1,
      devRoutingNoUiErrorRate: null,
      heldoutRoutingNoUiErrorRate: 0,
      devRoutingNeedsUiMissRate: null,
      heldoutRoutingNeedsUiMissRate: 0,
      splitCounts: { dev: 2, heldout: 2 },
    })
  })

  it('wires split input safely via env var in .github/workflows/real-model-eval.yml', () => {
    const workflow = readFileSync(new URL('../.github/workflows/real-model-eval.yml', import.meta.url), 'utf8')
    expect(workflow).toMatch(/split:\s*\n[\s\S]*type:\s*choice[\s\S]*default:\s*dev[\s\S]*-\s*dev[\s\S]*-\s*heldout[\s\S]*-\s*all/)
    expect(workflow).toContain('EVAL_SPLIT: ${{ inputs.split }}')
    expect(workflow).toContain('--split "$EVAL_SPLIT"')
    // Tier 1 security guardrail: never interpolate ${{ inputs.split }} directly in a run: shell line
    const runLines = workflow.split(/\r?\n/).filter(l => /^\s*run:/.test(l))
    for (const line of runLines) {
      expect(line).not.toContain('${{ inputs.')
    }
  })

  it('allows non-API stages with --keep-other-layers when --split is omitted, and enforces symmetric heldout --only guard', async () => {
    // Symmetric heldout guard: dev ID under --split heldout fails fast before model call
    const neverCalled = vi.fn(async () => { throw new Error('must not be called') })
    await expect(runApiStage({ chat: neverCalled, tools: pluginTools, split: 'heldout', ids: ['A1'], log: () => {} }))
      .rejects.toThrow(/dev.*A1.*--split dev/i)
    expect(neverCalled).not.toHaveBeenCalled()

    const suite = fileURLToPath(new URL('../scripts/run-real-model-suite.mjs', import.meta.url))
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-nonapi-split-'))
    const reportPath = path.join(dir, 'report.json')
    try {
      // CLI symmetric guard: --split heldout --only A1 fails before API key check
      const heldoutDevBlocked = spawnSync(process.execPath, [suite, 'A', '--split', 'heldout', '--only', 'A1', '--report', reportPath], {
        cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: '' }, encoding: 'utf8',
      })
      expect(heldoutDevBlocked.status).toBe(1)
      expect(heldoutDevBlocked.stderr).toMatch(/dev.*A1.*--split dev/i)

      // Existing 'all' report: browser stage with --keep-other-layers and NO --split must NOT be blocked by split mismatch
      writeFileSync(reportPath, JSON.stringify({
        reportVersion: 3,
        split: 'all',
        versions: { assertions: ASSERTION_VERSION, prompt: PROMPT_VERSION },
        layers: {
          api: {
            testedAt: '2026-10-15T00:00:00Z',
            cases: [
              { id: 'A1', run: 1, split: 'dev', passed: true },
              { id: 'A4', run: 1, split: 'heldout', passed: true },
            ],
          },
        },
      }, null, 2))

      for (const args of [
        ['all', '--stage', 'browser', '--record', '--keep-other-layers'],
        ['all', '--stage', 'browser', '--only', 'R-three', '--keep-other-layers'],
      ]) {
        const res = spawnSync(process.execPath, [suite, ...args, '--report', reportPath], {
          cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: '' }, encoding: 'utf8',
        })
        expect(res.status, args.join(' ')).toBe(1)
        expect(res.stderr, args.join(' ')).toMatch(/Set DEEPSEEK_API_KEY/)
        expect(res.stderr, args.join(' ')).not.toMatch(/Split mismatch/i)
      }

      // Explicitly passing --split dev on --stage browser --keep-other-layers still enforces split consistency
      const explicitMismatch = spawnSync(process.execPath, [suite, 'all', '--stage', 'browser', '--split', 'dev', '--keep-other-layers', '--report', reportPath], {
        cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: '' }, encoding: 'utf8',
      })
      expect(explicitMismatch.status).toBe(1)
      expect(explicitMismatch.stderr).toMatch(/Split mismatch/i)

      // --append alone (without --keep-other-layers) does not trigger cross-split merge error
      const appendAlone = spawnSync(process.execPath, [suite, 'A', '--only', 'A1', '--append', '--report', reportPath], {
        cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: '' }, encoding: 'utf8',
      })
      expect(appendAlone.status).toBe(1)
      expect(appendAlone.stderr).toMatch(/Set DEEPSEEK_API_KEY/)
      expect(appendAlone.stderr).not.toMatch(/Split mismatch/i)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('backfills split on kept legacy API cases during partial reruns and recovers full split stats on half-migrated reports', () => {
    const suite = fileURLToPath(new URL('../scripts/run-real-model-suite.mjs', import.meta.url))
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-legacy-rerun-'))
    const preload = path.join(dir, 'mock-api.mjs')
    writeFileSync(preload, `
      import https from 'node:https';
      import { EventEmitter } from 'node:events';
      https.request = (_url, _options, cb) => {
        const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {};
        req.end = () => queueMicrotask(() => {
          const res = new EventEmitter(); res.statusCode = 200;
          cb(res); req.emit('response', res);
          res.emit('data', JSON.stringify({ model: 'deepseek-flash', system_fingerprint: 'fp_leg', choices: [{ message: { role: 'assistant', content: 'A sufficiently long plain text answer for an offline rerun test.' } }] }));
          res.emit('end');
        });
        return req;
      };
    `)
    const reportPath = path.join(dir, 'report.json')
    try {
      // Legacy report: no c.split and no summary.bySplit; A1/A3 fail, A2/A4 pass
      writeFileSync(reportPath, JSON.stringify({
        reportVersion: 3,
        versions: { assertions: ASSERTION_VERSION, prompt: PROMPT_VERSION },
        layers: {
          api: {
            testedAt: '2026-10-15T00:00:00Z',
            cases: [
              { id: 'A1', run: 1, category: 'text', title: 'Plain', passed: false, schema: { firstAttemptValid: false }, timing: { apiMs: 10 } },
              { id: 'A2', run: 1, category: 'text', title: 'Plain', passed: true, schema: { firstAttemptValid: null }, timing: { apiMs: 10 } },
              { id: 'A3', run: 1, category: 'text', title: 'Plain', passed: false, schema: { firstAttemptValid: false }, timing: { apiMs: 10 } },
              { id: 'A4', run: 1, category: 'text', title: 'Plain', passed: true, schema: { firstAttemptValid: null }, timing: { apiMs: 10 } },
            ],
          },
        },
      }, null, 2))

      const res = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, suite, 'A', '--only', 'A2', '--split', 'all', '--keep-other-layers', '--report', reportPath, '--out', path.join(dir, 'out')], {
        cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: 'offline-test-key' }, encoding: 'utf8',
      })
      // A1 and A3 are still failed in the merged layer, so exit code is 1
      expect(res.status).toBe(1)
      const saved = JSON.parse(readFileSync(reportPath, 'utf8'))
      expect(saved.split).toBe('all')
      expect(saved.layers.api.cases.map(c => `${c.id}:${c.split}`)).toEqual(['A1:dev', 'A2:dev', 'A3:dev', 'A4:heldout'])
      expect(saved.layers.api.summary.bySplit).toEqual({
        dev: { total: 3, passed: 1, successRate: 0.333 },
        heldout: { total: 1, passed: 1, successRate: 1 },
      })
      const md = readFileSync(reportPath.replace(/\.json$/, '.md'), 'utf8')
      expect(md).toContain('| dev | 1/3 | 33% |')
      expect(md).toContain('| heldout | 1/1 | 100% |')

      // Synthetic half-migrated report (summary.bySplit only counted 1 of 4 cases):
      // extractApiSplitMetrics, compareModelReports, and toMarkdown must all recompute from cases
      const halfMigrated = {
        split: 'all',
        command: 'node scripts/run-real-model-suite.mjs A --split all',
        generatedAt: '2026-12-16T00:00:00Z',
        model: { requested: 'deepseek-flash', reported: ['deepseek-flash'] },
        versions: { assertions: ASSERTION_VERSION, prompt: PROMPT_VERSION },
        environment: {},
        layers: {
          api: {
            summary: {
              total: 4,
              passed: 2,
              failed: 2,
              successRate: 0.5,
              byCategory: { text: { total: 4, passed: 2, successRate: 0.5 } },
              bySplit: { dev: { total: 1, passed: 1, successRate: 1 } },
            },
            cases: [
              { id: 'A1', category: 'text', title: 'Plain', passed: false, schema: { firstAttemptValid: false } },
              { id: 'A2', split: 'dev', category: 'text', title: 'Plain', passed: true, schema: { firstAttemptValid: null } },
              { id: 'A3', category: 'text', title: 'Plain', passed: false, schema: { firstAttemptValid: false } },
              { id: 'A4', category: 'text', title: 'Plain', passed: true, schema: { firstAttemptValid: null } },
            ],
          },
        },
        history: [],
      }
      expect(extractApiSplitMetrics(halfMigrated)).toMatchObject({
        apiDevPassRate: 0.3333,
        apiHeldoutPassRate: 1,
        devFirstAttemptValidRate: 0,
        splitCounts: { dev: 3, heldout: 1 },
      })
      const halfCmp = compareModelReports([halfMigrated])
      expect(halfCmp.models[0].bySplit).toEqual({
        dev: { total: 3, passed: 1, successRate: 0.333 },
        heldout: { total: 1, passed: 1, successRate: 1 },
      })
      const halfMd = toMarkdown(halfMigrated)
      expect(halfMd).toContain('| dev | 1/3 | 33% |')
      expect(halfMd).toContain('| heldout | 1/1 | 100% |')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('supports incremental --split all --only builds without deadlock and validates split integrity in compareModelReports', () => {
    const suite = fileURLToPath(new URL('../scripts/run-real-model-suite.mjs', import.meta.url))
    const dir = mkdtempSync(path.join(tmpdir(), 'ui-eval-all-incremental-'))
    const preload = path.join(dir, 'mock-api.mjs')
    writeFileSync(preload, `
      import https from 'node:https';
      import { EventEmitter } from 'node:events';
      https.request = (_url, _options, cb) => {
        const req = new EventEmitter(); req.write = () => {}; req.setTimeout = () => {};
        req.end = () => queueMicrotask(() => {
          const res = new EventEmitter(); res.statusCode = 200;
          cb(res); req.emit('response', res);
          res.emit('data', JSON.stringify({ model: 'deepseek-flash', system_fingerprint: 'fp_inc', choices: [{ message: { role: 'assistant', content: 'A sufficiently long plain text answer for incremental split test.' } }] }));
          res.emit('end');
        });
        return req;
      };
    `)
    const reportPath = path.join(dir, 'report.json')
    const runSuite = (args) => spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, suite, ...args, '--report', reportPath, '--out', path.join(dir, 'out')], {
      cwd: dir, env: { ...process.env, DEEPSEEK_API_KEY: 'offline-test-key' }, encoding: 'utf8',
    })
    try {
      // Step 1: --split all --only A1 preserves report.split = 'all'
      const first = runSuite(['A', '--split', 'all', '--only', 'A1'])
      expect(first.status, first.stderr).toBe(0)
      const afterFirst = JSON.parse(readFileSync(reportPath, 'utf8'))
      expect(afterFirst.split).toBe('all')
      expect(afterFirst.layers.api.cases.map(c => c.id)).toEqual(['A1'])

      // Step 2: --split dev / --split heldout against that 'all' report are still rejected
      expect(runSuite(['A', '--split', 'dev', '--only', 'A2', '--keep-other-layers']).status).toBe(1)
      expect(runSuite(['A', '--split', 'heldout', '--only', 'A4', '--keep-other-layers']).status).toBe(1)

      // Step 3: --split all --only A4 --keep-other-layers succeeds (no deadlock) and merges A1 + A4
      const second = runSuite(['A', '--split', 'all', '--only', 'A4', '--keep-other-layers'])
      expect(second.status, second.stderr).toBe(0)
      const afterSecond = JSON.parse(readFileSync(reportPath, 'utf8'))
      expect(afterSecond.split).toBe('all')
      expect(afterSecond.layers.api.cases.map(c => c.id)).toEqual(['A1', 'A4'])
      expect(afterSecond.layers.api.summary.bySplit).toEqual({
        dev: { total: 1, passed: 1, successRate: 1 },
        heldout: { total: 1, passed: 1, successRate: 1 },
      })
    } finally { rmSync(dir, { recursive: true, force: true }) }

    // compareModelReports: reject report claiming split='dev' whose cases actually contain heldout A4
    const cleanDev = {
      split: 'dev',
      model: { requested: 'model-a' },
      versions: { prompt: 'p1' },
      layers: { api: { summary: { total: 1, successRate: 1 }, cases: [{ id: 'A1', split: 'dev', passed: true }] } },
    }
    const corruptedDev = {
      split: 'dev',
      model: { requested: 'model-b' },
      versions: { prompt: 'p1' },
      layers: { api: { summary: { total: 2, successRate: 1 }, cases: [{ id: 'A1', split: 'dev', passed: true }, { id: 'A4', split: 'heldout', passed: true }] } },
    }
    expect(() => compareModelReports([cleanDev, corruptedDev])).toThrow(/corrupted split metadata/i)

    // compareModelReports: two 'all' reports where one is missing heldout coverage
    const fullAll = {
      split: 'all',
      model: { requested: 'model-a' },
      versions: { prompt: 'p1' },
      layers: {
        api: {
          summary: {
            total: 2,
            successRate: 1,
            bySplit: { dev: { total: 1, passed: 1, successRate: 1 }, heldout: { total: 1, passed: 1, successRate: 1 } },
          },
          cases: [],
        },
      },
    }
    const partialAll = {
      split: 'all',
      model: { requested: 'model-b' },
      versions: { prompt: 'p1' },
      layers: {
        api: {
          summary: {
            total: 1,
            successRate: 1,
            bySplit: { dev: { total: 1, passed: 1, successRate: 1 } },
          },
          cases: [],
        },
      },
    }
    expect(() => compareModelReports([fullAll, partialAll])).toThrow(/mismatched split coverage/i)
    const flaggedPartial = compareModelReports([fullAll, partialAll], { allowMixedSplits: true })
    expect(flaggedPartial.splitMismatch).toBe(true)
    expect(flaggedPartial.withinDriftBudget).toBe(false)
    expect(flaggedPartial.split).toBe('mixed')
  })
})
