// @vitest-environment jsdom
/**
 * Backward-compatible Golden Session replay (v0.2.3, v0.2.8, v0.2.10, v0.2.12),
 * legacy `localStorage` replay, multi-tab concurrent writes & cross-session
 * isolation, and Client vs Portable shared fixture parity.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { collectUis } from '../src/catalog/patch.js'
import { projectNativeUiEvents } from '../src/portable/artifacts.js'
import { createControlledRuntime } from '../src/controlled/runtime.js'
import { RENDER_TOOL } from '../src/tools/render.js'
import { PATCH_TOOL } from '../src/tools/patch.js'
import { COMPOSE_TOOL } from '../src/compose/constants.js'
import { getPersistentUiState, getUiState, resetUiStateMemory, setPersistentUiState, setUiState } from '../client-src/state.ts'
import { RenderView } from '../client-src/catalog/RenderView.tsx'
import { ComposeView } from '../client-src/compose/ComposeView.tsx'
import { en } from '../client-src/locales.ts'
import { mount } from '../renderer-src/index.tsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const fixturesDir = path.resolve(process.cwd(), 'tests/fixtures/legacy-sessions')
const loadGolden = name => JSON.parse(readFileSync(path.join(fixturesDir, name), 'utf8'))

const GOLDEN_FILES = [
  'v0.2.3-render-and-patch.json',
  'v0.2.8-choice-and-datagrid.json',
  'v0.2.10-compose-and-map.json',
  'v0.2.12-computed-linkage.json',
]

const translate = (key, vars) => {
  let s = en[key] ?? key
  for (const [k, v] of Object.entries(vars ?? {})) s = s.replace(`{${k}}`, String(v))
  return s
}

beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('historical Golden Session replay (0.2.3 / 0.2.8 / 0.2.10 / 0.2.12)', () => {
  it.each(GOLDEN_FILES)('replays %s through Host collectUis, Portable projection, and Portable renderer', file => {
    const golden = loadGolden(file)
    for (const [k, v] of Object.entries(golden.legacyStorage ?? {})) {
      localStorage.setItem(k, JSON.stringify(v))
    }

    // 1. Host message replay
    const uis = collectUis(golden.sessionMessages, { render: RENDER_TOOL, patch: PATCH_TOOL, compose: COMPOSE_TOOL })
    expect(uis.size).toBeGreaterThan(0)

    // 2. Portable native event projection
    const artifacts = projectNativeUiEvents(golden.nativeEvents, { hostId: 'legacy-host', sessionId: `sess-${golden.pluginVersion}` })
    expect(artifacts.length).toBeGreaterThan(0)

    // 3. Render every projected artifact in Portable renderer with legacy localStorage present
    const el = document.createElement('div')
    document.body.appendChild(el)
    const renderer = mount(el, { sendPrompt: vi.fn(async () => {}) })
    try {
      for (const art of artifacts) {
        act(() => renderer.render(art))
        expect(el.querySelector('.diui-remote-error')).toBeNull()
      }
      if (golden.pluginVersion === '0.2.3') {
        expect(uis.get('call-023-chart')?.version).toBe(2)
        expect(artifacts[0]?.version).toBe(2)
        expect(el.textContent).toContain('小程序')
      } else if (golden.pluginVersion === '0.2.8') {
        // Numeric legacy picked index (1) selects Option B; legacy string launchPrompt freezes retry state
        const radios = el.querySelectorAll('input[type=radio]')
        expect(radios[1]?.checked).toBe(true)
      } else if (golden.pluginVersion === '0.2.10') {
        expect(el.textContent).toContain('Fushimi Inari')
        expect(el.querySelector('.diui-map-stage')).not.toBeNull()
      } else if (golden.pluginVersion === '0.2.12') {
        // Patched block max=250 and legacy qty=45 => doubled=90
        const bar = el.querySelector('[role=progressbar]')
        expect(bar?.getAttribute('aria-valuemax')).toBe('250')
        expect(bar?.getAttribute('aria-valuenow')).toBe('90')
      }
    } finally {
      act(() => renderer.dispose())
    }
  })

  it('tolerates corrupt, empty, and over-capacity legacy localStorage entries without crashing', () => {
    localStorage.setItem('diui:v1:corrupt', '{not valid json')
    localStorage.setItem('diui:v1:array', JSON.stringify({ t: 1, v: [1, 2, 3] }))
    localStorage.setItem('diui:v1:null', JSON.stringify(null))
    expect(getUiState('corrupt', 'k')).toBeUndefined()
    expect(getUiState('array', 'k')).toBeUndefined()
    expect(getUiState('null', 'k')).toBeUndefined()
    // Recovery reads MUST fail closed on corrupt entries (never misread as unlaunched)
    expect(() => getPersistentUiState('corrupt', 'launch')).toThrow()
    // Eviction keeps storage bounded beyond MAX_ENTRIES (200)
    for (let i = 0; i < 210; i++) {
      expect(setUiState(`evict-${i}`, 'k', i)).toBe(true)
    }
    const storedKeys = Object.keys(localStorage).filter(k => k.startsWith('diui:v2:ui:'))
    expect(storedKeys.length).toBeGreaterThan(0)
    expect(storedKeys.length).toBeLessThanOrEqual(200)
  })
})

describe('multi-tab concurrent writes & cross-session isolation', () => {
  it('merges concurrent persistent writes across simulated tabs without clobbering unrelated keys', () => {
    // Tab A writes key1
    expect(setPersistentUiState('shared-call', 'nodeA:launchPrompt', { text: 'Task A', nodeId: 'nodeA' })).toBe(true)
    // Simulate Tab B with empty in-memory cache writing key2 to the same callId
    resetUiStateMemory()
    expect(setPersistentUiState('shared-call', 'nodeB:launchPrompt', { text: 'Task B', nodeId: 'nodeB' })).toBe(true)
    // Reload from scratch (Tab C): BOTH durable keys survived
    resetUiStateMemory()
    expect(getPersistentUiState('shared-call', 'nodeA:launchPrompt')).toEqual({ text: 'Task A', nodeId: 'nodeA' })
    expect(getPersistentUiState('shared-call', 'nodeB:launchPrompt')).toEqual({ text: 'Task B', nodeId: 'nodeB' })
  })

  it('prevents cross-session leakage across controlled runtime, portable projection, and UI state', () => {
    const rtA = createControlledRuntime('session-alpha')
    const rtB = createControlledRuntime('session-beta')
    rtA.registerData('ui-alpha', 'sales', { columns: ['Region', 'Total'], rows: [['East', 100]] })
    rtB.registerData('ui-beta', 'sales', { columns: ['Region', 'Total'], rows: [['West', 999]] })

    expect(() => rtA.readData({ sessionId: 'session-beta', uiId: 'ui-alpha' }, { id: 'sales', scope: 'ui-alpha' })).toThrow()
    expect(() => rtA.readData({ sessionId: 'session-alpha', uiId: 'ui-other' }, { id: 'sales', scope: 'ui-alpha' })).toThrow()
    expect(rtA.readData({ sessionId: 'session-alpha', uiId: 'ui-alpha' }, { id: 'sales', scope: 'ui-alpha' }).value.rows).toEqual([['East', 100]])
    expect(rtB.readData({ sessionId: 'session-beta', uiId: 'ui-beta' }, { id: 'sales', scope: 'ui-beta' }).value.rows).toEqual([['West', 999]])

    // State scoped by callId never leaks across sessions
    setUiState('sessA-call1', 'tbl:search', 'secret-alpha')
    setUiState('sessB-call1', 'tbl:search', 'public-beta')
    expect(getUiState('sessA-call1', 'tbl:search')).toBe('secret-alpha')
    expect(getUiState('sessB-call1', 'tbl:search')).toBe('public-beta')

    // Portable projection rejects cross-session missing scope
    expect(projectNativeUiEvents([], { hostId: '', sessionId: 's1' })).toEqual([])
    expect(projectNativeUiEvents([], { hostId: 'h1', sessionId: '' })).toEqual([])
  })
})

describe('Client vs Portable shared fixture parity', () => {
  const sharedDeclarative = {
    title: 'Parity Dashboard',
    root: 'root',
    computed: [{ id: 'total', expr: 'qty * 15', format: { style: 'currency', currency: 'USD' } }],
    components: [
      { id: 'root', type: 'Stack', children: ['kpi', 'prog', 'tbl', 'form', 'ch'] },
      { id: 'kpi', type: 'Stat', props: { label: 'Computed Total', value: '{{total}}' } },
      { id: 'prog', type: 'Progress', props: { label: 'Load', value: { $computed: 'total' }, max: 300 } },
      { id: 'tbl', type: 'Table', props: { columns: ['Item', 'Qty'], rows: [['Alpha', 10], ['Beta', 20]], sortable: true } },
      { id: 'form', type: 'Form', props: { fields: [{ name: 'qty', label: 'Quantity', type: 'range', min: 1, max: 20, default: 10, bindKey: 'qty' }] } },
      { id: 'ch', type: 'Choice', props: { question: 'Next?', options: [{ id: 'x', label: 'Route X', prompt: 'X' }, { id: 'y', label: 'Route Y', prompt: 'Y' }] } },
    ],
  }

  const sharedCompose = {
    title: 'Parity Compose',
    blocks: [
      { id: 'm1', type: 'markdown', text: '## Section One\n\nShared analysis paragraph.' },
      { id: 'c1', type: 'catalog', title: 'Metrics', root: 's', components: [{ id: 's', type: 'Stat', props: { label: 'Score', value: 98 } }] },
      { id: 'm2', type: 'markdown', text: 'Closing remarks.' },
    ],
  }

  it('renders identical declarative & computed output in Client RenderView and Portable Renderer', () => {
    const clientEl = document.createElement('div')
    const portableEl = document.createElement('div')
    document.body.append(clientEl, portableEl)

    const clientRoot = createRoot(clientEl)
    const argsRaw = JSON.stringify(sharedDeclarative)
    act(() => {
      clientRoot.render(createElement(RenderView, {
        phase: 'result',
        callId: 'parity-dec-client',
        toolName: RENDER_TOOL,
        block: { kind: 'tool-result', callId: 'parity-dec-client', call: { name: RENDER_TOOL, argsRaw }, content: [{ type: 'text', text: 'ok' }], isError: false, meta: { ok: true } },
        t: translate,
        sendPrompt: vi.fn(async () => {}),
      }))
    })

    const portable = mount(portableEl, { sendPrompt: vi.fn(async () => {}) })
    act(() => {
      portable.render({ kind: 'declarative', uiId: 'parity-dec-portable', version: 1, title: sharedDeclarative.title, definition: sharedDeclarative })
    })

    expect(clientEl.querySelector('.diui-stat-value')?.textContent).toBe('$150.00')
    expect(portableEl.querySelector('.diui-stat-value')?.textContent).toBe('$150.00')
    expect(clientEl.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('150')
    expect(portableEl.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('150')
    expect(clientEl.querySelectorAll('tbody tr').length).toBe(portableEl.querySelectorAll('tbody tr').length)
    expect(clientEl.querySelectorAll('input[type=radio]').length).toBe(portableEl.querySelectorAll('input[type=radio]').length)

    act(() => { clientRoot.unmount(); portable.dispose() })
  })

  it('renders identical composed markdown + catalog block structure in Client ComposeView and Portable Renderer', () => {
    const clientEl = document.createElement('div')
    const portableEl = document.createElement('div')
    document.body.append(clientEl, portableEl)

    const clientRoot = createRoot(clientEl)
    const argsRaw = JSON.stringify(sharedCompose)
    act(() => {
      clientRoot.render(createElement(ComposeView, {
        phase: 'result',
        callId: 'parity-comp-client',
        toolName: COMPOSE_TOOL,
        block: { kind: 'tool-result', callId: 'parity-comp-client', call: { name: COMPOSE_TOOL, argsRaw }, content: [{ type: 'text', text: 'ok' }], isError: false, meta: { ok: true } },
        t: translate,
        sendPrompt: vi.fn(async () => {}),
      }))
    })

    const portable = mount(portableEl, { sendPrompt: vi.fn(async () => {}) })
    act(() => {
      portable.render({ kind: 'composition', uiId: 'parity-comp-portable', version: 1, title: sharedCompose.title, definition: sharedCompose })
    })

    const clientClasses = [...clientEl.querySelectorAll('.diui-compose > *')].map(n => n.className)
    const portableClasses = [...portableEl.querySelectorAll('.diui-compose > *')].map(n => n.className)
    expect(clientClasses).toEqual(portableClasses)
    expect(clientEl.querySelector('.diui-stat-value')?.textContent).toBe(portableEl.querySelector('.diui-stat-value')?.textContent)
    expect(clientEl.querySelector('h2')?.textContent).toBe(portableEl.querySelector('h2')?.textContent)

    act(() => { clientRoot.unmount(); portable.dispose() })
  })
})
