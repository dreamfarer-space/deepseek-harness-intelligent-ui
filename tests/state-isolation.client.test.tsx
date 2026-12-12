/**
 * Regression tests for shared-state revision isolation and CatalogNode/tree
 * memoization:
 *
 * - Private `useUiState` writes (keys containing `:`, e.g. Table search/sort/page)
 *   must NOT increment `sharedUiStateRevision` or re-render root views
 *   (`RenderView`, `Surface`) or unrelated sibling `CatalogNode`s.
 * - Shared-key writes (keys without `:`, e.g. `Form` and `Segmented` `bindKey`)
 *   must increment `sharedUiStateRevision` and continue propagating through
 *   `useComputedContext`.
 */
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RenderView } from '../client-src/catalog/RenderView.tsx'
import { registerComponentExtension } from '../client-src/catalog/extensions.tsx'
import { en } from '../client-src/locales.ts'
import {
  resetUiStateMemory,
  setUiState,
  sharedUiStateRevision,
  uiStateRevision,
  useUiStateRevision,
} from '../client-src/state.ts'
import { resetUiVersions } from '../client-src/versions.ts'
import { mount } from '../renderer-src/index.tsx'
import { CATALOG_API_VERSION, type CatalogExtension, type ExtensionHandle } from '../src/catalog/extensions.js'
import type { ToolViewProps } from '../client-src/types/dsh.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const t = ((key: keyof typeof en, vars?: Record<string, string | number>) =>
  en[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ''))) as ToolViewProps['t']

const PROBE_MANIFEST: CatalogExtension = {
  apiVersion: CATALOG_API_VERSION,
  namespace: 'perfprobe',
  version: '1.0.0',
  components: [
    {
      name: 'Sibling',
      description: 'Render-counting sibling component for memoization tests.',
      propsSchema: {
        type: 'object',
        properties: { label: { type: 'string' } },
        required: ['label'],
        additionalProperties: false,
      },
      children: false,
    },
  ],
}

let host: HTMLDivElement
let root: Root
const handles: ExtensionHandle[] = []

beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
  resetUiVersions()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
    for (const h of handles.splice(0)) h.dispose()
  })
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setInputValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function settledView(callId: string, args: unknown) {
  return {
    kind: 'tool-result' as const,
    callId,
    call: { name: 'ui_render', argsRaw: JSON.stringify(args) },
    content: [],
    isError: false,
    meta: { ok: true },
  }
}

const ROWS = Array.from({ length: 18 }, (_, i) => [
  `Item-${String(i + 1).padStart(2, '0')}`,
  i % 2 === 0 ? 'East' : 'West',
  (i + 1) * 10,
])

describe('shared-state revision isolation', () => {
  it('separates private-key writes from shared-key revisions and gated subscriptions', () => {
    expect(sharedUiStateRevision('call-a')).toBe(0)
    expect(uiStateRevision('call-a')).toBe(0)

    const disabledRenders = vi.fn()
    const sharedRenders = vi.fn()

    function Probe() {
      const disabledRev = useUiStateRevision('call-a', { sharedOnly: true, enabled: false })
      disabledRenders(disabledRev)
      return <span data-testid="disabled">{disabledRev}</span>
    }

    function SharedProbe() {
      const sharedRev = useUiStateRevision('call-a#block-2', { sharedOnly: true, enabled: true })
      sharedRenders(sharedRev)
      return <span data-testid="shared">{sharedRev}</span>
    }

    act(() => {
      root.render(
        <div>
          <Probe />
          <SharedProbe />
        </div>,
      )
    })

    disabledRenders.mockClear()
    sharedRenders.mockClear()

    // Private writes on root or block must NOT bump shared revision or notify shared/disabled subscribers.
    act(() => {
      setUiState('call-a', 'tbl:search', 'East')
      setUiState('call-a', 'tbl:sort', { col: 0, dir: 1 })
      setUiState('call-a', 'tbl:page', 1)
      setUiState('call-a#block-1', 'map:m1:view', { zoom: 3 })
    })
    expect(uiStateRevision('call-a')).toBeGreaterThan(0)
    expect(sharedUiStateRevision('call-a')).toBe(0)
    expect(disabledRenders).not.toHaveBeenCalled()
    expect(sharedRenders).not.toHaveBeenCalled()

    // Shared write from another block bumps shared revision for the whole root.
    act(() => {
      setUiState('call-a#block-1', 'threshold', 75)
    })
    expect(sharedUiStateRevision('call-a')).toBeGreaterThan(0)
    expect(sharedUiStateRevision('call-a#block-2')).toBe(sharedUiStateRevision('call-a'))
    expect(disabledRenders).not.toHaveBeenCalled()
    expect(sharedRenders).toHaveBeenCalledTimes(1)
  })

  it('triggers zero root and zero sibling CatalogNode re-renders on Table private writes (without computed)', () => {
    const siblingRender = vi.fn((ctx: { props: { label: string } }) => (
      <div className="probe-sibling">{ctx.props.label}</div>
    ))
    act(() => {
      handles.push(registerComponentExtension(PROBE_MANIFEST, { Sibling: siblingRender }))
    })

    let rootRenders = 0
    function TrackedRenderView(props: ToolViewProps) {
      rootRenders++
      return RenderView(props)
    }

    const tree = {
      title: 'Table only',
      root: 'stack',
      components: [
        { id: 'stack', type: 'Stack', children: ['tbl', 'sib'] },
        {
          id: 'tbl',
          type: 'Table',
          props: {
            columns: ['Name', 'Region', 'Score'],
            rows: ROWS,
            searchable: true,
            sortable: true,
            pageSize: 5,
          },
        },
        { id: 'sib', type: 'perfprobe/Sibling', componentVersion: '1.0.0', props: { label: 'Heavy Chart' } },
      ],
    }

    act(() => {
      root.render(
        <TrackedRenderView
          phase="result"
          callId="call-table-only"
          toolName="ui_render"
          block={settledView('call-table-only', tree)}
          t={t}
          sendPrompt={vi.fn(async () => {})}
          sendNewSessionPrompt={vi.fn(async () => {})}
        />,
      )
    })

    expect(host.querySelector('.probe-sibling')?.textContent).toBe('Heavy Chart')
    const initialRootRenders = rootRenders
    siblingRender.mockClear()

    // Table search, sort, and page all write private useUiState keys (`tbl:*`).
    const search = host.querySelector('.diui-table-tools input[type=search]') as HTMLInputElement
    const sortBtn = host.querySelector('.diui-th-button') as HTMLButtonElement
    const nextBtn = [...host.querySelectorAll('.diui-pager button')].at(-1) as HTMLButtonElement

    act(() => { setInputValue(search, 'East') })
    expect(host.querySelectorAll('tbody tr').length).toBeGreaterThan(0)
    act(() => { setInputValue(search, '') })
    act(() => { sortBtn.click() })
    act(() => { nextBtn.click() })

    expect(rootRenders).toBe(initialRootRenders)
    expect(siblingRender).not.toHaveBeenCalled()
  })

  it('isolates private Table writes even with active computed formulas while propagating Form and Segmented shared writes', () => {
    const siblingRender = vi.fn((ctx: { props: { label: string } }) => (
      <div className="probe-sibling">{ctx.props.label}</div>
    ))
    act(() => {
      handles.push(registerComponentExtension(PROBE_MANIFEST, { Sibling: siblingRender }))
    })

    let rootRenders = 0
    function TrackedRenderView(props: ToolViewProps) {
      rootRenders++
      return RenderView(props)
    }

    const tree = {
      title: 'Computed + Table',
      root: 'stack',
      computed: [
        { id: 'pctLabel', expr: 'threshold / 100', format: { style: 'percent' } },
      ],
      components: [
        { id: 'stack', type: 'Stack', children: ['form', 'seg', 'summary', 'tbl', 'sib'] },
        {
          id: 'form',
          type: 'Form',
          props: {
            fields: [
              { name: 'threshold', label: 'Threshold', type: 'range', min: 0, max: 100, step: 5, default: 40, bindKey: 'threshold' },
            ],
          },
        },
        {
          id: 'seg',
          type: 'Segmented',
          props: {
            bindKey: 'region',
            defaultValue: 'East',
            options: [
              { value: 'East', label: 'East' },
              { value: 'West', label: 'West' },
            ],
          },
        },
        { id: 'summary', type: 'Text', props: { text: 'Threshold={{pctLabel}} Region={{region}}' } },
        {
          id: 'tbl',
          type: 'Table',
          props: {
            columns: ['Name', 'Region', 'Score'],
            rows: ROWS,
            searchable: true,
            sortable: true,
            pageSize: 5,
          },
        },
        { id: 'sib', type: 'perfprobe/Sibling', componentVersion: '1.0.0', props: { label: 'Sibling Viz' } },
      ],
    }

    act(() => {
      root.render(
        <TrackedRenderView
          phase="result"
          callId="call-computed-table"
          toolName="ui_render"
          block={settledView('call-computed-table', tree)}
          t={t}
          sendPrompt={vi.fn(async () => {})}
          sendNewSessionPrompt={vi.fn(async () => {})}
        />,
      )
    })

    expect(host.textContent).toContain('Threshold=40% Region=East')
    const rendersBeforeTable = rootRenders
    const sharedRevBeforeTable = sharedUiStateRevision('call-computed-table')
    siblingRender.mockClear()

    // Private Table interactions must not re-render root or sibling.
    const search = host.querySelector('.diui-table-tools input[type=search]') as HTMLInputElement
    const sortBtn = host.querySelector('.diui-th-button') as HTMLButtonElement
    act(() => { setInputValue(search, 'Item-01') })
    expect(host.querySelectorAll('tbody tr').length).toBe(1)
    act(() => { setInputValue(search, '') })
    act(() => { sortBtn.click() })

    expect(sharedUiStateRevision('call-computed-table')).toBe(sharedRevBeforeTable)
    expect(rootRenders).toBe(rendersBeforeTable)
    expect(siblingRender).not.toHaveBeenCalled()

    // Shared Form slider write MUST increment shared revision and propagate to computed Text.
    const range = host.querySelector('input[type=range]') as HTMLInputElement
    act(() => { setInputValue(range, '80') })
    expect(sharedUiStateRevision('call-computed-table')).toBeGreaterThan(sharedRevBeforeTable)
    expect(host.textContent).toContain('Threshold=80% Region=East')

    // Shared Segmented write MUST propagate to computed Text.
    const westBtn = [...host.querySelectorAll('[role=radio]')].find(el => el.textContent === 'West') as HTMLButtonElement
    act(() => { westBtn.click() })
    expect(host.textContent).toContain('Threshold=80% Region=West')
  })

  it('keeps sibling CatalogNode un-re-rendered on portable Surface during Table private interactions', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const siblingRender = vi.fn((ctx: { props: { label: string } }) => (
      <div className="probe-sibling">{ctx.props.label}</div>
    ))
    act(() => {
      handles.push(registerComponentExtension(PROBE_MANIFEST, { Sibling: siblingRender }))
    })

    const surfaceHost = document.createElement('div')
    document.body.appendChild(surfaceHost)
    const renderer = mount(surfaceHost, { locale: 'en', sendPrompt: async () => {} })

    try {
      act(() => {
        renderer.render({
          kind: 'declarative',
          uiId: 'surface-table-1',
          version: 1,
          title: 'Portable Table',
          definition: {
            root: 'stack',
            components: [
              { id: 'stack', type: 'Stack', children: ['tbl', 'sib'] },
              {
                id: 'tbl',
                type: 'Table',
                props: {
                  columns: ['Name', 'Region', 'Score'],
                  rows: ROWS,
                  searchable: true,
                  sortable: true,
                  pageSize: 5,
                },
              },
              { id: 'sib', type: 'perfprobe/Sibling', componentVersion: '1.0.0', props: { label: 'Portable Sibling' } },
            ],
          },
        })
      })

      expect(surfaceHost.querySelector('.probe-sibling')?.textContent).toBe('Portable Sibling')
      siblingRender.mockClear()

      const search = surfaceHost.querySelector('.diui-table-tools input[type=search]') as HTMLInputElement
      const sortBtn = surfaceHost.querySelector('.diui-th-button') as HTMLButtonElement
      act(() => { setInputValue(search, 'West') })
      act(() => { sortBtn.click() })

      expect(siblingRender).not.toHaveBeenCalled()
    } finally {
      act(() => { renderer.dispose() })
      surfaceHost.remove()
    }
  })
})
