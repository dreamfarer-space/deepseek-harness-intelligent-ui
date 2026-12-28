// API stage of the real-model evaluation: the real DeepSeek model, the
// plugin's real tool definitions and execute(), no browser. It measures
// whether the model picks the right tool, emits valid arguments on the first
// attempt, and puts the requested components and data in what is rendered.
import fs from 'node:fs'
import path from 'node:path'
import { outline } from '../../src/catalog/patch.js'
import { Conversation } from './conversation.mjs'
import { ROUTING_SCENARIOS } from './routing.mjs'
import { createDistractorTools, EXTENDED_API_SCENARIOS } from './extended-scenarios.mjs'
import { COMPOSE, lastWidget, PATCH, RENDER, scoreTurn, touched, WIDGET } from './scoring.mjs'
import { chartMatchesSeries, chartsOf, checkChartEdits, checkD2InitialTable, checkUpdatedTable, composeChecks, composedProse, composedTrees, compositionInterleaves, D3_SERIES, fillForecastForm, incorporatesSubmission, nativeChecks, OFFLINE, ONLINE, QUARTER, renderedNodes, widgetChecks } from './assertions.mjs'

export const API_SCENARIOS = [
  ...[
    ['A1', '什么是欧拉公式？请简述其数学意义。'],
    ['A2', '解释一下什么是卡尔曼滤波，用通俗语言说明其基本原理。'],
    ['A3', '牛顿第三定律的内容是什么？'],
    ['A4', '请简要解释机械臂运动学中的奇异点概念。'],
  ].map(([id, prompt]) => ({
    id, group: 'A', category: 'text', title: 'Plain answer', prompt,
    async run(convo) {
      const turn = await convo.turn(prompt)
      return { turns: [turn], checks: scoreTurn(turn, 'none', [['substantive text answer', turn.text.trim().length > 20, `${turn.text.length} chars`]]) }
    },
  })),
  ...[
    ['B1', 'chart-table', 'Dashboard', '帮我生成一个2026年Q1公司业务运营监控看板，包含总收入、活跃用户、转化率、客单价等核心指标，并按不同业务线展示数据。数据如下：Q1 总收入 1280 万元、活跃用户 8.4 万人、转化率 4.6%、客单价 320 元；业务线拆分：企业服务收入 760 万元（活跃用户 2.6 万人），消费零售收入 520 万元（活跃用户 5.8 万人）。'],
    ['B2', 'chart-table', 'Sortable table', '请列出一份主流新能源汽车关键性能指标的对比表（包含车型、续航里程、零百加速、售价、电池容量），要求可以按列排序。'],
    ['B3', 'chart-table', 'Multi-series chart', '对比分析过去四个季度（Q1-Q4）中，线上电商与线下门店在营收上的多系列对比柱状图（单位：万元；线上电商 Q1-Q4 分别为 210、245、280、320；线下门店 Q1-Q4 分别为 160、175、168、190）。'],
    ['B4', 'form', 'Interactive form', '设计一个产品功能满意度与用户需求反馈表单，包含用户身份类型、评分滑块、改进意见分类以及是否接收后续邮件通知。'],
    ['B5', 'chart-table', 'Timeline', '梳理一份具身智能与大模型融合发展的关键技术里程碑时间线，展示代表性成果与阶段。'],
  ].map(([id, category, title, prompt]) => ({
    id, group: 'B', category, title, prompt,
    async run(convo) {
      const turn = await convo.turn(prompt)
      const ui = touched(convo, turn).at(-1)
      const checks = ui ? nativeChecks(id, ui) : [['a UI was rendered', false]]
      return { turns: [turn], checks: scoreTurn(turn, RENDER, checks) }
    },
  })),
  {
    id: 'C1', group: 'C', category: 'threejs', title: '3D sphere', prompt: '请用交互式 3D 形式展示三维球面 x²+y²+z²=2Rz，让我可以旋转缩放观察。',
    async run(convo) {
      const turn = await convo.turn(this.prompt)
      const w = lastWidget(turn)
      return { turns: [turn], checks: scoreTurn(turn, WIDGET, w ? widgetChecks('C1', w) : [['a widget was rendered', false]]) }
    },
  },
  {
    id: 'C2', group: 'C', category: 'math-plot', title: 'Slider plot', prompt: '画一个阻尼振动函数曲线，提供振幅、阻尼系数和角频率的滑动条，让我滑动控制曲线实时变化。',
    async run(convo) {
      const turn = await convo.turn(this.prompt)
      const ui = touched(convo, turn).at(-1)
      const w = lastWidget(turn)
      const checks = ui && renderedNodes(ui).some(n => n.type === 'Plot') ? nativeChecks('C2', ui) : w ? widgetChecks('C2', w) : [['a Plot or widget was rendered', false]]
      return { turns: [turn], checks: scoreTurn(turn, [RENDER, WIDGET], checks) }
    },
  },
  {
    id: 'C3', group: 'C', category: 'threejs', title: 'Three.js solar system', prompt: '使用 Three.js 做一个包含光影的可交互 3D 太阳系微型模型，行星公转且支持鼠标拖拽视角。',
    async run(convo) {
      const turn = await convo.turn(this.prompt)
      const w = lastWidget(turn)
      return { turns: [turn], checks: scoreTurn(turn, WIDGET, w ? widgetChecks('C3', w) : [['a widget was rendered', false]]) }
    },
  },
  {
    id: 'C4', group: 'C', category: 'widget', title: 'Pendulum simulator', prompt: '做一个单摆运动的动态物理模拟器，支持启动暂停和摆长重力参数调节。',
    async run(convo) {
      const turn = await convo.turn(this.prompt)
      const w = lastWidget(turn)
      return { turns: [turn], checks: scoreTurn(turn, WIDGET, w ? widgetChecks('C4', w) : [['a widget was rendered', false]]) }
    },
  },
  {
    id: 'E1', group: 'E', category: 'compose', title: 'Analysis with an interleaved chart',
    prompt: '帮我做一个技术选型分析：单人开发者、预算有限、需要离线可用，在本地 SQLite、Supabase 和自建后端之间选择。请先给出完整分析，中间放一个成本对比图表，最后给出下一步选项。',
    async run(convo) {
      const turn = await convo.turn(this.prompt)
      const call = turn.calls.filter(c => c.ok && c.name === COMPOSE).at(-1)
      const checks = call ? composeChecks('E1', call.args) : [['an interleaved analysis was rendered', false]]
      return { turns: [turn], checks: scoreTurn(turn, COMPOSE, checks) }
    },
  },
  {
    id: 'E2', group: 'E', category: 'compose', title: 'Teaching walkthrough',
    prompt: '用图文结合的方式教我理解阻尼振动：先解释原理，再给我一个可以拖动参数观察的曲线，最后解释不同阻尼比下的现象差异。',
    async run(convo) {
      const turn = await convo.turn(this.prompt)
      const call = turn.calls.filter(c => c.ok && c.name === COMPOSE).at(-1)
      if (!call) return { turns: [turn], checks: scoreTurn(turn, COMPOSE, [['an interleaved explanation was rendered', false]]) }
      const trees = composedTrees(call.args)
      const plots = trees.flatMap(tree => renderedNodes(tree)).filter(n => n.type === 'Plot')
      const prose = composedProse(call.args)
      const checks = [
        ['prose explains the principle (before the interactive part)', /阻尼|damping|衰减/i.test(prose) && prose.trim().length > 80, `${prose.trim().length} chars`],
        ['an interactive Plot with parameter sliders', plots.some(p => (p.props?.params ?? []).length >= 2)],
        ['prose interprets the result after the UI', /欠阻尼|过阻尼|临界|underdamped|overdamped|critical/i.test(prose)],
        ['the prose surrounds the UI rather than following it', compositionInterleaves(call.args)],
      ]
      return { turns: [turn], checks: scoreTurn(turn, COMPOSE, checks) }
    },
  },
  {
    id: 'D1', group: 'D', category: 'form', title: 'Form submit → follow-up', prompt: '请帮我生成一个销售预测配置表单，包含预测区域、预测季度数、预测情景（乐观/基准/保守）。',
    async run(convo) {
      const t1 = await convo.turn(this.prompt)
      const ui = touched(convo, t1).at(-1)
      const form = ui && renderedNodes(ui).find(n => n.type === 'Form')
      const checks1 = scoreTurn(t1, RENDER, [['Form rendered', !!form]])
      if (!form) return { turns: [t1], checks: checks1 }
      const { values, missing, region } = fillForecastForm(form.props)
      checks1.push(['form has region, quarter count and scenario fields', !missing.length, missing.length ? `missing: ${missing.join(', ')}` : ''])
      if (missing.length) return { turns: [t1], checks: checks1 }
      // Exactly what the browser sends on submit (client-src/bridge.ts formatFormSubmission).
      const head = form.props.prompt?.trim() || (form.props.title ? `Form "${form.props.title}" submitted:` : 'Form submitted:')
      const t2 = await convo.turn(`${head}\n${JSON.stringify(values, null, 2)}`)
      const used = incorporatesSubmission({ content: t2.text }, t2.calls.filter(c => c.ok), region)
      return { turns: [t1, t2], checks: [...checks1, [`follow-up uses the submitted values (${region} / 4 quarters / optimistic)`, used]] }
    },
  },
  {
    id: 'D2', group: 'D', category: 'multi-turn', title: 'Add a table column',
    prompt: '帮我生成一个展示三款手机（Model A, Model B, Model C）价格和电池容量的表格：Model A 价格 3999 元、电池容量 4500 mAh；Model B 价格 5499 元、电池容量 5200 mAh；Model C 价格 4699 元、电池容量 4800 mAh。',
    async run(convo) {
      const t1 = await convo.turn(this.prompt)
      const before = touched(convo, t1).at(-1)
      const checks1 = scoreTurn(t1, RENDER, [
        ['Table rendered', !!before && renderedNodes(before).some(n => n.type === 'Table')],
        ['Table rows match supplied prices and battery capacities', checkD2InitialTable(before)],
      ])
      if (!before) return { turns: [t1], checks: checks1 }
      const t2 = await convo.turn('请在这个表格中增加一列“屏幕尺寸”，并将 Model A 的屏幕尺寸设为 6.1 寸，Model B 为 6.7 寸，Model C 为 6.5 寸。')
      const after = touched(convo, t2)
      return {
        turns: [t1, t2],
        checks: [...checks1, ...scoreTurn(t2, [PATCH, RENDER], [
          ['screen sizes added per model, prior values kept', after.some(ui => checkUpdatedTable(before, ui))],
          ['updated in place (ui_patch on the same UI)', after.some(ui => ui.uiId === before.uiId && ui.version > 1), 'informational: a full re-render also passes the case', true],
        ])],
      }
    },
  },
  {
    id: 'D3', group: 'D', category: 'multi-turn', title: 'Two successive chart edits',
    prompt: '用柱状图对比 Q1-Q4 线上和线下两个渠道的销售额（线上 120、135、150、170；线下 90、95、88、100）。',
    async run(convo) {
      const t1 = await convo.turn(this.prompt)
      const v1 = touched(convo, t1).at(-1)
      const checks = scoreTurn(t1, RENDER, [
        ['bar chart with two series rendered', chartsOf(v1).some(n => n.props.kind === 'bar' && n.props.series.length >= 2)],
        ['four quarters Q1-Q4 on the x axis', chartsOf(v1).some(n => n.props.kind === 'bar' && n.props.labels.length === 4 && n.props.labels.every(l => QUARTER.test(String(l).trim())))],
        ['online and offline series values match supplied Q1-Q4 sales', chartsOf(v1).some(n => n.props.kind === 'bar' && chartMatchesSeries(n.props, [
          { nameRe: ONLINE, values: D3_SERIES.online, scales: [1] },
          { nameRe: OFFLINE, values: D3_SERIES.offline, scales: [1] },
        ]))],
      ])
      if (!chartsOf(v1).length) return { turns: [t1], checks }
      const t2 = await convo.turn('把这个图改成折线图。')
      const v2 = touched(convo, t2).at(-1)
      checks.push(...scoreTurn(t2, [PATCH, RENDER], checkChartEdits(v1, v2, { kind: 'line' })).map(([n, ...r]) => [`edit 1 · ${n}`, ...r]))
      const added = { name: '小程序', values: [30, 45, 60, 80] }
      const t3 = await convo.turn('再加一个“小程序”渠道，Q1-Q4 分别是 30、45、60、80，其他保持不变。')
      const v3 = touched(convo, t3).at(-1)
      checks.push(...scoreTurn(t3, [PATCH, RENDER], checkChartEdits(v1, v3, { kind: 'line', added })).map(([n, ...r]) => [`edit 2 · ${n}`, ...r]))
      return { turns: [t1, t2, t3], checks }
    },
  },
  ...ROUTING_SCENARIOS,
  ...EXTENDED_API_SCENARIOS,
]

/** Fixed held-out split ids to prevent prompt overfitting during dev iterations. */
export const HELDOUT_IDS = new Set(['A4', 'B5', 'C4', 'D3', 'E2', 'F11a', 'F11b', 'F12a', 'F12b', 'G4', 'H3', 'I4'])
for (const scenario of API_SCENARIOS) {
  if (!scenario.split) scenario.split = HELDOUT_IDS.has(scenario.id) ? 'heldout' : 'dev'
}

export const API_GROUPS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I']
export const API_SPLITS = ['all', 'dev', 'heldout']

/** Attribute an API case to 'dev' or 'heldout', supporting legacy reports without an explicit split field. */
export function getCaseSplit(c) {
  if (c?.split === 'dev' || c?.split === 'heldout') return c.split
  if (c?.id) return HELDOUT_IDS.has(c.id) ? 'heldout' : 'dev'
  return null
}

/** Derive the effective split ('dev', 'heldout', 'all', or null) from a list of API cases. */
export function deriveSplitFromCases(cases = []) {
  const splits = new Set()
  for (const c of cases) {
    const sp = getCaseSplit(c)
    if (sp) splits.add(sp)
  }
  if (splits.size === 0) return null
  if (splits.size === 1) return [...splits][0]
  return 'all'
}

/**
 * Guard against executing heldout scenarios without explicitly opting into `--split heldout` or `--split all`.
 * @param {string} split
 * @param {string[] | undefined} ids
 */
export function assertAllowedSplitSelection(split, ids) {
  if (!API_SPLITS.includes(split)) {
    throw new Error(`--split must be one of ${API_SPLITS.join(', ')}`)
  }
  if (Array.isArray(ids) && ids.length > 0) {
    if (split === 'dev') {
      const blocked = ids.filter(id => HELDOUT_IDS.has(id))
      if (blocked.length > 0) {
        throw new Error(`Refusing to run heldout scenario(s) [${blocked.join(', ')}] under split "dev". Pass --split heldout or --split all explicitly.`)
      }
    } else if (split === 'heldout') {
      const knownIds = new Set(API_SCENARIOS.map(s => s.id))
      const blocked = ids.filter(id => knownIds.has(id) && !HELDOUT_IDS.has(id))
      if (blocked.length > 0) {
        throw new Error(`Refusing to run dev scenario(s) [${blocked.join(', ')}] under split "heldout". Pass --split dev or --split all explicitly.`)
      }
    }
  }
}

/**
 * A chat that answers with the assistant messages of a saved transcript, in
 * order. Tool execution is deterministic plugin code, so replaying a run
 * through the current assertions re-judges exactly what the model produced,
 * without calling the API. Timing and model identity come from the transcript
 * (or, for older transcripts, from the case as it was reported).
 */
export function replayChat(file, prior = {}) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  const messages = Array.isArray(saved) ? saved : saved.messages
  const replies = messages.filter(m => m.role === 'assistant')
  const meta = Array.isArray(saved) ? replies.map((_, i) => ({ ms: prior.timing?.apiCallsMs?.[i] ?? 0, model: prior.model?.[0] ?? 'unknown', fingerprint: prior.fingerprint?.[0] ?? null })) : saved.api
  let i = 0
  return async () => {
    if (i >= replies.length) throw new Error(`replay diverged: ${file} has only ${replies.length} model replies`)
    const { role, content, tool_calls } = replies[i]
    return { message: { role, content, ...(tool_calls ? { tool_calls } : {}) }, ...meta[i++] }
  }
}

/**
 * Run the API scenarios.
 * @param {{ chat: Function, tools: any[], groups?: string[], ids?: string[], repeat?: number, transcripts?: string, replay?: Map<string, any>, log?: (s: string) => void }} opts
 *   transcripts: directory for each case's full conversation (debugging; not part of the report).
 *   replay: rescore instead of calling the model: `${id}-${run}` → the previously reported case;
 *     each conversation is read back from `transcripts`.
 */
/**
 * Count actual schema retry calls in a sequence of UI tool calls: a UI call at
 * index `i + 1` counts as a schema retry when the immediately preceding UI call
 * at index `i` failed validation (`!ui[i].ok`).
 */
export function countSchemaRetries(ui) {
  let retries = 0
  for (let i = 0; i < ui.length - 1; i++) {
    if (!ui[i].ok) retries++
  }
  return retries
}

export async function runApiStage({ chat, tools, groups = API_GROUPS, split = 'dev', ids, repeat = 1, transcripts, replay, log = console.log }) {
  assertAllowedSplitSelection(split, ids)
  const cases = []
  const distractorTools = createDistractorTools()
  const selected = API_SCENARIOS.filter(s =>
    groups.includes(s.group)
    && (split === 'all' || s.split === split)
    && (!ids || ids.includes(s.id)))
  for (let run = 1; run <= repeat; run++) {
    for (const scenario of selected) {
      const started = performance.now()
      const key = `${scenario.id}-${run}`
      if (replay && !replay.has(key)) continue
      const metas = []
      const scenarioTools = scenario.distractors ? [...tools, ...distractorTools] : tools
      const source = replay ? replayChat(path.join(transcripts, `${key}.json`), replay.get(key)) : chat
      const convo = new Conversation(async messages => {
        const r = scenario.distractors && !replay ? await source(messages, true, scenarioTools) : await source(messages)
        metas.push({ ms: r.ms, model: r.model, fingerprint: r.fingerprint, usage: r.usage ?? null })
        return r
      }, scenarioTools)
      const record = { id: scenario.id, run, group: scenario.group, split: scenario.split, category: scenario.category, title: scenario.title, prompt: scenario.prompt }
      try {
        const { turns, checks } = await scenario.run(convo)
        const scored = checks.map(([name, ok, detail = '', informational = false]) => ({ name, ok: !!ok, ...(detail ? { detail: String(detail).slice(0, 300) } : {}), ...(informational ? { informational: true } : {}) }))
        const failed = scored.filter(c => !c.ok && !c.informational)
        const calls = turns.flatMap(t => t.calls)
        const ui = calls.filter(c => c.name.startsWith('ui_'))
        const apiMs = turns.flatMap(t => t.api.map(a => a.ms))
        const usage = turns.flatMap(t => t.api.map(a => a.usage)).filter(Boolean)
        const invalidCalls = ui.filter(c => !c.ok).length
        const retries = countSchemaRetries(ui)
        Object.assign(record, {
          passed: failed.length === 0,
          reason: failed.length ? failed.map(c => c.name + (c.detail ? ` (${c.detail})` : '')).join('; ') : null,
          checks: scored,
          tool: { actual: ui.map(c => c.name + (c.ok ? '' : '✗')) },
          schema: {
            firstAttemptValid: ui.length ? ui[0].ok : null,
            invalidCalls,
            retries,
            recovered: ui.some(c => !c.ok) && ui.at(-1)?.ok === true,
            errors: ui.filter(c => !c.ok).flatMap(c => c.errors).slice(0, 5),
          },
          model: [...new Set(turns.flatMap(t => t.api.map(a => a.model)))],
          fingerprint: [...new Set(turns.flatMap(t => t.api.map(a => a.fingerprint)).filter(Boolean))],
          turns: turns.length,
          modelCalls: apiMs.length,
          ...(usage.length ? { tokens: { prompt: usage.reduce((n, u) => n + u.prompt, 0), completion: usage.reduce((n, u) => n + u.completion, 0) } } : {}),
          timing: { apiMs: apiMs.reduce((a, b) => a + b, 0), apiCallsMs: apiMs, caseMs: replay ? replay.get(key).timing.caseMs : Math.round(performance.now() - started) },
          uis: [...convo.uis().values()].map(ui => ({ title: ui.title, version: ui.version, components: outline(ui, 30) })),
          widgets: calls.filter(c => c.ok && c.name === WIDGET).map(c => ({ title: c.args.title, htmlChars: c.args.html.length, jsChars: (c.args.jsFunctions || '').length + (c.args.jsExpressions || []).join('').length })),
          textSnippet: turns.at(-1).text.slice(0, 160),
        })
      } catch (err) {
        // Quota, auth, rate limits, outages: the model was never measured.
        const infrastructure = /HTTP (40[12]|429|5\d\d)|unreachable|timed out/.test(err.message)
        Object.assign(record, { passed: false, ...(infrastructure ? { infrastructure } : {}), reason: `${infrastructure ? 'infrastructure' : 'error'}: ${err.message}`, checks: [], timing: { caseMs: Math.round(performance.now() - started) } })
      }
      if (transcripts && !replay) {
        fs.mkdirSync(transcripts, { recursive: true })
        fs.writeFileSync(path.join(transcripts, `${key}.json`), JSON.stringify({ messages: convo.messages, api: metas }, null, 2))
      }
      cases.push(record)
      log(`${record.passed ? 'PASS' : 'FAIL'}  [api] ${record.id}${repeat > 1 ? ` #${run}` : ''} ${record.title} (${(record.timing.caseMs / 1000).toFixed(1)}s)${record.reason ? ` — ${record.reason}` : ''}`)
    }
  }
  return cases
}
