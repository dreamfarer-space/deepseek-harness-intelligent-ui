/**
 * SDK Public Export & `.d.ts` Contract Snapshot, 15 Config + 10 Volatile Live
 * Update + `/ui` Toggle Matrix, Emergency Kill-Switch / Rollback Drill,
 * Third-Party Extension Template Smoke, and Cordis 10× Hot Reload Zero-Leak Test.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { Config, DEFAULTS, clientPolicy, resolveConfig } from '../src/config.js'
import { collectUis } from '../src/catalog/patch.js'
import { projectNativeUiEvents } from '../src/portable/artifacts.js'
import { createControlledRuntime } from '../src/controlled/runtime.js'
import { CATALOG_API_VERSION, extensionEntry, registerCatalogExtension } from '../src/catalog/extensions.js'
import { validateTree } from '../src/catalog/catalog.js'
import { definition as gitDiffDefinition, manifest as gitDiffManifest } from '../examples/component-extension/manifest.js'

vi.mock('@deepseek-ai/dsh-llm', () => ({
  createUserMessage: msg => ({ role: 'user', ...msg }),
}))

const plugin = await import('../src/plugin.js')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

/** Real Cordis fiber-scoped registry service mirroring DSH tools/commands/systemPrompt. */
class RegistryService extends Service {
  constructor(ctx, config) {
    super(ctx, config.name, true)
    this.map = config.map
  }
  register(def) {
    return this.ctx.effect(() => {
      this.map.set(def.name, def)
      return () => { this.map.delete(def.name) }
    })
  }
  section(def) {
    return this.ctx.effect(() => {
      this.map.set(def.name, def)
      return () => { this.map.delete(def.name) }
    })
  }
}

function createMockHost(ctx, { withSystemPrompt = true } = {}) {
  const registries = { tools: new Map(), commands: new Map(), systemPrompt: new Map() }
  new RegistryService(ctx, { name: 'tools', map: registries.tools })
  new RegistryService(ctx, { name: 'commands', map: registries.commands })
  if (withSystemPrompt) new RegistryService(ctx, { name: 'systemPrompt', map: registries.systemPrompt })
  return registries
}

describe('SDK public package exports & .d.ts contract snapshot', () => {
  it('exposes the 6 functional public exports and every backing file exists', () => {
    const functionalExports = ['.', './client', './renderer/renderer.js', './controlled', './portable', './catalog']
    for (const key of functionalExports) {
      expect(pkg.exports[key], `missing export "${key}"`).toBeDefined()
      const entry = pkg.exports[key]
      const target = typeof entry === 'string' ? entry : entry.default
      expect(existsSync(path.join(root, target)), `missing file for "${key}": ${target}`).toBe(true)
      if (typeof entry === 'object' && entry.types) {
        expect(existsSync(path.join(root, entry.types)), `missing types for "${key}": ${entry.types}`).toBe(true)
      }
    }
    // Verify runtime export surfaces
    expect(typeof plugin.apply).toBe('function')
    expect(plugin.name).toBe('deepseek-harness-intelligent-ui')
    expect(typeof createControlledRuntime).toBe('function')
    expect(typeof projectNativeUiEvents).toBe('function')
    expect(CATALOG_API_VERSION).toBe(1)
    expect(typeof registerCatalogExtension).toBe('function')
  })

  it('locks .d.ts public declaration contracts against accidental breaking removals', () => {
    const clientDts = readFileSync(path.join(root, 'client/client.d.ts'), 'utf8')
    const extDts = readFileSync(path.join(root, 'src/catalog/extensions.d.ts'), 'utf8')
    const browserDts = readFileSync(path.join(root, 'src/catalog/browser.d.ts'), 'utf8')

    for (const sym of ['export const inject', 'export function apply', 'export function promptSession', 'export function createControlledRuntime']) {
      expect(clientDts).toContain(sym)
    }
    for (const sym of ['export type PropSchema', 'export type InferProps', 'export interface ComponentDefinition', 'export interface CatalogExtension', 'export interface ExtensionHandle', 'export const CATALOG_API_VERSION', 'export function registerCatalogExtension']) {
      expect(extDts).toContain(sym)
    }
    for (const sym of ['export interface ExtensionRenderContext', 'export type ExtensionRenderers', 'export function registerComponentExtension']) {
      expect(browserDts).toContain(sym)
    }
  })

  it('validates and registers the shipped third-party extension template (GitDiffViewer)', () => {
    const handle = registerCatalogExtension(gitDiffManifest)
    try {
      const compName = `${gitDiffManifest.namespace}/${gitDiffManifest.components[0].name}`
      expect(extensionEntry(compName)).toBeDefined()
      const valid = validateTree(gitDiffDefinition)
      expect(valid.ok, valid.errors?.join('; ')).toBe(true)
      handle.setEnabled(false)
      expect(extensionEntry(compName)).toBeUndefined()
      handle.setEnabled(true)
      expect(extensionEntry(compName)).toBeDefined()
    } finally {
      handle.dispose()
    }
  })
})

describe('15 config keys, volatile hot updates & /ui toggle matrix', () => {
  it('accounts for all 15 config keys and all 10 volatile fields', () => {
    const keys = Object.keys(DEFAULTS).sort()
    expect(keys).toHaveLength(15)
    expect(keys).toEqual([
      'allowNetwork', 'cdnAllowlist', 'enableCatalog', 'enableCompose', 'enableWidget',
      'injectGuidance', 'lenientValidation', 'mapTileAttribution', 'mapTileMaxZoom', 'mapTileUrl',
      'maxWidgetBytes', 'maxWidgetHeight', 'mediaAllowedOrigins',
      'openLinkAllowedOrigins', 'sendPromptMaxChars',
    ])

    const schemaJson = Config.toJSON()
    const rootDict = schemaJson.refs[schemaJson.uid].dict
    const volatileKeys = Object.entries(rootDict)
      .filter(([, ref]) => schemaJson.refs[ref].meta.volatile === true)
      .map(([k]) => k)
      .sort()
    expect(volatileKeys).toHaveLength(10)
    expect(Object.keys(rootDict).sort()).toEqual(keys)
  })

  it('registers exact tools, /ui command, and guidance across all 16 structural flag combinations', async () => {
    for (const enableCatalog of [false, true]) {
      for (const enableWidget of [false, true]) {
        for (const enableCompose of [false, true]) {
          for (const injectGuidance of [false, true]) {
            const ctx = new Context()
            const reg = createMockHost(ctx)
            const fork = await ctx.plugin(plugin, { enableCatalog, enableWidget, enableCompose, injectGuidance })
            await new Promise(r => setTimeout(r, 0))

            const hasAnyUi = enableCatalog || enableWidget
            expect(reg.tools.has('ui_render')).toBe(enableCatalog)
            expect(reg.tools.has('ui_patch')).toBe(enableCatalog)
            expect(reg.tools.has('ui_render_widget')).toBe(enableWidget)
            expect(reg.tools.has('ui_compose')).toBe(enableCompose && hasAnyUi)
            expect(reg.commands.has('ui')).toBe(hasAnyUi)
            expect(reg.systemPrompt.has('intelligent-ui:guidance')).toBe(injectGuidance && hasAnyUi)

            await fork.dispose()
            expect(reg.tools.size).toBe(0)
            expect(reg.commands.size).toBe(0)
            expect(reg.systemPrompt.size).toBe(0)
          }
        }
      }
    }
  })

  it('emergency kill-switch drill: disabling enableWidget & clearing allowlists locks new calls while preserving historical replay', async () => {
    // 1. Live kill-switch via volatile policy revocation
    let cdnAllowlist = ['https://esm.sh', 'https://cdn.jsdelivr.net']
    let allowNetwork = true
    let mediaAllowedOrigins = []
    let openLinkAllowedOrigins = []
    const cfg = resolveConfig({
      cdnAllowlist: { get: () => cdnAllowlist },
      allowNetwork: { get: () => allowNetwork },
      mediaAllowedOrigins: { get: () => mediaAllowedOrigins },
      openLinkAllowedOrigins: { get: () => openLinkAllowedOrigins },
    })
    const beforePolicy = clientPolicy(cfg)
    expect(beforePolicy.cdn).toHaveLength(2)
    expect(beforePolicy.allowNetwork).toBe(true)

    // Emergency tighten
    cdnAllowlist = []
    allowNetwork = false
    mediaAllowedOrigins = ['https://internal-safe.example']
    openLinkAllowedOrigins = ['https://internal-safe.example']
    const lockedPolicy = clientPolicy(cfg)
    expect(lockedPolicy).toMatchObject({
      cdn: [],
      allowNetwork: false,
      mediaOrigins: ['https://internal-safe.example'],
      openLinkOrigins: ['https://internal-safe.example'],
    })

    // 2. Disabling enableWidget removes ui_render_widget while historical ui_render + widget artifacts remain replayable
    const ctx = new Context()
    const reg = createMockHost(ctx)
    const fork = await ctx.plugin(plugin, { enableCatalog: true, enableWidget: false })
    await new Promise(r => setTimeout(r, 0))
    expect(reg.tools.has('ui_render_widget')).toBe(false)
    expect(reg.tools.has('ui_render')).toBe(true)

    const historicalEvents = [
      { seq: 1, type: 'tool/call', data: { callId: 'w-old', name: 'ui_render_widget', arguments: JSON.stringify({ title: 'Old 3D', html: '<p>ok</p>' }) } },
      { seq: 2, type: 'tool/result', data: { callId: 'w-old', meta: { ok: true, policy: beforePolicy } } },
    ]
    const replayed = projectNativeUiEvents(historicalEvents, { hostId: 'h', sessionId: 's' })
    expect(replayed).toHaveLength(1)
    expect(replayed[0].policy.allowNetwork).toBe(true)

    const historicalRender = [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'r-old', name: 'ui_render', arguments: JSON.stringify({ root: 't', components: [{ id: 't', type: 'Text', props: { text: 'Still readable' } }] }) }] },
      { role: 'tool', toolCallId: 'r-old', isError: false, content: [{ type: 'text', text: 'Rendered' }] },
    ]
    expect(collectUis(historicalRender, { render: 'ui_render', patch: 'ui_patch' }).size).toBe(1)

    await fork.dispose()
  })
})

describe('Cordis 10× hot unload/reload zero-leak lifecycle', () => {
  it('mounts and unloads the plugin 10 consecutive times with 0 leftover tools, commands or prompt sections', async () => {
    const ctx = new Context()
    const reg = createMockHost(ctx)
    let leaks = 0

    for (let cycle = 1; cycle <= 10; cycle++) {
      const fork = await ctx.plugin(plugin, {
        enableCatalog: true,
        enableWidget: cycle % 2 === 1,
        enableCompose: true,
        injectGuidance: true,
      })
      await new Promise(r => setTimeout(r, 0))

      const expectedTools = cycle % 2 === 1 ? 4 : 3
      expect(reg.tools.size).toBe(expectedTools)
      expect(reg.commands.size).toBe(1)
      expect(reg.systemPrompt.size).toBe(1)

      await fork.dispose()
      await new Promise(r => setTimeout(r, 0))

      if (reg.tools.size !== 0 || reg.commands.size !== 0 || reg.systemPrompt.size !== 0) {
        leaks += reg.tools.size + reg.commands.size + reg.systemPrompt.size
      }
    }

    expect(leaks).toBe(0)
    expect(reg.tools.size).toBe(0)
    expect(reg.commands.size).toBe(0)
    expect(reg.systemPrompt.size).toBe(0)
  })
})
