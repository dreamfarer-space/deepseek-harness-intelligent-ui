import { describe, expect, it } from 'vitest'
import { Config, DEFAULTS, VOLATILE_BOUNDS, clientPolicy, resolveConfig } from '../src/config.js'
import { policyFromMeta } from '../client-src/policy.ts'
import { createWidgetTool, validateWidget } from '../src/tools/widget.js'
import { createComposeTool } from '../src/tools/compose.js'
import { createRenderTool } from '../src/tools/render.js'
import { createPatchTool } from '../src/tools/patch.js'

describe('config', () => {
  it('exposes only widget policy fields as live (volatile) settings', () => {
    const dict = Config.toJSON()
    const root = dict.refs[dict.uid]
    const volatile = Object.entries(root.dict)
      .filter(([, ref]) => dict.refs[ref].meta.volatile === true)
      .map(([key]) => key)
      .sort()
    expect(volatile).toEqual([
      'allowNetwork', 'cdnAllowlist', 'mapTileAttribution', 'mapTileMaxZoom', 'mapTileUrl', 'maxWidgetBytes', 'maxWidgetHeight', 'mediaAllowedOrigins', 'openLinkAllowedOrigins', 'sendPromptMaxChars',
    ])
  })

  it('resolves schema defaults, including volatile references', () => {
    expect({ ...resolveConfig(Config({})) }).toEqual(DEFAULTS)
  })

  it('reads volatile values at use time so settings edits apply without remounting', () => {
    let height = 600
    let origins = ['https://example.com']
    const config = resolveConfig({
      maxWidgetHeight: { get: () => height },
      openLinkAllowedOrigins: { get: () => origins },
    })
    expect(clientPolicy(config)).toMatchObject({ maxHeight: 600, openLinkOrigins: ['https://example.com'] })
    height = 900
    origins = []
    expect(clientPolicy(config)).toMatchObject({ maxHeight: 900, openLinkOrigins: [] })
  })

  it('passes a usable tile template to the browser and drops anything else', () => {
    const tiles = (mapTileUrl, extra = {}) => clientPolicy(resolveConfig({ mapTileUrl, ...extra })).mapTiles
    expect(tiles('')).toBeNull()
    expect(tiles('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { mapTileAttribution: '© OpenStreetMap contributors', mapTileMaxZoom: 19 }))
      .toEqual({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors', maxZoom: 19 })
    expect(tiles('http://tile.example/{z}/{x}/{y}.png')).toBeNull()
    expect(tiles('https://tile.example/{z}/{x}.png')).toBeNull()
    expect(tiles('javascript:alert(1)//{z}{x}{y}')).toBeNull()
  })

  it('falls back to defaults when a live reference is unset and rejects unknown keys', () => {
    expect(resolveConfig({ maxWidgetBytes: { get: () => undefined } }).maxWidgetBytes).toBe(DEFAULTS.maxWidgetBytes)
    expect(() => resolveConfig({ bogus: true })).toThrow(/unknown config key/)
  })
})


describe('live policy on registered tools', () => {
  it('revokes permissions in every subsequent result without rebuilding tools', () => {
    let allowNetwork = true
    let cdn = ['https://cdn.example']
    let origins = ['https://links.example']
    let maxHeight = 900
    let sendPromptMaxChars = 2000
    const config = resolveConfig({
      allowNetwork: { get: () => allowNetwork },
      cdnAllowlist: { get: () => cdn },
      openLinkAllowedOrigins: { get: () => origins },
      maxWidgetHeight: { get: () => maxHeight },
      sendPromptMaxChars: { get: () => sendPromptMaxChars },
    })
    const tools = [createWidgetTool(config), createComposeTool(config), createRenderTool(config), createPatchTool(config)]
    const previous = tools.map(tool => tool.output.presentationMeta({}, { ok: true, ui: {} }))
    for (const meta of previous) expect(meta.policy).toEqual({ cdn, allowNetwork: true, openLinkOrigins: origins, maxHeight: 900, sendPromptMaxChars: 2000, mapTiles: null, allowMedia: true, mediaOrigins: [] })
    for (const tool of tools.slice(0, 2)) {
      expect(tool.description).toContain('https://cdn.example')
      expect(tool.description).toContain('fetch() to those origins is allowed.')
    }
    allowNetwork = false
    cdn = []
    origins = []
    maxHeight = 500
    sendPromptMaxChars = 100
    for (const tool of tools) {
      for (const ok of [true, false]) expect(tool.output.presentationMeta({}, { ok, ui: {} }).policy).toEqual({
        cdn: [], allowNetwork: false, openLinkOrigins: [], maxHeight: 500, sendPromptMaxChars: 100, mapTiles: null, allowMedia: true, mediaOrigins: [],
      })
    }
    for (const tool of tools.slice(0, 2)) {
      expect(tool.description).not.toContain('https://cdn.example')
      expect(tool.description).toContain('fetch/XHR/WebSocket are blocked.')
    }
    // Historical receipts retain the policy they were created with.
    for (const meta of previous) expect(meta.policy.allowNetwork).toBe(true)
  })

  it('applies a new widget size limit to standalone and composed widgets', async () => {
    let limit = 400000
    const config = resolveConfig({ maxWidgetBytes: { get: () => limit } })
    const widget = createWidgetTool(config)
    const compose = createComposeTool(config)
    const args = { html: 'x'.repeat(10001) }
    const composition = { blocks: [{ id: 'w', type: 'widget', ...args }] }
    expect((await widget.execute(args)).ok).toBe(true)
    expect((await compose.execute(composition, { callId: 'c' })).ok).toBe(true)
    limit = 10000
    expect((await widget.execute(args)).ok).toBe(false)
    expect((await compose.execute(composition, { callId: 'c' })).ok).toBe(false)
  })
})

describe('volatile runtime coercion and bounds clamping', () => {
  const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

  it('clamps finite out-of-range numeric volatile updates across resolveConfig and clientPolicy', () => {
    const raw = Config({ mapTileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' })
    const config = resolveConfig(raw)

    raw.maxWidgetHeight[VOLATILE_WRITE](-50)
    raw.maxWidgetBytes[VOLATILE_WRITE](10)
    raw.sendPromptMaxChars[VOLATILE_WRITE](999999)
    raw.mapTileMaxZoom[VOLATILE_WRITE](-5)

    expect(config.maxWidgetHeight).toBe(200)
    expect(config.maxWidgetBytes).toBe(10000)
    expect(config.sendPromptMaxChars).toBe(20000)
    expect(config.mapTileMaxZoom).toBe(1)
    expect(clientPolicy(config)).toMatchObject({
      maxHeight: 200,
      sendPromptMaxChars: 20000,
      mapTiles: {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        attribution: '',
        maxZoom: 1,
      },
    })

    raw.maxWidgetHeight[VOLATILE_WRITE](999999)
    raw.maxWidgetBytes[VOLATILE_WRITE](15000.6)
    raw.sendPromptMaxChars[VOLATILE_WRITE](10)
    raw.mapTileMaxZoom[VOLATILE_WRITE](25)

    expect(config.maxWidgetHeight).toBe(8000)
    expect(config.maxWidgetBytes).toBe(15001)
    expect(config.sendPromptMaxChars).toBe(100)
    expect(config.mapTileMaxZoom).toBe(22)
    expect(clientPolicy(config)).toMatchObject({
      maxHeight: 8000,
      sendPromptMaxChars: 100,
      mapTiles: {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        attribution: '',
        maxZoom: 22,
      },
    })

    // Huge finite values (e.g. 1e308) are capped at the finite upper bound instead of disabling size checks.
    raw.maxWidgetBytes[VOLATILE_WRITE](1e308)
    expect(config.maxWidgetBytes).toBe(VOLATILE_BOUNDS.maxWidgetBytes.max)
  })

  it('falls back to DEFAULTS on non-finite/non-numeric volatile writes and enforces widget size limits', async () => {
    const raw = Config({})
    const config = resolveConfig(raw)
    const widgetTool = createWidgetTool(config)
    const composeTool = createComposeTool(config)
    const oversizedHtml = 'x'.repeat(500_011)
    const oversizedWidget = { html: oversizedHtml }
    const oversizedComposition = { blocks: [{ id: 'w', type: 'widget', html: oversizedHtml }] }

    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'invalid', null, {}]) {
      raw.maxWidgetHeight[VOLATILE_WRITE](bad)
      raw.maxWidgetBytes[VOLATILE_WRITE](bad)
      raw.sendPromptMaxChars[VOLATILE_WRITE](bad)
      raw.mapTileMaxZoom[VOLATILE_WRITE](bad)

      expect(config.maxWidgetHeight).toBe(DEFAULTS.maxWidgetHeight)
      expect(config.maxWidgetBytes).toBe(DEFAULTS.maxWidgetBytes)
      expect(config.sendPromptMaxChars).toBe(DEFAULTS.sendPromptMaxChars)
      expect(config.mapTileMaxZoom).toBe(DEFAULTS.mapTileMaxZoom)

      const errors = validateWidget(oversizedWidget, config)
      expect(errors.join()).toMatch(/limit is 400000\b/)
      expect((await widgetTool.execute(oversizedWidget)).ok).toBe(false)
      expect((await composeTool.execute(oversizedComposition, { callId: 'c-oversize' })).ok).toBe(false)
    }
  })

  it('guards validateWidget against invalid or huge maxWidgetBytes while preserving strict positive limits for direct callers', () => {
    const oversized = { html: 'x'.repeat(500_011) }
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'invalid', null, {}, undefined, 0, -50]) {
      const errors = validateWidget(oversized, /** @type {any} */ ({ maxWidgetBytes: bad }))
      expect(errors.join()).toMatch(/limit is 400000\b/)
    }
    expect(validateWidget(oversized).join()).toMatch(/limit is 400000\b/)

    // Direct non-volatile resolveConfig and validateWidget respect stricter positive limits (e.g. 1000) without loosening to 10000.
    const tightConfig = resolveConfig({ maxWidgetBytes: 1000 })
    expect(tightConfig.maxWidgetBytes).toBe(1000)
    expect(validateWidget({ html: 'x'.repeat(1001) }, tightConfig).join()).toMatch(/limit is 1000\b/)
    expect(validateWidget({ html: 'x'.repeat(1000) }, tightConfig)).toEqual([])
    expect(validateWidget({ html: 'x'.repeat(11) }, { maxWidgetBytes: 10 }).join()).toMatch(/limit is 10\b/)
    expect(validateWidget({ html: 'x'.repeat(10) }, { maxWidgetBytes: 10 })).toEqual([])

    // Direct non-volatile huge finite values are capped at VOLATILE_BOUNDS.maxWidgetBytes.max.
    expect(resolveConfig({ maxWidgetBytes: 1e308 }).maxWidgetBytes).toBe(VOLATILE_BOUNDS.maxWidgetBytes.max)
    const aboveCap = { html: 'x'.repeat(VOLATILE_BOUNDS.maxWidgetBytes.max + 1) }
    expect(validateWidget(aboveCap, { maxWidgetBytes: 1e308 }).join()).toMatch(
      new RegExp(`limit is ${VOLATILE_BOUNDS.maxWidgetBytes.max}\\b`),
    )
  })

  it('fails closed on malformed allowlists and coerces invalid booleans/strings across all 10 volatile fields without crashing any UI tool', async () => {
    const raw = Config({})
    const config = resolveConfig(raw)
    const renderTool = createRenderTool(config)
    const patchTool = createPatchTool(config)
    const widgetTool = createWidgetTool(config)
    const composeTool = createComposeTool(config)
    const allTools = [renderTool, patchTool, widgetTool, composeTool]

    // Unset (undefined) volatile allowlists fall back to DEFAULTS (cdnAllowlist -> 3 public CDNs; origin lists -> [] unrestricted).
    raw.cdnAllowlist[VOLATILE_WRITE](undefined)
    raw.openLinkAllowedOrigins[VOLATILE_WRITE](undefined)
    raw.mediaAllowedOrigins[VOLATILE_WRITE](undefined)
    expect(config.cdnAllowlist).toEqual(DEFAULTS.cdnAllowlist)
    expect(config.openLinkAllowedOrigins).toEqual([])
    expect(config.mediaAllowedOrigins).toEqual([])
    const unsetPolicy = clientPolicy(config)
    expect(unsetPolicy).toMatchObject({
      cdn: [...DEFAULTS.cdnAllowlist],
      openLinkOrigins: [],
      allowMedia: true,
      mediaOrigins: [],
    })
    expect(unsetPolicy.allowOpenLink).toBeUndefined()

    for (const bad of [null, 123, {}, Number.NaN, Number.POSITIVE_INFINITY, 'invalid']) {
      raw.cdnAllowlist[VOLATILE_WRITE](bad)
      raw.allowNetwork[VOLATILE_WRITE](bad)
      raw.maxWidgetHeight[VOLATILE_WRITE](bad)
      raw.maxWidgetBytes[VOLATILE_WRITE](bad)
      raw.sendPromptMaxChars[VOLATILE_WRITE](bad)
      raw.openLinkAllowedOrigins[VOLATILE_WRITE](bad)
      raw.mapTileUrl[VOLATILE_WRITE](bad)
      raw.mapTileAttribution[VOLATILE_WRITE](bad)
      raw.mapTileMaxZoom[VOLATILE_WRITE](bad)
      raw.mediaAllowedOrigins[VOLATILE_WRITE](bad)

      const isFiniteNum = typeof bad === 'number' && Number.isFinite(bad)
      const expectedHeight = isFiniteNum ? 200 : DEFAULTS.maxWidgetHeight
      const expectedBytes = isFiniteNum ? 10000 : DEFAULTS.maxWidgetBytes
      const expectedPrompt = isFiniteNum ? 123 : DEFAULTS.sendPromptMaxChars
      const expectedZoom = isFiniteNum ? 22 : DEFAULTS.mapTileMaxZoom
      const expectedStr = typeof bad === 'string' ? bad : ''

      // Malformed defined allowlists fail closed: cdnAllowlist -> [], origin lists -> null (not []).
      expect(config.cdnAllowlist).toEqual([])
      expect(config.allowNetwork).toBe(DEFAULTS.allowNetwork)
      expect(config.maxWidgetHeight).toBe(expectedHeight)
      expect(config.maxWidgetBytes).toBe(expectedBytes)
      expect(config.sendPromptMaxChars).toBe(expectedPrompt)
      expect(config.openLinkAllowedOrigins).toBeNull()
      expect(config.mapTileUrl).toBe(expectedStr)
      expect(config.mapTileAttribution).toBe(expectedStr)
      expect(config.mapTileMaxZoom).toBe(expectedZoom)
      expect(config.mediaAllowedOrigins).toBeNull()

      const expectedPolicy = {
        cdn: [],
        allowNetwork: false,
        maxHeight: expectedHeight,
        sendPromptMaxChars: expectedPrompt,
        openLinkOrigins: [],
        allowOpenLink: false,
        mapTiles: null,
        allowMedia: false,
        mediaOrigins: [],
      }
      const policy = clientPolicy(config)
      expect(policy).toEqual(expectedPolicy)
      expect(policyFromMeta({ policy })).toMatchObject({
        cdn: [],
        allowOpenLink: false,
        openLinkOrigins: [],
        allowMedia: false,
        mediaOrigins: [],
      })

      // Mutating returned arrays must not contaminate DEFAULTS or subsequent reads.
      policy.cdn.push('https://evil.example')
      policy.openLinkOrigins.push('https://evil.example')
      policy.mediaOrigins.push('https://evil.example')
      expect(DEFAULTS.cdnAllowlist).not.toContain('https://evil.example')
      expect(config.cdnAllowlist).toEqual([])
      expect(config.openLinkAllowedOrigins).toBeNull()
      expect(config.mediaAllowedOrigins).toBeNull()

      for (const tool of allTools) {
        expect(typeof tool.description).toBe('string')
        expect(tool.output.presentationMeta({}, { ok: true, ui: {} }).policy).toEqual(expectedPolicy)
      }
    }

    // Arrays containing any non-string element also fail closed instead of silently dropping entries or opening to [].
    raw.cdnAllowlist[VOLATILE_WRITE](['https://cdn.example', 123, null, {}])
    raw.openLinkAllowedOrigins[VOLATILE_WRITE]([null, 'https://links.example', 42])
    raw.mediaAllowedOrigins[VOLATILE_WRITE]([{}, 'https://media.example', undefined])
    expect(config.cdnAllowlist).toEqual([])
    expect(config.openLinkAllowedOrigins).toBeNull()
    expect(config.mediaAllowedOrigins).toBeNull()
    const mixedPolicy = clientPolicy(config)
    expect(mixedPolicy).toMatchObject({
      cdn: [],
      openLinkOrigins: [],
      allowOpenLink: false,
      allowMedia: false,
      mediaOrigins: [],
    })
    expect(policyFromMeta({ policy: mixedPolicy })).toMatchObject({
      cdn: [],
      openLinkOrigins: [],
      allowOpenLink: false,
      allowMedia: false,
      mediaOrigins: [],
    })

    // Valid string arrays restore normal allowlist behavior.
    raw.cdnAllowlist[VOLATILE_WRITE](['https://cdn.example'])
    raw.openLinkAllowedOrigins[VOLATILE_WRITE](['https://links.example'])
    raw.mediaAllowedOrigins[VOLATILE_WRITE](['https://media.example'])
    const validPolicy = clientPolicy(config)
    expect(validPolicy).toMatchObject({
      cdn: ['https://cdn.example'],
      openLinkOrigins: ['https://links.example'],
      allowMedia: true,
      mediaOrigins: ['https://media.example'],
    })
    expect(validPolicy.allowOpenLink).toBeUndefined()

    // All 4 tools still execute cleanly under coerced volatile state.
    const renderRes = await renderTool.execute({
      root: 't',
      components: [{ id: 't', type: 'Text', props: { text: 'ok' } }],
    }, { callId: 'r-1' })
    expect(renderRes.ok).toBe(true)

    const patchRes = await patchTool.execute(
      { uiId: 'r-1', baseVersion: 1, ops: [{ op: 'setProps', id: 't', props: { text: 'updated' } }] },
      {
        callId: 'p-1',
        agent: {
          session: {
            deriveMessages: () => [
              { role: 'assistant', content: [{ type: 'tool-call', id: 'r-1', name: 'ui_render', arguments: JSON.stringify({ root: 't', components: [{ id: 't', type: 'Text', props: { text: 'ok' } }] }) }] },
              { role: 'tool', toolCallId: 'r-1', isError: false, content: renderTool.output.render({}, renderRes) },
            ],
          },
        },
      },
    )
    expect(patchRes.ok).toBe(true)

    const widgetRes = await widgetTool.execute({ html: '<p>ok</p>' })
    expect(widgetRes.ok).toBe(true)

    const composeRes = await composeTool.execute({
      blocks: [
        { id: 'm', type: 'markdown', text: 'hello' },
        { id: 'w', type: 'widget', html: '<p>ok</p>' },
      ],
    }, { callId: 'c-1' })
    expect(composeRes.ok).toBe(true)
  })
})
