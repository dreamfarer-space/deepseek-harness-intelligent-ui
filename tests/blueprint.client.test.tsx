// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BlueprintFrame, BlueprintSlot } from '../client-src/blueprint.tsx'
import { RenderView } from '../client-src/catalog/RenderView.tsx'
import { ComposeView } from '../client-src/compose/ComposeView.tsx'
import { en, zh } from '../client-src/locales.ts'
import { resetUiStateMemory } from '../client-src/state.ts'
import { STYLES } from '../client-src/styles.ts'
import type { ToolViewProps } from '../client-src/types/dsh.ts'
import { WidgetView } from '../client-src/widget/WidgetView.tsx'
import { mount, type MountedRenderer } from '../renderer-src/index.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const makeT = (dict: typeof en | typeof zh) =>
  ((key: keyof typeof en, vars?: Record<string, string | number>) =>
    dict[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ''))) as ToolViewProps['t']

const tEn = makeT(en)
const tZh = makeT(zh)

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const render = (el: React.ReactElement) => act(() => root.render(el))

describe('BlueprintFrame & BlueprintSlot', () => {
  it('renders kind-specific wireframe blueprints (render, compose, widget) with ARIA status and capped height', () => {
    render(<BlueprintFrame kind="render" active fallback={en['render.generating']} />)
    const bpRender = host.querySelector<HTMLElement>('.diui-blueprint')!
    expect(bpRender.dataset.blueprint).toBe('skeleton')
    expect(bpRender.dataset.kind).toBe('render')
    expect(bpRender.getAttribute('role')).toBe('status')
    expect(bpRender.getAttribute('aria-live')).toBe('polite')
    expect(bpRender.getAttribute('aria-busy')).toBe('true')
    expect(bpRender.querySelectorAll('.diui-blueprint-card')).toHaveLength(2)
    expect(bpRender.querySelector('.diui-blueprint-block')).not.toBeNull()
    expect(bpRender.textContent).toContain(en['render.generating'])

    render(<BlueprintFrame kind="compose" active fallback={zh['compose.generating']} />)
    const bpCompose = host.querySelector<HTMLElement>('.diui-blueprint')!
    expect(bpCompose.dataset.kind).toBe('compose')
    expect(bpCompose.querySelectorAll('.diui-blueprint-line')).toHaveLength(3)
    expect(bpCompose.querySelector('.diui-blueprint-block')).not.toBeNull()
    expect(bpCompose.textContent).toContain(zh['compose.generating'])

    render(<BlueprintFrame kind="widget" active messages={['Step 1', 'Step 2']} fallback={en['widget.generating']} height={900} />)
    const bpWidget = host.querySelector<HTMLElement>('.diui-blueprint')!
    expect(bpWidget.dataset.kind).toBe('widget')
    expect(bpWidget.querySelector('.diui-blueprint-stage')).not.toBeNull()
    expect(bpWidget.style.minHeight).toBe('480px')
    expect(bpWidget.textContent).toContain('Step 1')
  })

  it('rotates placeholderMessages while active and stops when inactive', () => {
    vi.useFakeTimers()
    render(<BlueprintFrame kind="widget" active messages={['Building mesh…', 'Linking controls…']} fallback="Loading…" />)
    expect(host.textContent).toContain('Building mesh…')
    act(() => { vi.advanceTimersByTime(1850) })
    expect(host.textContent).toContain('Linking controls…')
    render(<BlueprintFrame kind="widget" active={false} messages={['Building mesh…', 'Linking controls…']} fallback="Loading…" />)
    expect(host.querySelector('.diui-blueprint')).toBeNull()
  })

  it('transitions RenderView from empty blueprint -> partial blueprint with BlueprintSlot -> settled without remounting state or shrinking height', async () => {
    const TREE = {
      title: 'Dashboard',
      root: 'card',
      components: [
        { id: 'card', type: 'Card', props: { title: 'Metrics' }, children: ['stat1', 'stat2'] },
        { id: 'stat1', type: 'Stat', props: { label: 'Revenue', value: 120 } },
        { id: 'stat2', type: 'Stat', props: { label: 'Orders', value: 45 } },
      ],
    }
    const raw = JSON.stringify(TREE)
    const noop = vi.fn(async () => {})
    let mockHeight = 208
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const h = this.classList.contains('diui-blueprint') ? mockHeight : 0
      return { width: 720, height: h, top: 0, left: 0, bottom: h, right: 720, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    try {
      // 1. Empty preparing -> skeleton blueprint
      render(
        <RenderView
          callId="bp-r1" toolName="ui_render" t={tZh} sendPrompt={noop}
          phase="preparing" block={{ phase: 'preparing', callId: 'bp-r1' }}
          useToolCallArgumentsPartial={() => '{"title":"Dashboard","root":'}
        />,
      )
      const bpEl = host.querySelector<HTMLElement>('.diui-blueprint')!
      expect(bpEl.getAttribute('data-blueprint')).toBe('skeleton')
      expect(bpEl.style.minHeight).toBe('208px')
      expect(host.textContent).toContain(zh['render.generating'])

      // 2. Partial preparing -> streaming blueprint wrapper + BlueprintSlot (.diui-shimmer)
      mockHeight = 92
      const cut = raw.indexOf('{"id":"stat2"')
      render(
        <RenderView
          callId="bp-r1" toolName="ui_render" t={tZh} sendPrompt={noop}
          phase="preparing" block={{ phase: 'preparing', callId: 'bp-r1' }}
          useToolCallArgumentsPartial={() => raw.slice(0, cut)}
        />,
      )
      await act(async () => { await new Promise(r => setTimeout(r, 150)) })
      expect(host.querySelector('.diui-blueprint')).toBe(bpEl)
      expect(bpEl.getAttribute('data-blueprint')).toBe('streaming')
      expect(bpEl.style.minHeight).toBe('208px')
      expect(host.querySelector('.diui-blueprint-bar')?.textContent).toContain('2')
      const slot = host.querySelector<HTMLElement>('.diui-blueprint-slot.diui-shimmer')!
      expect(slot).not.toBeNull()
      expect(slot.getAttribute('aria-label')).toBe(zh['blueprint.slotLoading'])
      expect(slot.dataset.blueprintSlot).toBe('stat2')
      const stat1El = host.querySelector('.diui-stat')!

      // 3. Settled result -> transparent blueprint wrapper, height lock released, same DOM nodes kept
      render(
        <RenderView
          callId="bp-r1" toolName="ui_render" t={tZh} sendPrompt={noop}
          phase="result"
          block={{ kind: 'tool-result', callId: 'bp-r1', call: { name: 'ui_render', argsRaw: raw }, content: [], isError: false, meta: { ok: true } }}
        />,
      )
      expect(host.querySelector('.diui-blueprint')).toBe(bpEl)
      expect(bpEl.getAttribute('data-blueprint')).toBe('settled')
      expect(bpEl.style.minHeight).toBe('')
      expect(host.querySelector('.diui-blueprint-bar')).toBeNull()
      expect(host.querySelector('.diui-shimmer')).toBeNull()
      expect(host.querySelector('.diui-stat')).toBe(stat1El)
      expect(host.textContent).toContain('Orders')
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('clears streaming blueprint bar and slots when RenderView or WidgetView is stopped', () => {
    const raw = JSON.stringify({
      root: 'card',
      components: [
        { id: 'card', type: 'Card', props: { title: 'Partial' }, children: ['missingChild'] },
      ],
    })
    render(
      <RenderView
        callId="bp-stop" toolName="ui_render" t={tEn} sendPrompt={vi.fn(async () => {})}
        phase="result"
        block={{ kind: 'tool-result', callId: 'bp-stop', call: { name: 'ui_render', argsRaw: raw }, content: [], isError: true, error: { name: 'Interrupted', code: 'interrupted' } }}
      />,
    )
    expect(host.querySelector('.diui-blueprint')?.getAttribute('data-blueprint')).toBe('settled')
    expect(host.querySelector('.diui-blueprint-bar')).toBeNull()
    expect(host.querySelector('.diui-shimmer')).toBeNull()

    render(
      <WidgetView
        callId="bp-wstop" toolName="ui_render_widget" t={tEn} sendPrompt={vi.fn(async () => {})}
        phase="result"
        block={{ kind: 'tool-result', callId: 'bp-wstop', call: { name: 'ui_render_widget', argsRaw: '{"title":"W"' }, content: [], isError: true, error: { name: 'Interrupted', code: 'interrupted' } }}
      />,
    )
    expect(host.querySelector('.diui-blueprint')).toBeNull()
    expect(host.textContent).toContain(en['widget.nothingToShow'])
  })

  it('renders BlueprintFrame in ComposeView across skeleton, streaming, start, and settled without remounting', async () => {
    const payload = {
      title: 'Brief',
      blocks: [
        { id: 'p1', type: 'markdown', text: 'First section.' },
        { id: 'p2', type: 'markdown', text: 'Second section.' },
      ],
    }
    const raw = JSON.stringify(payload)
    const noop = vi.fn(async () => {})
    let mockHeight = 202
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const h = this.classList.contains('diui-blueprint') ? mockHeight : 0
      return { width: 720, height: h, top: 0, left: 0, bottom: h, right: 720, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    try {
      render(
        <ComposeView
          callId="bp-c1" toolName="ui_compose" t={tEn} sendPrompt={noop}
          phase="preparing" block={{ phase: 'preparing', callId: 'bp-c1' }}
          useToolCallArgumentsPartial={() => '{"title":"Brief","blocks":['}
        />,
      )
      const bpEl = host.querySelector<HTMLElement>('.diui-blueprint')!
      expect(bpEl.getAttribute('data-blueprint')).toBe('skeleton')
      expect(bpEl.style.minHeight).toBe('202px')

      mockHeight = 82
      render(
        <ComposeView
          callId="bp-c1" toolName="ui_compose" t={tEn} sendPrompt={noop}
          phase="preparing" block={{ phase: 'preparing', callId: 'bp-c1' }}
          useToolCallArgumentsPartial={() => raw.slice(0, raw.indexOf(',{"id":"p2"'))}
        />,
      )
      await act(async () => { await new Promise(r => setTimeout(r, 150)) })
      expect(host.querySelector('.diui-blueprint')).toBe(bpEl)
      expect(bpEl.getAttribute('data-blueprint')).toBe('streaming')
      expect(bpEl.style.minHeight).toBe('202px')
      expect(host.querySelector('.diui-blueprint-bar')?.textContent).toContain(en['blueprint.composing'])

      // phase="start" must keep streaming indicator active instead of degrading to settled
      render(
        <ComposeView
          callId="bp-c1" toolName="ui_compose" t={tEn} sendPrompt={noop}
          phase="start"
          block={{ kind: 'tool-call', callId: 'bp-c1', name: 'ui_compose', argsRaw: raw }}
        />,
      )
      expect(host.querySelector('.diui-shell')?.getAttribute('data-state')).toBe('generating')
      expect(host.querySelector('.diui-blueprint')).toBe(bpEl)
      expect(bpEl.getAttribute('data-blueprint')).toBe('streaming')
      expect(host.querySelector('.diui-blueprint-bar')).not.toBeNull()

      render(
        <ComposeView
          callId="bp-c1" toolName="ui_compose" t={tEn} sendPrompt={noop}
          phase="result"
          block={{ kind: 'tool-result', callId: 'bp-c1', call: { name: 'ui_compose', argsRaw: raw }, content: [], isError: false, meta: { ok: true } }}
        />,
      )
      expect(host.querySelector('.diui-blueprint')).toBe(bpEl)
      expect(bpEl.getAttribute('data-blueprint')).toBe('settled')
      expect(bpEl.style.minHeight).toBe('')
      expect(host.querySelector('.diui-blueprint-bar')).toBeNull()
    } finally {
      rectSpy.mockRestore()
    }
  })

  it('clears skeleton, shimmers, aria-busy, and timers when ComposeView is stopped (empty or with pending widget)', () => {
    vi.useFakeTimers()
    const noop = vi.fn(async () => {})

    // 1. Stopped with empty blocks
    render(
      <ComposeView
        callId="bp-cstop-empty" toolName="ui_compose" t={tEn} sendPrompt={noop}
        phase="result"
        block={{ kind: 'tool-result', callId: 'bp-cstop-empty', call: { name: 'ui_compose', argsRaw: '{"title":"Brief","blocks":[' }, content: [], isError: true, error: { name: 'Interrupted', code: 'interrupted' } }}
      />,
    )
    expect(host.querySelector('.diui-shell')?.getAttribute('data-state')).toBe('stopped')
    expect(host.querySelector('.diui-blueprint')).toBeNull()
    expect(host.querySelector('[aria-busy="true"]')).toBeNull()
    expect(host.querySelector('.diui-shimmer')).toBeNull()
    expect(host.textContent).toContain(en['render.nothingToShow'])

    // 2. Stopped with pending widget block (placeholderMessages must not leave skeleton or interval timer)
    const widgetRaw = JSON.stringify({
      title: 'Brief',
      blocks: [{ id: 'w1', type: 'widget', placeholderMessages: ['Step A', 'Step B'] }],
    })
    render(
      <ComposeView
        callId="bp-cstop-widget" toolName="ui_compose" t={tEn} sendPrompt={noop}
        phase="result"
        block={{ kind: 'tool-result', callId: 'bp-cstop-widget', call: { name: 'ui_compose', argsRaw: widgetRaw }, content: [], isError: true, error: { name: 'Interrupted', code: 'interrupted' } }}
      />,
    )
    expect(host.querySelector('.diui-shell')?.getAttribute('data-state')).toBe('stopped')
    expect(host.querySelector('[data-blueprint="skeleton"]')).toBeNull()
    expect(host.querySelector('[aria-busy="true"]')).toBeNull()
    expect(host.querySelector('.diui-shimmer')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('supports streaming BlueprintFrame mode in portable renderer, preserves instance & height lock, and handles streaming composition widgets', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {}; disconnect() {} })
    let mockHeight = 208
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const h = this.classList.contains('diui-blueprint') ? mockHeight : 0
      return { width: 360, height: h, top: 0, left: 0, bottom: h, right: 360, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    const container = document.createElement('div')
    document.body.append(container)
    const renderer: MountedRenderer = mount(container, { locale: 'zh', sendPrompt: vi.fn(async () => {}) })
    try {
      // Portable renderer injects container-type:inline-size on .diui-remote
      const injectedCss = Array.from(document.head.querySelectorAll('style')).map(s => s.textContent ?? '').join('\n')
      expect(injectedCss).toMatch(/\.diui-remote\{[^}]*container-type:inline-size/)

      // 1. Declarative streaming: skeleton -> streaming -> settled reuses .diui-blueprint and keeps height lock
      act(() => renderer.render({ kind: 'declarative', uiId: 'port-1', version: 1, title: '流式卡片', streaming: true, definition: {} }))
      const declBp = container.querySelector<HTMLElement>('.diui-blueprint')!
      expect(declBp.getAttribute('data-blueprint')).toBe('skeleton')
      expect(declBp.style.minHeight).toBe('208px')
      expect(container.textContent).toContain(zh['render.generating'])

      mockHeight = 92
      act(() => renderer.render({
        kind: 'declarative', uiId: 'port-1', version: 1, title: '流式卡片', streaming: true,
        definition: {
          root: 'c',
          components: [
            { id: 'c', type: 'Card', props: { title: '概览' }, children: ['img1', 'pendingChild'] },
            { id: 'img1', type: 'Image', props: { src: 'https://example.com/a.png', alt: 'Preview' } },
          ],
        },
      }))
      expect(container.querySelector('.diui-blueprint')).toBe(declBp)
      expect(declBp.getAttribute('data-blueprint')).toBe('streaming')
      expect(declBp.style.minHeight).toBe('208px')
      expect(container.querySelector('.diui-blueprint-slot')).not.toBeNull()
      // Fail-closed during streaming: zero remote <img> mounted
      expect(container.querySelector('img')).toBeNull()
      expect(container.querySelector('[data-pending="true"]')).not.toBeNull()

      act(() => renderer.render({
        kind: 'declarative', uiId: 'port-1', version: 2, title: '流式卡片',
        definition: {
          root: 'c',
          components: [
            { id: 'c', type: 'Card', props: { title: '概览' }, children: ['txt'] },
            { id: 'txt', type: 'Text', props: { text: '已就绪' } },
          ],
        },
      }))
      expect(container.querySelector('.diui-blueprint')).toBe(declBp)
      expect(declBp.getAttribute('data-blueprint')).toBe('settled')
      expect(declBp.style.minHeight).toBe('')
      expect(container.querySelector('.diui-blueprint-bar')).toBeNull()
      expect(container.textContent).toContain('已就绪')

      // 2. Composition streaming: skeleton -> streaming reuses .diui-blueprint and skips validateWidget for streaming widget blocks
      mockHeight = 202
      act(() => renderer.render({ kind: 'composition', uiId: 'port-c1', version: 1, title: '组合', streaming: true, definition: { blocks: [] } }))
      const compBp = container.querySelector<HTMLElement>('.diui-blueprint')!
      expect(compBp.getAttribute('data-blueprint')).toBe('skeleton')
      expect(compBp.style.minHeight).toBe('202px')

      mockHeight = 82
      act(() => renderer.render({
        kind: 'composition', uiId: 'port-c1', version: 1, title: '组合', streaming: true,
        definition: {
          blocks: [
            { id: 'w1', type: 'widget', title: 'Demo', placeholderMessages: ['Loading'] },
          ],
        },
      }))
      expect(container.querySelector('.diui-blueprint')).toBe(compBp)
      expect(compBp.getAttribute('data-blueprint')).toBe('streaming')
      expect(compBp.style.minHeight).toBe('202px')
      expect(container.querySelector('.diui-remote-error')).toBeNull()
      const widgetBp = container.querySelector<HTMLElement>('.diui-blueprint[data-kind="widget"]')!
      expect(widgetBp).not.toBeNull()
      expect(widgetBp.getAttribute('data-blueprint')).toBe('skeleton')
      expect(widgetBp.textContent).toContain('Loading')

      // Partial widget html with incomplete <script tag must not fail validation during streaming
      act(() => renderer.render({
        kind: 'composition', uiId: 'port-c1', version: 1, title: '组合', streaming: true,
        definition: {
          blocks: [
            { id: 'w1', type: 'widget', title: 'Demo', html: '<p>ok</p><script' },
          ],
        },
      }))
      expect(container.querySelector('.diui-remote-error')).toBeNull()
      expect(container.querySelector('.diui-remote-widget')).not.toBeNull()

      // Once settled (streaming omitted/false), full validateWidget runs and rejects <script>
      act(() => renderer.render({
        kind: 'composition', uiId: 'port-c1', version: 2, title: '组合',
        definition: {
          blocks: [
            { id: 'w1', type: 'widget', title: 'Demo', html: '<p>ok</p><script' },
          ],
        },
      }))
      expect(container.querySelector('.diui-remote-error')?.textContent).toContain('<script>')
    } finally {
      rectSpy.mockRestore()
      act(() => renderer.dispose())
      container.remove()
    }
  })

  it('disables BlueprintFrame animations under prefers-reduced-motion, scopes layout containment, and provides accessible BlueprintSlot', () => {
    render(<BlueprintSlot id="slot-1" label={en['blueprint.slotLoading']} />)
    const slot = host.querySelector<HTMLElement>('.diui-blueprint-slot')!
    expect(slot.getAttribute('role')).toBe('status')
    expect(slot.getAttribute('aria-label')).toBe(en['blueprint.slotLoading'])
    expect(STYLES).toMatch(/@media \(prefers-reduced-motion:reduce\)\{[^}]*\.diui-shimmer[^}]*\.diui-blueprint-track::after[^}]*animation:none/)
    expect(STYLES).toContain('.diui-blueprint:not([data-blueprint=settled]){contain:layout style}')
  })
})
