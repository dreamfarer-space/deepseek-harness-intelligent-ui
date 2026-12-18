/**
 * SDK Public Export & `.d.ts` Contract Snapshot, 15 Config + 10 Volatile Live
 * Update + `/ui` Toggle Matrix, Emergency Kill-Switch / Rollback Drill,
 * Third-Party Extension Template Smoke, and Cordis 10× Hot Reload Zero-Leak Test.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { Config, DEFAULTS, clientPolicy, resolveConfig } from '../src/config.js'
import { collectUis, foldUiEvent } from '../src/catalog/patch.js'
import { createComposeTool, COMPOSE_TOOL } from '../src/tools/compose.js'
import { createPatchTool, PATCH_TOOL } from '../src/tools/patch.js'
import { createRenderTool, RENDER_TOOL } from '../src/tools/render.js'
import { createWidgetTool } from '../src/tools/widget.js'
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
  it('exposes the 6 functional public exports with types before default and every backing file exists', () => {
    const functionalExports = ['.', './client', './renderer/renderer.js', './controlled', './portable', './catalog']
    for (const key of functionalExports) {
      expect(pkg.exports[key], `missing export "${key}"`).toBeDefined()
      const entry = pkg.exports[key]
      expect(typeof entry, `export "${key}" must be a conditional object`).toBe('object')
      expect(entry.types, `missing "types" condition for "${key}"`).toBeTruthy()
      expect(entry.default, `missing "default" condition for "${key}"`).toBeTruthy()
      const keys = Object.keys(entry)
      expect(keys.indexOf('types'), `"types" must precede "default" for "${key}"`).toBeLessThan(keys.indexOf('default'))
      expect(existsSync(path.join(root, entry.default)), `missing file for "${key}": ${entry.default}`).toBe(true)
      expect(existsSync(path.join(root, entry.types)), `missing types for "${key}": ${entry.types}`).toBe(true)
    }
    // Verify runtime export surfaces
    expect(typeof plugin.apply).toBe('function')
    expect(plugin.name).toBe('deepseek-harness-intelligent-ui')
    expect(typeof createControlledRuntime).toBe('function')
    expect(typeof projectNativeUiEvents).toBe('function')
    expect(CATALOG_API_VERSION).toBe(1)
    expect(typeof registerCatalogExtension).toBe('function')
  })

  it('locks .d.ts public declaration contracts against accidental breaking removals and any leaks', () => {
    const pluginDts = readFileSync(path.join(root, 'src/plugin.d.ts'), 'utf8')
    const clientDts = readFileSync(path.join(root, 'client/client.d.ts'), 'utf8')
    const controlledDts = readFileSync(path.join(root, 'src/controlled/runtime.d.ts'), 'utf8')
    const portableDts = readFileSync(path.join(root, 'src/portable/artifacts.d.ts'), 'utf8')
    const rendererDts = readFileSync(path.join(root, 'renderer/renderer.d.ts'), 'utf8')
    const extDts = readFileSync(path.join(root, 'src/catalog/extensions.d.ts'), 'utf8')
    const browserDts = readFileSync(path.join(root, 'src/catalog/browser.d.ts'), 'utf8')

    for (const sym of ['export const name', 'export const inject', 'export const Config', 'export function apply']) {
      expect(pluginDts).toContain(sym)
    }
    expect(pluginDts).not.toContain('@deepseek-ai/cordis')

    for (const sym of ['export const inject', 'export function apply', 'export function promptSession', 'export { createControlledRuntime']) {
      expect(clientDts).toContain(sym)
    }
    expect(clientDts).not.toMatch(/:\s*any\b/)

    for (const sym of ['export const CONTROL_LIMITS', 'export function newRequestId', 'export function validateSchema', 'export function createControlledRuntime', 'export function projectData', 'export interface ControlledRuntime']) {
      expect(controlledDts).toContain(sym)
    }

    for (const sym of ['export interface PortableUiArtifact', 'export function projectNativeUiEvents']) {
      expect(portableDts).toContain(sym)
    }

    for (const sym of ['export interface MountedRenderer', 'export interface RendererHost', 'export interface DshIntelligentUiRendererGlobal', 'DshIntelligentUiRenderer']) {
      expect(rendererDts).toContain(sym)
    }
    expect(rendererDts).not.toMatch(/^\s*export\s+(?:const|function)\b/m)
    expect(rendererDts).not.toMatch(/^\s*export\s+\{/m)

    for (const sym of ['export type PropSchema', 'export type InferProps', 'export interface ComponentDefinition', 'export interface CatalogExtension', 'export interface ExtensionHandle', 'export const CATALOG_API_VERSION', 'export function registerCatalogExtension']) {
      expect(extDts).toContain(sym)
    }

    for (const sym of ['export interface ExtensionRenderContext', 'export type ExtensionRenderers', 'export function registerComponentExtension']) {
      expect(browserDts).toContain(sym)
    }
    expect(browserDts).not.toMatch(/from\s+['"]react['"]/)
  })

  it('compiles all 6 public exports under strict tsc (NodeNext and Bundler) without @types/react or @deepseek-ai/cordis', () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'diui-dts-consumer-'))
    try {
      const pkgDir = path.join(tmpDir, 'node_modules', pkg.name)
      mkdirSync(pkgDir, { recursive: true })
      cpSync(path.join(root, 'package.json'), path.join(pkgDir, 'package.json'))
      for (const dir of ['src', 'client', 'renderer']) {
        cpSync(path.join(root, dir), path.join(pkgDir, dir), { recursive: true })
      }

      writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({
        name: 'isolated-dts-consumer',
        private: true,
        type: 'module',
      }, null, 2))

      writeFileSync(path.join(tmpDir, 'consumer.ts'), [
        `import { name, inject as pluginInject, Config, apply as applyPlugin, type PluginConfig, type PluginContext } from 'deepseek-harness-intelligent-ui'`,
        `import { inject as clientInject, apply as applyClient, promptSession, createControlledRuntime as createClientRuntime, registerComponentExtension, CATALOG_API_VERSION, type ClientContext, type SessionsFace, type ControlledRuntime, type ExtensionRenderers } from 'deepseek-harness-intelligent-ui/client'`,
        `import { CONTROL_LIMITS, newRequestId, validateSchema, createControlledRuntime, projectData, type ControlledCell, type ControlledSchema } from 'deepseek-harness-intelligent-ui/controlled'`,
        `import { projectNativeUiEvents, type PortableUiArtifact } from 'deepseek-harness-intelligent-ui/portable'`,
        `import { registerCatalogExtension, extensionEntry, extensionTypes, catalogRevision, subscribeCatalog, type CatalogExtension, type InferProps } from 'deepseek-harness-intelligent-ui/catalog'`,
        `import type { MountedRenderer, RendererHost, DshIntelligentUiRendererGlobal } from 'deepseek-harness-intelligent-ui/renderer/renderer.js'`,
        ``,
        `const pluginName: 'deepseek-harness-intelligent-ui' = name`,
        `const deps: readonly ['tools', 'commands'] = pluginInject`,
        `const cfg: PluginConfig = Config({ enableCatalog: true })`,
        `declare const pluginCtx: PluginContext`,
        `applyPlugin(pluginCtx, cfg)`,
        ``,
        `const clientDeps: readonly string[] = clientInject`,
        `declare const clientCtx: ClientContext`,
        `applyClient(clientCtx)`,
        `declare const sessions: SessionsFace`,
        `const sent: Promise<void> = promptSession(sessions, 'sess-1', 'hello')`,
        ``,
        `const rt1: ControlledRuntime = createClientRuntime('sess-1')`,
        `const rt2: ControlledRuntime = createControlledRuntime('sess-1')`,
        `const rt3: ControlledRuntime | undefined = DshIntelligentUiRenderer?.createControlledRuntime('sess-1')`,
        `const reqId: string = newRequestId()`,
        `const schema: ControlledSchema = { type: 'object', additionalProperties: false, required: ['id'], properties: { id: { type: 'string' } } }`,
        `validateSchema(schema, { id: reqId })`,
        `const entry = rt2.readData({ sessionId: 'sess-1', uiId: 'ui-1' }, { scope: 'ui-1', id: 'data-1' })`,
        `const projected = projectData(entry)`,
        `const projectedCols: readonly string[] = projected.columns`,
        `const projectedRow: readonly ControlledCell[] | undefined = projected.rows[0]`,
        ``,
        `interface SessionEvent { seq: number; type: string; data: { callId: string; name: string; arguments: string } }`,
        `interface HistoryRow { id: number; event: SessionEvent }`,
        `const rawEvents: SessionEvent[] = [{ seq: 1, type: 'tool/call', data: { callId: 'c1', name: 'ui_render', arguments: '{}' } }]`,
        `const historyRows: HistoryRow[] = [{ id: 1, event: rawEvents[0]! }]`,
        `const artifactsFromRaw: PortableUiArtifact[] = projectNativeUiEvents(rawEvents, { hostId: 'host-1', sessionId: 'sess-1' })`,
        `const artifacts: PortableUiArtifact[] = projectNativeUiEvents(historyRows, { hostId: 'host-1', sessionId: 'sess-1' })`,
        `declare const hostEl: HTMLElement`,
        `const rendererHost: RendererHost = { controlled: rt3 ?? rt2, sessionId: 'sess-1', sendPrompt: async () => {} }`,
        `const rendererGlobal: DshIntelligentUiRendererGlobal | undefined = window.DshIntelligentUiRenderer ?? DshIntelligentUiRenderer`,
        `const globalMounted: MountedRenderer | undefined = rendererGlobal?.mount(hostEl, rendererHost)`,
        `if (artifacts[0] && globalMounted) globalMounted.render(artifacts[0])`,
        `const mode: 'online' | 'offline' | undefined = rendererGlobal?.resourceMode`,
        `const rendererApiVersion: 1 | undefined = rendererGlobal?.CATALOG_API_VERSION`,
        ``,
        `const manifest = {`,
        `  apiVersion: 1,`,
        `  namespace: 'isolated.test',`,
        `  version: '1.0.0',`,
        `  components: [{`,
        `    name: 'BadgeCard',`,
        `    description: 'Typed card',`,
        `    propsSchema: {`,
        `      type: 'object',`,
        `      additionalProperties: false,`,
        `      required: ['label'],`,
        `      properties: { label: { type: 'string' }, count: { type: 'number' } },`,
        `    },`,
        `  }],`,
        `} as const satisfies CatalogExtension`,
        `type BadgeProps = InferProps<typeof manifest.components[0]['propsSchema']>`,
        `const renderers: ExtensionRenderers<typeof manifest> = {`,
        `  BadgeCard({ props, h }) {`,
        `    const label: string = props.label`,
        `    const count: number | undefined = props.count`,
        `    return h('div', { title: label }, count ?? 0)`,
        `  },`,
        `}`,
        `const extHandle = registerComponentExtension(manifest, renderers)`,
        `const rendererExtHandle = rendererGlobal?.registerComponentExtension(manifest, renderers)`,
        `const catHandle = registerCatalogExtension(manifest)`,
        `const version: 1 = CATALOG_API_VERSION`,
        `const rev: number = catalogRevision()`,
        `const types: string[] = extensionTypes()`,
        `const found = extensionEntry('isolated.test/BadgeCard')`,
        `const unsub = subscribeCatalog(() => {})`,
        `void [pluginName, deps, clientDeps, sent, rt1, CONTROL_LIMITS, projectedCols, projectedRow, artifactsFromRaw, mode, rendererApiVersion, globalMounted, extHandle, rendererExtHandle, catHandle, version, rev, types, found, unsub]`,
        `type _AssertBadgeProps = BadgeProps['label']`,
      ].join('\n'))

      writeFileSync(path.join(tmpDir, 'node-consumer.ts'), [
        `import { Config, apply as applyPlugin, type PluginContext } from 'deepseek-harness-intelligent-ui'`,
        `import { createControlledRuntime, projectData } from 'deepseek-harness-intelligent-ui/controlled'`,
        `import { projectNativeUiEvents } from 'deepseek-harness-intelligent-ui/portable'`,
        `import { registerCatalogExtension } from 'deepseek-harness-intelligent-ui/catalog'`,
        `declare const ctx: PluginContext`,
        `applyPlugin(ctx, Config({ enableCatalog: true }))`,
        `const rt = createControlledRuntime('node-sess')`,
        `const proj = projectData(rt.readData({ uiId: 'u1' }, { scope: 'u1', id: 'd1' }))`,
        `const items = projectNativeUiEvents([], { hostId: 'h', sessionId: 's' })`,
        `void [proj.columns, items, registerCatalogExtension]`,
      ].join('\n'))

      const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
      const modes = [
        { name: 'NodeNext', module: 'NodeNext', moduleResolution: 'NodeNext' },
        { name: 'Bundler', module: 'ESNext', moduleResolution: 'Bundler' },
      ]

      for (const mode of modes) {
        const tsconfigPath = path.join(tmpDir, `tsconfig.${mode.name.toLowerCase()}.json`)
        writeFileSync(tsconfigPath, JSON.stringify({
          compilerOptions: {
            target: 'ES2022',
            module: mode.module,
            moduleResolution: mode.moduleResolution,
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            types: [],
          },
          files: ['consumer.ts'],
        }, null, 2))

        execFileSync(process.execPath, [tscBin, '-p', tsconfigPath], {
          cwd: tmpDir,
          encoding: 'utf8',
          stdio: 'pipe',
        })

        // Pure Node consumer with lib: ["ES2022"] (no DOM lib) and types: []
        const nodeTsconfigPath = path.join(tmpDir, `tsconfig.node.${mode.name.toLowerCase()}.json`)
        writeFileSync(nodeTsconfigPath, JSON.stringify({
          compilerOptions: {
            target: 'ES2022',
            lib: ['ES2022'],
            module: mode.module,
            moduleResolution: mode.moduleResolution,
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            types: [],
          },
          files: ['node-consumer.ts'],
        }, null, 2))

        execFileSync(process.execPath, [tscBin, '-p', nodeTsconfigPath], {
          cwd: tmpDir,
          encoding: 'utf8',
          stdio: 'pipe',
        })
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('interoperates with real @deepseek-ai/cordis Context.plugin(...) and @types/react React.FC under strict tsc', () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'diui-dts-interop-'))
    try {
      const nodeModulesDir = path.join(tmpDir, 'node_modules')
      const pkgDir = path.join(nodeModulesDir, pkg.name)
      mkdirSync(pkgDir, { recursive: true })
      cpSync(path.join(root, 'package.json'), path.join(pkgDir, 'package.json'))
      for (const dir of ['src', 'client', 'renderer']) {
        cpSync(path.join(root, dir), path.join(pkgDir, dir), { recursive: true })
      }

      // Copy real @deepseek-ai/cordis, @standard-schema/spec, and @types/react from repo node_modules
      for (const dep of ['@deepseek-ai/cordis', '@standard-schema/spec', '@types/react', 'csstype']) {
        const srcDep = path.join(root, 'node_modules', dep)
        if (existsSync(srcDep)) {
          cpSync(srcDep, path.join(nodeModulesDir, dep), { recursive: true })
        }
      }

      writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({
        name: 'interop-dts-consumer',
        private: true,
        type: 'module',
      }, null, 2))

      writeFileSync(path.join(tmpDir, 'interop.tsx'), [
        `import React from 'react'`,
        `import { Context } from '@deepseek-ai/cordis'`,
        `import * as uiPlugin from 'deepseek-harness-intelligent-ui'`,
        `import * as uiClient from 'deepseek-harness-intelligent-ui/client'`,
        `import type { CatalogExtension } from 'deepseek-harness-intelligent-ui/catalog'`,
        `import type { ClientLocaleFace, ClientSlotsFace, ClientUiConversationFace, ExtensionRenderers, SessionsFace } from 'deepseek-harness-intelligent-ui/client'`,
        `import type { PluginRegistryService } from 'deepseek-harness-intelligent-ui'`,
        ``,
        `declare module '@deepseek-ai/cordis' {`,
        `  interface Context {`,
        `    tools: PluginRegistryService`,
        `    commands: PluginRegistryService`,
        `    locale: ClientLocaleFace`,
        `    slots: ClientSlotsFace`,
        `    sessions: SessionsFace`,
        `    uiConversation: ClientUiConversationFace`,
        `  }`,
        `}`,
        ``,
        `const ctx = new Context()`,
        `ctx.plugin(uiPlugin, { enableCatalog: true })`,
        `ctx.plugin(uiPlugin)`,
        `ctx.plugin(uiClient)`,
        ``,
        `const ChildFC: React.FC<{ text: string }> = ({ text }) => <span>{text}</span>`,
        `class ChildClass extends React.Component<{ text: string }> {`,
        `  render() { return <em>{this.props.text}</em> }`,
        `}`,
        `const manifest = {`,
        `  apiVersion: 1,`,
        `  namespace: 'react.interop',`,
        `  version: '1.0.0',`,
        `  components: [{`,
        `    name: 'InteropCard',`,
        `    description: 'React 19 interop test',`,
        `    propsSchema: {`,
        `      type: 'object',`,
        `      additionalProperties: false,`,
        `      required: ['title'],`,
        `      properties: { title: { type: 'string' } },`,
        `    },`,
        `  }],`,
        `} as const satisfies CatalogExtension`,
        `const renderers: ExtensionRenderers<typeof manifest> = {`,
        `  InteropCard({ props, children, h }) {`,
        `    const fcEl = h(ChildFC, { text: props.title })`,
        `    const clsEl = h(ChildClass, { text: props.title })`,
        `    const frag: React.ReactNode = <React.Fragment>{fcEl}{clsEl}<div>{children}</div></React.Fragment>`,
        `    return frag`,
        `  },`,
        `}`,
        `void renderers`,
      ].join('\n'))

      const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
      const tsconfigPath = path.join(tmpDir, 'tsconfig.json')
      writeFileSync(tsconfigPath, JSON.stringify({
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          jsx: 'react-jsx',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        files: ['interop.tsx'],
      }, null, 2))

      execFileSync(process.execPath, [tscBin, '-p', tsconfigPath], {
        cwd: tmpDir,
        encoding: 'utf8',
        stdio: 'pipe',
      })
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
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

  it('keeps settled ui_compose catalog blocks and lenient ui_render UIs patchable across kill-switches and tightened limits while excluding refused calls', async () => {
    const relaxedCfg = resolveConfig({ enableCatalog: true, enableWidget: true, enableCompose: true, lenientValidation: true })
    const largeWidgetHtml = `<div>${'x'.repeat(14_996)}</div>`
    expect(largeWidgetHtml.length).toBe(15_007)

    const composeArgs = {
      title: 'Mixed report',
      blocks: [
        { id: 'intro', type: 'markdown', text: 'Overview.' },
        { id: 'chart', type: 'catalog', title: 'Metrics', root: 'c', components: [{ id: 'c', type: 'Chart', props: { kind: 'bar', labels: ['Q1'], series: [{ name: 'Rev', values: [10] }] } }] },
        { id: 'sim', type: 'widget', title: 'Simulator', html: largeWidgetHtml },
      ],
    }
    const composeTool = createComposeTool(relaxedCfg)
    const settledComposeRes = await composeTool.execute(composeArgs, { callId: 'comp-old' })
    expect(settledComposeRes.ok).toBe(true)
    const settledComposeMeta = composeTool.output.presentationMeta(composeArgs, settledComposeRes)
    const settledComposeMessages = [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'comp-old', name: COMPOSE_TOOL, arguments: JSON.stringify(composeArgs) }] },
      { role: 'tool', toolCallId: 'comp-old', isError: false, content: composeTool.output.render(composeArgs, settledComposeRes) },
    ]
    const settledComposeEvents = [
      { seq: 1, type: 'tool/call', data: { callId: 'comp-old', name: COMPOSE_TOOL, arguments: JSON.stringify(composeArgs) } },
      { seq: 2, type: 'tool/result', data: { callId: 'comp-old', message: { content: composeTool.output.render(composeArgs, settledComposeRes) }, meta: settledComposeMeta } },
    ]

    const tightenedCases = [
      ['enableWidget: false', resolveConfig({ enableCatalog: true, enableWidget: false, enableCompose: true })],
      ['enableCompose: false', resolveConfig({ enableCatalog: true, enableWidget: true, enableCompose: false })],
      ['maxWidgetBytes: 10000', resolveConfig({ enableCatalog: true, enableWidget: true, enableCompose: true, maxWidgetBytes: 10_000 })],
    ]

    for (const [label, tightCfg] of tightenedCases) {
      const tools = { render: RENDER_TOOL, patch: PATCH_TOOL, compose: COMPOSE_TOOL, config: tightCfg }
      // collectUis() retains the catalog block
      const collected = collectUis(settledComposeMessages, tools)
      expect(collected.get('comp-old#chart')?.version, `${label} collectUis`).toBe(1)

      // foldUiEvent() retains the catalog block
      let state = { pending: Object.create(null), uis: Object.create(null) }
      for (const ev of settledComposeEvents) state = foldUiEvent(state, ev, tools)
      expect(state.uis['comp-old#chart']?.version, `${label} foldUiEvent`).toBe(1)

      // plugin-registered sessionProjection also retains the catalog block even when enableCompose is false
      let registeredProjection
      const fakeCtx = {
        tools: { register: () => {} },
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
      plugin.apply(fakeCtx, {
        enableCatalog: tightCfg.enableCatalog,
        enableWidget: tightCfg.enableWidget,
        enableCompose: tightCfg.enableCompose,
        maxWidgetBytes: tightCfg.maxWidgetBytes,
      })
      let projState = registeredProjection.init()
      for (const ev of settledComposeEvents) projState = registeredProjection.apply(projState, ev)
      expect(projState.uis['comp-old#chart']?.version, `${label} plugin projection`).toBe(1)

      // ui_patch.execute() succeeds and advances version to 2
      const patchRes = await createPatchTool(tightCfg).execute(
        { uiId: 'comp-old#chart', baseVersion: 1, ops: [{ op: 'setProps', id: 'c', props: { kind: 'line' } }] },
        { callId: 'p-tight', agent: { session: { deriveMessages: () => settledComposeMessages } } },
      )
      expect(patchRes.ok, `${label} ui_patch`).toBe(true)
      expect(patchRes.ui.version, `${label} ui_patch version`).toBe(2)
      expect(patchRes.ui.components[0].props.kind).toBe('line')
    }

    // Live admission checks remain enforced for new disallowed calls
    expect((await createComposeTool(resolveConfig({ enableWidget: false })).execute(composeArgs, { callId: 'c-new' })).ok).toBe(false)
    expect((await createComposeTool(resolveConfig({ maxWidgetBytes: 10_000 })).execute(composeArgs, { callId: 'c-new' })).ok).toBe(false)
    expect((await createWidgetTool(resolveConfig({ maxWidgetBytes: 10_000 })).execute({ html: largeWidgetHtml })).ok).toBe(false)

    // Historical lenient ui_render stays replayable and patchable after lenientValidation: false
    const lenientRenderArgs = {
      title: 'Lenient note',
      root: 't',
      components: [{ id: 't', type: 'Text', text: 'Accepted leniently' }],
    }
    const lenientRenderTool = createRenderTool(relaxedCfg)
    const settledLenientRes = await lenientRenderTool.execute(lenientRenderArgs, { callId: 'r-lenient' })
    expect(settledLenientRes.ok).toBe(true)
    expect(settledLenientRes.normalized).toBeDefined()
    const settledLenientMeta = lenientRenderTool.output.presentationMeta(lenientRenderArgs, settledLenientRes)
    const settledLenientMessages = [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'r-lenient', name: RENDER_TOOL, arguments: JSON.stringify(lenientRenderArgs) }] },
      { role: 'tool', toolCallId: 'r-lenient', isError: false, content: lenientRenderTool.output.render(lenientRenderArgs, settledLenientRes) },
    ]
    const strictCfg = resolveConfig({ enableCatalog: true, lenientValidation: false })
    const strictTools = { render: RENDER_TOOL, patch: PATCH_TOOL, compose: COMPOSE_TOOL, config: strictCfg }

    expect(collectUis(settledLenientMessages, strictTools).get('r-lenient')?.version).toBe(1)

    // foldUiEvent with meta.normalized and without meta.normalized fallback
    for (const meta of [settledLenientMeta, { ok: true }]) {
      let s = { pending: Object.create(null), uis: Object.create(null) }
      s = foldUiEvent(s, { seq: 1, type: 'tool/call', data: { callId: 'r-lenient', name: RENDER_TOOL, arguments: JSON.stringify(lenientRenderArgs) } }, strictTools)
      s = foldUiEvent(s, { seq: 2, type: 'tool/result', data: { callId: 'r-lenient', message: { content: settledLenientMessages[1].content }, meta } }, strictTools)
      expect(s.uis['r-lenient']?.version).toBe(1)
    }

    const strictPatchRes = await createPatchTool(strictCfg).execute(
      { uiId: 'r-lenient', baseVersion: 1, ops: [{ op: 'setProps', id: 't', props: { text: 'Patched under strict' } }] },
      { callId: 'p-strict', agent: { session: { deriveMessages: () => settledLenientMessages } } },
    )
    expect(strictPatchRes.ok).toBe(true)
    expect(strictPatchRes.ui.version).toBe(2)

    // Live strict ui_render still refuses lenient-only input
    const refusedRenderRes = await createRenderTool(strictCfg).execute(lenientRenderArgs, { callId: 'r-refused' })
    expect(refusedRenderRes.ok).toBe(false)
    expect(refusedRenderRes.summary).toMatch(/^UI not rendered:/)

    // Refused ui_compose and refused ui_render never enter replay under any config
    const refusedComposeRes = await createComposeTool(resolveConfig({ enableWidget: false })).execute(composeArgs, { callId: 'comp-refused' })
    expect(refusedComposeRes.ok).toBe(false)
    const refusedComposeMessages = [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'comp-refused', name: COMPOSE_TOOL, arguments: JSON.stringify(composeArgs) }] },
      { role: 'tool', toolCallId: 'comp-refused', isError: false, content: composeTool.output.render(composeArgs, refusedComposeRes) },
    ]
    const refusedRenderMessages = [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'r-refused', name: RENDER_TOOL, arguments: JSON.stringify(lenientRenderArgs) }] },
      { role: 'tool', toolCallId: 'r-refused', isError: false, content: createRenderTool(strictCfg).output.render(lenientRenderArgs, refusedRenderRes) },
    ]

    for (const cfg of [relaxedCfg, strictCfg]) {
      const tools = { render: RENDER_TOOL, patch: PATCH_TOOL, compose: COMPOSE_TOOL, config: cfg }
      expect(collectUis(refusedComposeMessages, tools).size).toBe(0)
      expect(collectUis(refusedRenderMessages, tools).size).toBe(0)

      let sCompose = { pending: Object.create(null), uis: Object.create(null) }
      sCompose = foldUiEvent(sCompose, { seq: 1, type: 'tool/call', data: { callId: 'comp-refused', name: COMPOSE_TOOL, arguments: JSON.stringify(composeArgs) } }, tools)
      sCompose = foldUiEvent(sCompose, { seq: 2, type: 'tool/result', data: { callId: 'comp-refused', message: { content: refusedComposeMessages[1].content }, meta: { ok: false } } }, tools)
      expect(Object.keys(sCompose.uis)).toEqual([])

      let sRender = { pending: Object.create(null), uis: Object.create(null) }
      sRender = foldUiEvent(sRender, { seq: 1, type: 'tool/call', data: { callId: 'r-refused', name: RENDER_TOOL, arguments: JSON.stringify(lenientRenderArgs) } }, tools)
      sRender = foldUiEvent(sRender, { seq: 2, type: 'tool/result', data: { callId: 'r-refused', message: { content: refusedRenderMessages[1].content }, meta: { ok: false } } }, tools)
      expect(Object.keys(sRender.uis)).toEqual([])

      const patchRefusedCompose = await createPatchTool(cfg).execute(
        { uiId: 'comp-refused#chart', baseVersion: 1, ops: [{ op: 'setProps', id: 'c', props: { kind: 'line' } }] },
        { callId: 'p-ref1', agent: { session: { deriveMessages: () => refusedComposeMessages } } },
      )
      expect(patchRefusedCompose).toMatchObject({ ok: false, code: 'unknown' })

      const patchRefusedRender = await createPatchTool(cfg).execute(
        { uiId: 'r-refused', baseVersion: 1, ops: [{ op: 'setProps', id: 't', props: { text: 'Nope' } }] },
        { callId: 'p-ref2', agent: { session: { deriveMessages: () => refusedRenderMessages } } },
      )
      expect(patchRefusedRender).toMatchObject({ ok: false, code: 'unknown' })
    }
  })

  it('does not resurrect historically refused ui_patch calls during deriveMessages replay or projection merge', async () => {
    const relaxedCfg = resolveConfig({ enableCatalog: true, enableWidget: true, enableCompose: true })
    const noWidgetCfg = resolveConfig({ enableCatalog: true, enableWidget: false, enableCompose: true })

    const composeArgs = {
      title: 'Upgrade regression',
      blocks: [
        { id: 'chart', type: 'catalog', title: 'Metrics', root: 'c', components: [{ id: 'c', type: 'Chart', props: { kind: 'bar', labels: ['Q1'], series: [{ name: 'Rev', values: [10] }] } }] },
        { id: 'w', type: 'widget', title: 'Widget', html: '<p>ok</p>' },
      ],
    }
    const composeTool = createComposeTool(relaxedCfg)
    const settledComposeRes = await composeTool.execute(composeArgs, { callId: 'comp-1' })
    expect(settledComposeRes.ok).toBe(true)
    const settledComposeMeta = composeTool.output.presentationMeta(composeArgs, settledComposeRes)

    const refusedPatchArgs = {
      uiId: 'comp-1#chart',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'c', props: { kind: 'line' } }],
    }
    // Simulate a historically refused patch (e.g. from pre-upgrade main under enableWidget: false):
    // isError is false, meta.ok is false, and text starts with "UI not changed:".
    const patchTool = createPatchTool(noWidgetCfg)
    const refusedPatchRes = await patchTool.execute(
      refusedPatchArgs,
      { callId: 'p1', agent: { session: { deriveMessages: () => [] } } },
    )
    expect(refusedPatchRes).toMatchObject({ ok: false, code: 'unknown' })
    expect(refusedPatchRes.summary).toMatch(/^UI not changed:/)
    const refusedPatchContent = patchTool.output.render(refusedPatchArgs, refusedPatchRes)
    const refusedPatchMeta = patchTool.output.presentationMeta(refusedPatchArgs, refusedPatchRes)
    expect(refusedPatchMeta).toMatchObject({ ok: false, code: 'unknown' })

    const messagesWithRefusedPatch = [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'comp-1', name: COMPOSE_TOOL, arguments: JSON.stringify(composeArgs) }] },
      { role: 'tool', toolCallId: 'comp-1', isError: false, content: composeTool.output.render(composeArgs, settledComposeRes) },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'p1', name: PATCH_TOOL, arguments: JSON.stringify(refusedPatchArgs) }] },
      { role: 'tool', toolCallId: 'p1', isError: false, content: refusedPatchContent },
    ]

    const tools = { render: RENDER_TOOL, patch: PATCH_TOOL, compose: COMPOSE_TOOL, config: noWidgetCfg }
    const replayed = collectUis(messagesWithRefusedPatch, tools)
    expect(replayed.get('comp-1#chart')?.version).toBe(1)
    expect(replayed.get('comp-1#chart')?.components[0].props.kind).toBe('bar')

    // foldUiEvent keeps v1 both when meta.ok === false and when meta is omitted but content starts with "UI not changed:".
    for (const meta of [refusedPatchMeta, undefined]) {
      let state = { pending: Object.create(null), uis: Object.create(null) }
      state = foldUiEvent(state, { seq: 1, type: 'tool/call', data: { callId: 'comp-1', name: COMPOSE_TOOL, arguments: JSON.stringify(composeArgs) } }, tools)
      state = foldUiEvent(state, { seq: 2, type: 'tool/result', data: { callId: 'comp-1', message: { content: messagesWithRefusedPatch[1].content }, meta: settledComposeMeta } }, tools)
      state = foldUiEvent(state, { seq: 3, type: 'tool/call', data: { callId: 'p1', name: PATCH_TOOL, arguments: JSON.stringify(refusedPatchArgs) } }, tools)
      state = foldUiEvent(state, { seq: 4, type: 'tool/result', data: { callId: 'p1', message: { content: refusedPatchContent }, ...(meta ? { meta } : {}) } }, tools)
      expect(state.uis['comp-1#chart']?.version).toBe(1)
      expect(state.uis['comp-1#chart']?.components[0].props.kind).toBe('bar')
    }

    // Next valid baseVersion: 1 patch succeeds via deriveMessages() alone (not rejected as stale v2).
    const nextPatchArgs = {
      uiId: 'comp-1#chart',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'c', props: { kind: 'area' } }],
    }
    const derivedOnlyRes = await createPatchTool(noWidgetCfg).execute(
      nextPatchArgs,
      { callId: 'p2', agent: { session: { deriveMessages: () => messagesWithRefusedPatch } } },
    )
    expect(derivedOnlyRes.ok).toBe(true)
    expect(derivedOnlyRes.ui.version).toBe(2)
    expect(derivedOnlyRes.ui.components[0].props.kind).toBe('area')

    // Merging sessionProjections (v1) with deriveMessages() (containing refused p1) preserves v1 and allows baseVersion: 1 patch.
    let projState = { pending: Object.create(null), uis: Object.create(null) }
    projState = foldUiEvent(projState, { seq: 1, type: 'tool/call', data: { callId: 'comp-1', name: COMPOSE_TOOL, arguments: JSON.stringify(composeArgs) } }, tools)
    projState = foldUiEvent(projState, { seq: 2, type: 'tool/result', data: { callId: 'comp-1', message: { content: messagesWithRefusedPatch[1].content }, meta: settledComposeMeta } }, tools)
    projState = foldUiEvent(projState, { seq: 3, type: 'tool/call', data: { callId: 'p1', name: PATCH_TOOL, arguments: JSON.stringify(refusedPatchArgs) } }, tools)
    projState = foldUiEvent(projState, { seq: 4, type: 'tool/result', data: { callId: 'p1', message: { content: refusedPatchContent }, meta: refusedPatchMeta } }, tools)
    expect(projState.uis['comp-1#chart']?.version).toBe(1)

    const mergedPatchTool = createPatchTool(noWidgetCfg, () => ({ stateOf: () => projState }))
    const mergedRes = await mergedPatchTool.execute(
      nextPatchArgs,
      { callId: 'p3', agent: { session: { deriveMessages: () => messagesWithRefusedPatch } } },
    )
    expect(mergedRes.ok).toBe(true)
    expect(mergedRes.ui.version).toBe(2)
    expect(mergedRes.ui.components[0].props.kind).toBe('area')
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
