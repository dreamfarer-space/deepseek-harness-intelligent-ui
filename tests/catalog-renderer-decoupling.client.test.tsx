// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as catalogFacade from '../src/catalog/catalog.js'
import * as catalogSchema from '../src/catalog/schema.js'
import * as catalogValidator from '../src/catalog/validator.js'
import { BridgeGuard } from '../client-src/bridge.ts'
import { en } from '../client-src/locales.ts'
import { DEFAULT_POLICY } from '../client-src/policy.ts'
import { resetUiStateMemory } from '../client-src/state.ts'
import { BUILTIN_RENDERERS, renderNode } from '../client-src/catalog/components.tsx'
import { RenderView, indexNodes as renderViewIndexNodes } from '../client-src/catalog/RenderView.tsx'
import { ComposeView, blockUiId as composeBlockUiId } from '../client-src/compose/ComposeView.tsx'
import {
  EMPTY_NODES,
  blockUiId,
  collectTreesBindings,
  createBlockEnv,
  createSurfaceEnv,
  indexCatalogBlockNodes,
  indexNodes,
} from '../client-src/catalog/surface.ts'
import { mount, type MountedRenderer } from '../renderer-src/index.tsx'
import type { Translate } from '../client-src/types/dsh.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROOT_DIR = resolve(import.meta.dirname, '..')
const t = ((key: keyof typeof en, vars?: Record<string, string | number>) => {
  let out: string = en[key] ?? key
  for (const [k, v] of Object.entries(vars ?? {})) out = out.replaceAll('{' + k + '}', () => String(v))
  return out
}) as Translate

describe('PR-3 catalog schema & validator decoupling', () => {
  it('preserves 100% of src/catalog/catalog.js public exports and package.json/.d.ts contracts', () => {
    const expectedExports = [
      'CATALOG',
      'CHART_KINDS',
      'COLUMN_TYPES',
      'COMPONENT_TYPES',
      'DECORATIVE_PROPS',
      'FORM_FIELD_TYPES',
      'HARMLESS_NOTES',
      'LIMITS',
      'catalogReference',
      'componentEntry',
      'componentTypes',
      'formatAllowedProps',
      'httpsUrlProblem',
      'validateComponentVersion',
      'validateProps',
      'validateTree',
    ]
    expect(Object.keys(catalogFacade).sort()).toEqual(expectedExports.sort())
    expect(catalogFacade.CATALOG).toBe(catalogSchema.CATALOG)
    expect(catalogFacade.COMPONENT_TYPES).toBe(catalogSchema.COMPONENT_TYPES)
    expect(catalogFacade.LIMITS).toBe(catalogSchema.LIMITS)
    expect(catalogFacade.validateProps).toBe(catalogValidator.validateProps)
    expect(catalogFacade.validateTree).toBe(catalogValidator.validateTree)
    expect(catalogFacade.httpsUrlProblem).toBe(catalogValidator.httpsUrlProblem)
    expect(catalogFacade.validateComponentVersion).toBe(catalogValidator.validateComponentVersion)

    // Package exports, .d.ts files, and production dependencies remain intact.
    const pkg = JSON.parse(readFileSync(resolve(ROOT_DIR, 'package.json'), 'utf8'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@deepseek-ai/schemastery', 'semver'])
    expect(pkg.scripts.prepare).toBeUndefined()
    expect(pkg.scripts.postinstall).toBeUndefined()
    for (const rel of [
      'src/plugin.js',
      'client/client.js',
      'client/client.d.ts',
      'renderer/renderer.js',
      'src/controlled/runtime.js',
      'src/portable/artifacts.js',
      'src/catalog/extensions.js',
      'src/catalog/extensions.d.ts',
      'src/catalog/browser.d.ts',
      'src/catalog/schema.js',
      'src/catalog/validator.js',
    ]) {
      expect(existsSync(resolve(ROOT_DIR, rel)), `${rel} must exist`).toBe(true)
    }
  })

  it('separates runtime CATALOG_SCHEMAS from host-only descriptions while keeping CATALOG & catalogReference lossless', () => {
    expect(Object.keys(catalogSchema.CATALOG_SCHEMAS)).toEqual([...catalogSchema.COMPONENT_TYPES])
    for (const type of catalogSchema.COMPONENT_TYPES) {
      const schemaEntry = catalogSchema.componentSchema(type)
      const fullEntry = catalogSchema.componentEntry(type)
      expect(schemaEntry).toBeDefined()
      expect(fullEntry).toBeDefined()
      expect(schemaEntry.children).toBe(fullEntry.children)
      expect(schemaEntry.props).toBe(fullEntry.props)
      expect('description' in schemaEntry).toBe(false)
      expect(typeof fullEntry.description).toBe('string')
      expect(fullEntry.description.length).toBeGreaterThan(0)
    }
    const ref = catalogSchema.catalogReference()
    expect(ref).toContain('- Card (children)')
    expect(ref).toContain('- Audio ')
  })

  it('validates props and trees identically through validator.js and catalog.js facade', () => {
    const payload = {
      root: 'c',
      components: [
        { id: 'c', type: 'Card', props: { title: 'Demo' }, children: ['p'] },
        { id: 'p', type: 'Progress', props: { value: '1,250.5', max: 2000, tone: 'INFO' } },
      ],
    }
    const r1 = catalogValidator.validateTree(structuredClone(payload), { lenient: true })
    const r2 = catalogFacade.validateTree(structuredClone(payload), { lenient: true })
    expect(r1).toEqual(r2)
    expect(r1.ok).toBe(true)
    expect(r1.normalized).toBe(true)

    const bad = JSON.parse('{"root":"t","components":[{"id":"t","type":"Text","props":{"text":"x","__proto__":{"polluted":true}}}]}')
    expect(catalogValidator.validateTree(bad).ok).toBe(false)
    expect(catalogValidator.httpsUrlProblem('http://example.com/a.png')).toMatch(/expected an https:\/\/ URL/)
  })
})

describe('PR-3 renderer registry & shared surface assembly', () => {
  it('maps every built-in catalog component type in BUILTIN_RENDERERS', () => {
    expect(Object.keys(BUILTIN_RENDERERS).sort()).toEqual([...catalogSchema.COMPONENT_TYPES].sort())
  })

  it('shares identical indexNodes, blockUiId, block indexing, binding collection, and env assembly', async () => {
    expect(renderViewIndexNodes).toBe(indexNodes)
    expect(composeBlockUiId).toBe(blockUiId)
    expect(blockUiId('call-1', 'blk-a')).toBe('call-1#blk-a')

    // First-definition-wins on duplicate ids; ignores malformed items.
    const indexed = indexNodes([
      null,
      { id: 'a' },
      { id: 'a', type: 'Text', props: { text: 'first' } },
      { id: 'a', type: 'Text', props: { text: 'second' } },
    ])
    expect(indexed.size).toBe(1)
    expect(indexed.get('a')?.props?.text).toBe('first')
    expect(indexNodes(undefined).size).toBe(0)

    const blocks = [
      { id: 'md', type: 'markdown', text: 'hello' },
      {
        id: 'b1',
        type: 'catalog',
        root: 'f1',
        components: [{ id: 'f1', type: 'Form', props: { localOnly: true, fields: [{ name: 'qty', label: 'Qty', type: 'number', default: 3 }] } }],
      },
      {
        id: 'b2',
        type: 'catalog',
        root: 'f2',
        components: [{ id: 'f2', type: 'Form', props: { localOnly: true, fields: [{ name: 'qty', label: 'Qty2', type: 'number', default: 9 }, { name: 'rate', label: 'Rate', type: 'number', default: 5 }] } }],
      },
    ]
    const blockNodes = indexCatalogBlockNodes(blocks)
    expect([...blockNodes.keys()]).toEqual(['b1', 'b2'])
    const bindings = collectTreesBindings([
      { nodes: blockNodes.get('b1') ?? EMPTY_NODES, root: 'f1' },
      { nodes: blockNodes.get('b2') ?? EMPTY_NODES, root: 'f2' },
    ])
    expect(bindings.get('qty')).toBe(3)
    expect(bindings.get('rate')).toBe(5)

    const sent: string[] = []
    const guard = new BridgeGuard({ policy: DEFAULT_POLICY, armDelayMs: 0, minIntervalMs: 0 })
    const streamingEnv = createSurfaceEnv({
      nodes: indexed,
      streaming: true,
      t,
      callId: 'ui-1',
      policy: DEFAULT_POLICY,
      guard,
      sendPrompt: async (text) => { sent.push(text) },
    })
    await expect(streamingEnv.send('hi')).rejects.toThrow(en['render.notReady'])

    const settledEnv = createSurfaceEnv({
      nodes: indexed,
      streaming: false,
      t,
      callId: 'ui-1',
      policy: DEFAULT_POLICY,
      guard,
      sendPrompt: async (text) => { sent.push(text) },
    })
    await settledEnv.send('hello')
    expect(sent).toEqual(['hello'])

    const blkEnv = createBlockEnv(settledEnv, 'b1', blockNodes.get('b1') ?? EMPTY_NODES)
    expect(blkEnv.callId).toBe('ui-1#b1')
    expect(blkEnv.nodes).toBe(blockNodes.get('b1'))
  })
})

describe('PR-3 Client vs Portable Renderer parity on shared fixtures', () => {
  let clientHost: HTMLDivElement
  let portableHost: HTMLDivElement
  let clientRoot: Root
  let portableRenderer: MountedRenderer

  beforeEach(() => {
    localStorage.clear()
    resetUiStateMemory()
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    })
    clientHost = document.createElement('div')
    portableHost = document.createElement('div')
    document.body.append(clientHost, portableHost)
    clientRoot = createRoot(clientHost)
    portableRenderer = mount(portableHost, { sendPrompt: vi.fn(async () => {}) })
  })

  afterEach(() => {
    act(() => {
      clientRoot.unmount()
      portableRenderer.dispose()
    })
    clientHost.remove()
    portableHost.remove()
    vi.unstubAllGlobals()
    document.documentElement.style.colorScheme = ''
  })

  it('renders identical declarative computed trees in RenderView and Portable Renderer', () => {
    const def = {
      title: 'Shared Calc',
      root: 'card',
      computed: [{ id: 'total', expr: 'qty * 10' }],
      components: [
        { id: 'card', type: 'Card', props: { title: 'Summary' }, children: ['form', 'stat'] },
        { id: 'form', type: 'Form', props: { localOnly: true, fields: [{ name: 'qty', label: 'Quantity', type: 'number', default: 4 }] } },
        { id: 'stat', type: 'Stat', props: { label: 'Total', value: '{{total}}' } },
      ],
    }

    act(() => {
      clientRoot.render(
        <RenderView
          phase="result"
          callId="shared-decl-client"
          toolName="ui_render"
          block={{
            kind: 'tool-result',
            callId: 'shared-decl-client',
            call: { name: 'ui_render', argsRaw: JSON.stringify(def) },
            content: [{ type: 'text', text: 'UI rendered.' }],
            isError: false,
            meta: { ok: true, policy: DEFAULT_POLICY },
          }}
          t={t}
          sendPrompt={async () => {}}
        />,
      )
      portableRenderer.render({
        kind: 'declarative',
        uiId: 'shared-decl-portable',
        version: 1,
        title: def.title,
        definition: def,
      })
    })

    const clientStat = clientHost.querySelector('.diui-stat-value')?.textContent
    const portableStat = portableHost.querySelector('.diui-stat-value')?.textContent
    expect(clientStat).toBe('40')
    expect(portableStat).toBe(clientStat)
    expect(clientHost.querySelector('.diui-card-title')?.textContent).toBe('Summary')
    expect(portableHost.querySelector('.diui-card-title')?.textContent).toBe('Summary')
  })

  it('renders identical cross-block computed compositions in ComposeView and Portable Renderer', () => {
    const def = {
      title: 'Shared Composition',
      blocks: [
        { id: 'intro', type: 'markdown', text: 'Overview paragraph.' },
        {
          id: 'inputs',
          type: 'catalog',
          root: 'f',
          components: [{ id: 'f', type: 'Form', props: { localOnly: true, fields: [{ name: 'units', label: 'Units', type: 'number', default: 7 }] } }],
        },
        {
          id: 'summary',
          type: 'catalog',
          root: 's',
          computed: [{ id: 'doubled', expr: 'units * 2' }],
          components: [{ id: 's', type: 'Stat', props: { label: 'Doubled', value: '{{doubled}}' } }],
        },
      ],
    }

    act(() => {
      clientRoot.render(
        <ComposeView
          phase="result"
          callId="shared-comp-client"
          toolName="ui_compose"
          block={{
            kind: 'tool-result',
            callId: 'shared-comp-client',
            call: { name: 'ui_compose', argsRaw: JSON.stringify(def) },
            content: [{ type: 'text', text: 'UI rendered.' }],
            isError: false,
            meta: { ok: true, policy: DEFAULT_POLICY },
          }}
          t={t}
          sendPrompt={async () => {}}
        />,
      )
      portableRenderer.render({
        kind: 'composition',
        uiId: 'shared-comp-portable',
        version: 1,
        title: def.title,
        definition: def,
      })
    })

    expect(clientHost.querySelector('.diui-md')?.textContent?.trim()).toBe('Overview paragraph.')
    expect(portableHost.querySelector('.diui-md')?.textContent?.trim()).toBe('Overview paragraph.')
    expect(clientHost.querySelector('.diui-stat-value')?.textContent).toBe('14')
    expect(portableHost.querySelector('.diui-stat-value')?.textContent).toBe('14')

    // Also verify standalone renderNode works directly with createSurfaceEnv.
    const nodes = indexNodes([{ id: 'b', type: 'Badge', props: { text: 'OK', tone: 'success' } }])
    const guard = new BridgeGuard({ policy: DEFAULT_POLICY, armDelayMs: 0, minIntervalMs: 0 })
    const env = createSurfaceEnv({
      nodes,
      streaming: false,
      t,
      callId: 'standalone-node',
      policy: DEFAULT_POLICY,
      guard,
      sendPrompt: async () => {},
    })
    const nodeHost = document.createElement('div')
    const nodeRoot = createRoot(nodeHost)
    act(() => { nodeRoot.render(<>{renderNode('b', env)}</>) })
    expect(nodeHost.querySelector('.diui-badge')?.textContent).toBe('OK')
    act(() => { nodeRoot.unmount() })
  })
})
