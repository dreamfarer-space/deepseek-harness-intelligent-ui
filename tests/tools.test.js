import { describe, expect, it } from 'vitest'
import { DEFAULTS, clientPolicy, resolveConfig } from '../src/config.js'
import { guidanceText } from '../src/guidance.js'
import { createRenderTool, RENDER_TOOL } from '../src/tools/render.js'
import { createComposeTool } from '../src/tools/compose.js'
import { createWidgetTool, validateWidget, widgetSize, WIDGET_FIELDS, WIDGET_TOOL } from '../src/tools/widget.js'
import { uiPrompt } from '../src/commands.js'

const config = resolveConfig({})

describe('ui_render tool', () => {
  const tool = createRenderTool(config)

  it('acknowledges a valid tree with a model-facing summary', async () => {
    const value = await tool.execute({
      title: 'Plan',
      root: 'r',
      components: [{ id: 'r', type: 'List', props: { items: ['a', 'b'] } }],
    })
    expect(value.ok).toBe(true)
    expect(value.summary).toMatch(/"Plan" is now displayed/)
    expect(tool.output.render({}, value)[0].text).toBe(value.summary)
  })

  it('returns ok=false with fixable errors instead of throwing', async () => {
    const value = await tool.execute({ root: 'r', components: [{ id: 'r', type: 'Nope' }] })
    expect(value.ok).toBe(false)
    expect(value.errors.join()).toMatch(/unknown component type/)
    expect(tool.output.render({}, value)[0].text).toMatch(/- components\[0\]/)
  })

  it('persists the browser policy in presentationMeta', () => {
    expect(tool.output.presentationMeta({}, { ok: true, summary: '' })).toEqual({ ok: true, policy: clientPolicy(config) })
  })

  it('declares a schema inside the DSH JSON-schema subset (no $ref, object root)', () => {
    expect(tool.name).toBe(RENDER_TOOL)
    expect(tool.parameters.type).toBe('object')
    expect(JSON.stringify(tool.parameters)).not.toMatch(/\$ref|anyOf|allOf/)
  })
})

describe('ui_render_widget tool', () => {
  const tool = createWidgetTool(config)

  it('lists parameters in the streaming order', () => {
    expect(Object.keys(tool.parameters.properties)).toEqual(WIDGET_FIELDS)
    expect(tool.name).toBe(WIDGET_TOOL)
    expect(tool.description).toMatch(/PARAMETER ORDER IS CRITICAL/)
  })

  it('accepts a widget and rejects script tags, bad types and oversize payloads', async () => {
    expect((await tool.execute({ html: '<div id=x></div>', css: '#x{}', jsExpressions: ['1'] })).ok).toBe(true)
    expect(validateWidget({ html: '<script>alert(1)</script>' }, config).join()).toMatch(/must not contain <script>/)
    expect(validateWidget({ html: '<script/src="https://example.com/a.js"></script>' }, config).join()).toMatch(/must not contain <script>/)
    expect(validateWidget({ html: '<SCRIPT\tsrc="x"></SCRIPT>' }, config).join()).toMatch(/must not contain <script>/)
    expect(validateWidget({ html: '<div>ok</div><script' }, config).join()).toMatch(/must not contain <script>/)
    expect(validateWidget({ html: 'x', jsExpressions: 'go()' }, config).join()).toMatch(/array of strings/)
    expect(validateWidget({ css: 'a{}' }, config).join()).toMatch(/html: required/)
    expect(validateWidget({ html: 'x'.repeat(DEFAULTS.maxWidgetBytes + 1) }, config).join()).toMatch(/limit is/)
  })

  it('counts title and placeholderMessages in widgetSize and against maxWidgetBytes', () => {
    const tightConfig = resolveConfig({ maxWidgetBytes: 1000 })
    const bigTitle = { title: 't'.repeat(200_000), html: '<div>ok</div>' }
    expect(widgetSize(bigTitle)).toBe(200_000 + '<div>ok</div>'.length)
    expect(validateWidget(bigTitle, tightConfig).join()).toMatch(/limit is 1000/)

    const bigPlaceholders = { html: '<div>ok</div>', placeholderMessages: ['p'.repeat(200_000)] }
    expect(widgetSize(bigPlaceholders)).toBe(200_000 + '<div>ok</div>'.length)
    expect(validateWidget(bigPlaceholders, tightConfig).join()).toMatch(/limit is 1000/)
  })

  it('mentions the configured CDN and network policy to the model', () => {
    const offline = createWidgetTool(resolveConfig({ cdnAllowlist: ['https://cdn.example'], allowNetwork: false }))
    expect(offline.description).toMatch(/https:\/\/cdn\.example/)
    // The off-state wording must stay accurate: connect-src is what is blocked,
    // not every request (resource elements still reach allowlisted origins).
    expect(offline.description).toMatch(/fetch\/XHR\/WebSocket are blocked/)
    expect(offline.description).toMatch(/Never navigate the widget's own frame/)
    const online = createWidgetTool(resolveConfig({ allowNetwork: true }))
    expect(online.description).toMatch(/fetch\(\) to those origins is allowed/)
  })
})

describe('config and guidance', () => {
  it('rejects unknown keys', () => {
    expect(() => resolveConfig({ enableWidgets: true })).toThrow(/unknown config key "enableWidgets"/)
  })

  it('only mentions enabled tools', () => {
    const catalogOnly = guidanceText({ enableCatalog: true, enableWidget: false })
    expect(catalogOnly).toMatch(RENDER_TOOL)
    expect(catalogOnly).not.toMatch(WIDGET_TOOL)
    expect(guidanceText({ enableCatalog: false, enableWidget: false })).toBe('')
    const widgetOnly = guidanceText({ enableCatalog: false, enableWidget: true })
    expect(widgetOnly).not.toMatch(/Use `ui_render` for dashboards/)
    expect(widgetOnly).not.toContain('catalog blocks')
    expect(uiPrompt('show x', { enableCatalog: false, enableWidget: true })).toMatch(/using ui_render_widget or ui_compose;/)
    expect(uiPrompt('show x', { enableCatalog: false, enableWidget: true, enableCompose: false })).toMatch(/using ui_render_widget;/)
    const disabled = resolveConfig({ enableCompose: false })
    expect(createRenderTool(disabled).description).not.toContain('ui_compose')
    expect(createWidgetTool(disabled).description).not.toContain('ui_compose')
    expect(createRenderTool(config).description).toContain('ui_compose')
    expect(createWidgetTool(config).description).toContain('ui_compose')
  })

  it('keeps the analysis-scenario guidance without a fixed sentence limit', () => {
    const text = guidanceText({ enableCatalog: true, enableWidget: true })
    expect(text).toMatch(/ui_compose/)
    expect(text).toMatch(/never shorten the reasoning to fit a card/)
    expect(text).not.toMatch(/at most one or two sentences; do not restate the UI/)
    expect(text).toMatch(/Dashboard or visualization-led answers: at most one or two sentences/)
    expect(text).toMatch(/all chosen answers together when multiple Choice cards/)
    expect(text).toMatch(/ask_user_question/)
  })

})

/**
 * Regression suite for the review of Issue #84: the published tool schemas and
 * descriptions must expose the `computed` contract both tools accept.
 */
describe('published computed capability', () => {
  it('documents computed in the ui_render parameters and description', () => {
    const tool = createRenderTool(config)
    const computed = tool.parameters.properties.computed
    expect(computed.type).toBe('array')
    expect(computed.items.required).toEqual(['id', 'expr'])
    expect(computed.items.properties.format.properties.style.enum).toEqual(['decimal', 'currency', 'percent'])
    expect(tool.description).toMatch(/computed/)
    expect(tool.description).toMatch(/\{\{id\}\}/)
  })

  it('documents computed on ui_compose catalog blocks with the same contract', () => {
    const tool = createComposeTool(config)
    const computed = tool.parameters.properties.blocks.items.properties.computed
    expect(computed.type).toBe('array')
    expect(computed.items.required).toEqual(['id', 'expr'])
    expect(computed.items.properties).toEqual(createRenderTool(config).parameters.properties.computed.items.properties)
    expect(computed.description).toMatch(/unique across the whole composition/)
    expect(tool.description).toMatch(/computed/)
  })

  it('accepts the documented shape end to end', async () => {
    const tool = createRenderTool(config)
    const value = await tool.execute({
      root: 's',
      computed: [{ id: 'total', expr: 'qty * 2', format: { style: 'currency', currency: 'USD' } }],
      components: [
        { id: 's', type: 'Stack', children: ['f', 'bar'] },
        { id: 'f', type: 'Form', props: { fields: [{ name: 'qty', label: 'Qty', type: 'range', min: 0, max: 100, default: 2 }] } },
        { id: 'bar', type: 'Progress', props: { value: { $computed: 'total' } } },
      ],
    })
    expect(value.ok).toBe(true)
  })

  it('includes suggested fixes in failed ui_render tool output and presentationMeta normalized tree in default lenient mode', async () => {
    expect(DEFAULTS.lenientValidation).toBe(true)
    expect(config.lenientValidation).toBe(true)
    const strictTool = createRenderTool({ ...config, lenientValidation: false })
    const bad = {
      root: 'a',
      components: [{ id: 'a', type: 'Alert', props: { items: ['One', 'Two'] } }],
    }
    const failed = await strictTool.execute(bad, { callId: 'r-bad' })
    expect(failed.ok).toBe(false)
    expect(failed.fixes?.length).toBeGreaterThan(0)
    const renderedText = strictTool.output.render(bad, failed)[0].text
    expect(renderedText).toContain('Suggested fixes:')
    expect(renderedText).toContain('replace Alert props.items with props.text')

    const lenientTool = createRenderTool(config)
    expect(lenientTool.output.schema.properties.normalized).toEqual({ type: 'object' })
    expect(createComposeTool(config).output.schema.properties.normalized).toEqual({ type: 'object' })
    const deepFreeze = obj => {
      if (obj && typeof obj === 'object') {
        Object.freeze(obj)
        for (const v of Object.values(obj)) deepFreeze(v)
      }
      return obj
    }
    const recovered = await lenientTool.execute(deepFreeze(structuredClone(bad)), { callId: 'r-ok' })
    expect(recovered.ok).toBe(true)
    expect(recovered.normalized?.components[0].props.text).toContain('One')
    const meta = lenientTool.output.presentationMeta(bad, recovered)
    expect(meta.normalized?.components[0].props.text).toContain('Two')

    const lenientCompose = createComposeTool(config)
    const frozenComp = deepFreeze({
      title: 'Frozen test',
      blocks: [{
        id: 'b1',
        type: 'catalog',
        blocks_note: 'note',
        root: 'g',
        components: [{ id: 'g', type: 'Grid', columns: 2, gap: 12, children: [] }],
      }],
    })
    const compRecovered = await lenientCompose.execute(frozenComp, { callId: 'c-ok' })
    expect(compRecovered.ok).toBe(true)
    expect(compRecovered.normalized?.blocks[0].components[0].props).toEqual({ columns: 2, gap: 12 })
    // Every property in execute() output must be lossless JSON (no `undefined` values, which DSH 0.2.2 rejects).
    const hasUndefinedValue = v => {
      if (v === undefined) return true
      if (!v || typeof v !== 'object') return false
      return Object.values(v).some(hasUndefinedValue)
    }
    expect(hasUndefinedValue(compRecovered)).toBe(false)
    expect(hasUndefinedValue(recovered)).toBe(false)
  })
})
