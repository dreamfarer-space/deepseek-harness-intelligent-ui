import { channelFor, fromFrame } from './fixtures/widget-channel.ts'
// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type MountedRenderer, type PortableUiArtifact } from '../renderer-src/index.tsx'
import { en } from '../client-src/locales.ts'
import { resetUiStateMemory } from '../client-src/state.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const tree = (value: string): PortableUiArtifact => ({
  kind: 'declarative', uiId: 'u-1', version: value === 'Hello' ? 1 : 2,
  definition: { root: 'root', components: [
    { id: 'root', type: 'Card', children: ['text', 'form'] },
    { id: 'text', type: 'Text', props: { text: value } },
    { id: 'form', type: 'Form', props: { fields: [{ name: 'who', label: 'Name', type: 'text' }] } },
  ] },
})
let host: HTMLDivElement
let renderer: MountedRenderer
beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  host = document.createElement('div')
  document.body.append(host)
  renderer = mount(host, { sendPrompt: vi.fn(async () => {}) })
})
afterEach(() => {
  act(() => renderer.dispose())
  host.remove()
  vi.unstubAllGlobals()
  document.documentElement.style.colorScheme = ''
})
describe('portable renderer without a DSH Web session', () => {
  it('renders a full catalog snapshot, patches in place and preserves untouched inputs', () => {
    act(() => renderer.render(tree('Hello')))
    expect(host.textContent).toContain('Hello')
    const input = host.querySelector<HTMLInputElement>('form input')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'Alice')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => renderer.render(tree('Version two')))
    expect(host.textContent).toContain('Version two')
    expect(host.querySelector<HTMLInputElement>('form input')?.value).toBe('Alice')
    act(() => renderer.render(tree('Hello')))
    expect(host.textContent).not.toContain('Hello') // stale v1 must be ignored
  })

  it('renders a composition artifact in block order, with inert prose and sandboxed widgets', () => {
    act(() => renderer.render({ kind: 'composition', uiId: 'comp-1', version: 1, title: 'Route', definition: { blocks: [
      { id: 'intro', type: 'markdown', text: ['## Plan', '', '<script>window.__xss=1</script>', '', '[bad](javascript:alert(1))'].join(String.fromCharCode(10)) },
      { id: 'chart', type: 'catalog', title: 'Chart', root: 'r', components: [{ id: 'r', type: 'Chart', props: { kind: 'bar', labels: ['Q1'], series: [{ name: 'S', values: [1] }] } }] },
      { id: 'more', type: 'markdown', text: 'After the chart.' },
      { id: 'sim', type: 'widget', title: 'Sim', css: '#x{}', html: '<div id="x">sim</div>', jsExpressions: ['1'] },
    ] } }))
    const parts = [...host.querySelectorAll('.diui-compose > *')]
    expect(parts.map(p => p.className)).toEqual(['diui-md', 'diui-render', 'diui-md', 'diui-remote-widget'])
    expect(parts[0]!.querySelector('h2')!.textContent).toBe('Plan')
    expect(parts[0]!.querySelector('script')).toBeNull()
    expect(parts[0]!.textContent).not.toContain('window.__xss=1')
    // A javascript: link renders as plain text, never as a link.
    expect(parts[0]!.querySelector('a')).toBeNull()
    expect(parts[0]!.textContent).toContain('bad')
    expect(parts[1]!.querySelector('.diui-chart-svg')).not.toBeNull()
    expect(parts[3]!.querySelector('iframe')!.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined()
    const frame = parts[3]!.querySelector('iframe')!
    act(() => fromFrame(frame, { type: 'error', kind: 'runtime', message: 'Remote simulator failed' }))
    expect(parts[3]!.querySelector('.diui-problem')!.textContent).toContain('1 script error')
    act(() => parts[3]!.querySelector<HTMLButtonElement>('.diui-problem button')!.click())
    expect(parts[3]!.textContent).toContain('runtime: Remote simulator failed')
    // Older artifacts keep rendering exactly as before.
    act(() => renderer.render(tree('Hello')))
    expect(host.textContent).toContain('Hello')
  })

  it('safely fails invalid catalog definitions and updates the theme', () => {
    act(() => renderer.render({ kind: 'declarative', uiId: 'invalid', version: 1,
      definition: { root: 'no-node', components: [] } }))
    expect(host.textContent).toContain('Unsupported or invalid UI definition')
    expect(host.textContent).toContain('components: expected a non-empty array')
    act(() => renderer.setTheme('dark'))
    expect(document.documentElement.style.colorScheme).toBe('dark')
  })

  it('defensively rejects invalid standalone and composition widget definitions without mounting an iframe', () => {
    act(() => renderer.render({
      kind: 'widget', uiId: 'bad-widget-1', version: 1,
      definition: { html: '<script/src="https://example.com/a.js"></script>' },
    }))
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.textContent).toContain('Unsupported or invalid UI definition')
    expect(host.textContent).toContain('must not contain <script>')

    act(() => renderer.render({
      kind: 'widget', uiId: 'bad-widget-2', version: 1,
      definition: { html: '<div>ok</div>', jsExpressions: [42], initialHeight: 0 },
    }))
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.textContent).toContain('Unsupported or invalid UI definition')
    expect(host.textContent).toContain('jsExpressions: expected array of strings')
    expect(host.textContent).toContain('initialHeight: expected positive number')

    act(() => renderer.render({
      kind: 'composition', uiId: 'bad-comp-widget', version: 1,
      definition: {
        blocks: [
          { id: 'intro', type: 'markdown', text: 'Safe prose.' },
          { id: 'w', type: 'widget', html: '<script>alert(1)</script>' },
        ],
      },
    }))
    expect(host.textContent).toContain('Safe prose.')
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.querySelector('.diui-remote-error')?.textContent).toContain('must not contain <script>')
  })

  it('renders Choice and sends a selected prompt only after confirmation', async () => {
    const send = vi.fn(async () => {})
    act(() => renderer.dispose())
    renderer = mount(host, { sendPrompt: send })
    act(() => renderer.render({ kind: 'declarative', uiId: 'portable-choices', version: 1,
      definition: { root: 'c', components: [{ id: 'c', type: 'Choice', props: {
        question: 'Choose a route', recommended: 'local', options: [
          { id: 'local', label: 'Local first', prompt: 'Discuss local storage; do not code.' },
          { id: 'cloud', label: 'Cloud', prompt: 'Discuss managed storage; do not code.' },
        ],
      } }] } }))
    expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true)
    act(() => host.querySelector<HTMLInputElement>('input[value=cloud]')!.click())
    expect(send).not.toHaveBeenCalled()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
    await act(async () => host.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
    expect(send).toHaveBeenCalledExactlyOnceWith('Discuss managed storage; do not code.')
  })

  it('coordinates multiple Choices in declarative and composition portable artifacts', async () => {
    const send = vi.fn(async () => {})
    act(() => renderer.dispose())
    renderer = mount(host, { sendPrompt: send })
    const c1 = { id: 'c1', type: 'Choice', props: {
      question: 'Runtime?',
      options: [
        { id: 'node', label: 'Node.js', prompt: 'Use Node.js.' },
        { id: 'py', label: 'Python', prompt: 'Use Python.' },
      ],
    } }
    const c2 = { id: 'c2', type: 'Choice', props: {
      question: 'Storage?',
      options: [
        { id: 'sqlite', label: 'SQLite', prompt: 'Use SQLite.' },
        { id: 'pg', label: 'Postgres', prompt: 'Use Postgres.' },
      ],
    } }
    act(() => renderer.render({
      kind: 'declarative', uiId: 'portable-multi-choice', version: 1,
      definition: { root: 's', components: [{ id: 's', type: 'Stack', children: ['c1', 'c2'] }, c1, c2] },
    }))
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    act(() => host.querySelector<HTMLInputElement>('input[value=pg]')!.click())
    expect(host.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(true)
    act(() => host.querySelector<HTMLInputElement>('input[value=node]')!.click())
    expect(host.querySelector<HTMLButtonElement>('.diui-choice-submit')!.disabled).toBe(false)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
    await act(async () => host.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click())
    expect(send).toHaveBeenCalledExactlyOnceWith('1. Runtime?\nUse Node.js.\n\n2. Storage?\nUse Postgres.')

    send.mockClear()
    act(() => renderer.render({
      kind: 'composition', uiId: 'portable-compose-multi-choice', version: 1,
      definition: { blocks: [
        { id: 'b1', type: 'catalog', root: 'c1', components: [c1] },
        { id: 'b2', type: 'catalog', root: 'c2', components: [c2] },
      ] },
    }))
    expect(host.querySelectorAll('.diui-choice-submit')).toHaveLength(1)
    act(() => host.querySelector<HTMLInputElement>('input[value=py]')!.click())
    act(() => host.querySelector<HTMLInputElement>('input[value=sqlite]')!.click())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
    await act(async () => host.querySelector<HTMLButtonElement>('.diui-choice-submit')!.click())
    expect(send).toHaveBeenCalledExactlyOnceWith('1. Runtime?\nUse Python.\n\n2. Storage?\nUse SQLite.')
  })

  it.each(['Form', 'Choice'])('refuses a new-session %s without falling back to the portable host', async type => {
    const send = vi.fn(async () => {})
    act(() => renderer.dispose())
    renderer = mount(host, { sendPrompt: send })
    act(() => renderer.render({ kind: 'declarative', uiId: `portable-new-${type}`, version: 1,
      definition: { root: 'c', components: [{ id: 'c', type, props: {
        ...(type === 'Form' ? { title: 'Discuss a plan' } : { question: 'Discuss a plan' }), sessionTarget: 'new',
        ...(type === 'Form' ? { prompt: 'Discuss the plan; do not code.', fields: [] } : { options: [
          { id: 'local', label: 'Local', prompt: 'Discuss local storage; do not code.' },
          { id: 'cloud', label: 'Cloud', prompt: 'Discuss cloud storage; do not code.' },
        ] }),
      } }] } }))
    if (type === 'Choice') act(() => host.querySelector<HTMLInputElement>('input[value=cloud]')!.click())
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)) })
    await act(async () => host.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
    expect(send).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Starting a new session is unavailable')
    expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(false)
  })
})

/**
 * Regression for the review of Issue #84: a declarative artifact's formulas
 * were evaluated against an empty pool because only composition blocks were
 * collected, so a plain page showed 0 instead of its form's value.
 */
describe('portable declarative linkage', () => {
  const definition = {
    root: 'stack',
    computed: [{ id: 'total', expr: 'qty' }],
    components: [
      { id: 'stack', type: 'Stack', children: ['form', 'bar'] },
      { id: 'form', type: 'Form', props: { fields: [{ name: 'qty', label: 'Quantity', type: 'range', min: 0, max: 100, default: 20 }] } },
      { id: 'bar', type: 'Progress', props: { label: 'Total', max: 100, value: { $computed: 'total' } } },
    ],
  }

  it('reads the visible form of a declarative artifact', () => {
    const bar = () => host.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow')
    act(() => renderer.render({ kind: 'declarative', uiId: 'portable-1', version: 1, definition }))
    expect(bar()).toBe('20')

    act(() => {
      const input = host.querySelector<HTMLInputElement>('input[type=range]')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '60')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(bar()).toBe('60')
  })

  it('does not publish from a form the root never renders', () => {
    const orphaned = {
      root: 'bar',
      computed: [{ id: 'total', expr: 'qty * 2' }],
      components: [
        { id: 'bar', type: 'Progress', props: { label: 'Total', value: { $computed: 'total' } } },
        { id: 'orphan', type: 'Form', props: { fields: [{ name: 'qty', label: 'Qty', type: 'range', min: 0, max: 100, default: 20 }] } },
      ],
    }
    act(() => renderer.render({ kind: 'declarative', uiId: 'portable-2', version: 1, definition: orphaned }))
    expect(host.querySelector('input')).toBeNull()
    expect(host.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow')).toBe('0')
  })
})

describe('portable renderer fail-closed policy enforcement', () => {
  const imageArtifact = (uiId: string, policy?: unknown): PortableUiArtifact => ({
    kind: 'declarative',
    uiId,
    version: 1,
    definition: {
      root: 'img',
      components: [
        { id: 'img', type: 'Image', props: { src: 'https://disallowed.invalid/marker.png', alt: 'Marker photo' } },
      ],
    },
    ...(policy !== undefined ? { policy: policy as PortableUiArtifact['policy'] } : {}),
  })

  const widgetArtifact = (uiId: string, policy?: unknown): PortableUiArtifact => ({
    kind: 'widget',
    uiId,
    version: 1,
    title: 'Policy Widget',
    definition: { html: '<p>inert</p>' },
    ...(policy !== undefined ? { policy: policy as PortableUiArtifact['policy'] } : {}),
  })

  it.each([
    ['omitted', undefined],
    ['null', null],
    ['array', []],
    ['primitive', 'malformed'],
    ['empty-object', {}],
    ['partial-mapTiles', { mapTiles: { url: 'https://tile.example/{z}/{x}/{y}.png', attribution: 'Test', maxZoom: 18 } }],
    ['partial-cdn-undefined', { cdn: undefined }],
    ['invalid-cdn-type', { cdn: 'https://only.example' }],
    ['invalid-mediaOrigins-type', { allowMedia: true, mediaOrigins: 'https://only.example' }],
    ['invalid-openLinkOrigins-type', { openLinkOrigins: 'https://only.example' }],
  ])('fails closed when artifact.policy is %s (no default CDN CSP, connect-src none, no importmap, no <img>, openLink blocked)', async (label, badPolicy) => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      act(() => renderer.render(widgetArtifact(`fc-widget-${label}`, badPolicy)))
      const frame = host.querySelector('iframe')!
      expect(frame).not.toBeNull()
      const srcDoc = frame.getAttribute('srcdoc')!
      expect(srcDoc).not.toContain('https://esm.sh')
      expect(srcDoc).not.toContain('https://cdn.jsdelivr.net')
      expect(srcDoc).not.toContain('https://unpkg.com')
      expect(srcDoc).not.toContain('https://only.example')
      expect(srcDoc).toContain("connect-src 'none'")
      expect(srcDoc).not.toContain('importmap')

      const port = channelFor(frame)
      await act(async () => {
        fromFrame(frame, { type: 'rpc', id: 1, method: 'openLink', params: { url: 'https://example.com/path' } })
      })
      expect(openSpy).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result',
        id: 1,
        ok: false,
        error: expect.stringMatching(/not allowed/),
      }))

      act(() => renderer.render(imageArtifact(`fc-img-${label}`, badPolicy)))
      expect(host.querySelector('img')).toBeNull()
      const fallback = host.querySelector('.diui-photo-fallback')
      expect(fallback).not.toBeNull()
      expect(fallback?.getAttribute('data-pending')).toBeNull()
      expect(fallback?.textContent).toContain(en['photo.unavailable'])
      expect(fallback?.textContent).not.toContain(en['photo.offline'])
    } finally {
      openSpy.mockRestore()
    }
  })

  it('degrades Math/Mermaid to static-fallback and Video/Audio/Map to safe fallbacks when policy is omitted', () => {
    act(() => renderer.render({
      kind: 'declarative',
      uiId: 'fc-libs-media-map',
      version: 1,
      definition: {
        root: 'stack',
        components: [
          { id: 'stack', type: 'Stack', children: ['math', 'mermaid', 'video', 'audio', 'map'] },
          { id: 'math', type: 'Math', props: { tex: 'E = mc^2' } },
          { id: 'mermaid', type: 'Mermaid', props: { code: 'flowchart LR\n  A-->B' } },
          { id: 'video', type: 'Video', props: { src: 'https://media.example.com/clip.webm', title: 'Clip' } },
          { id: 'audio', type: 'Audio', props: { src: 'https://media.example.com/sound.mp3', title: 'Sound' } },
          { id: 'map', type: 'Map', props: { title: 'World', markers: [{ id: 'm1', label: 'Tokyo', lat: 35.68, lon: 139.76 }] } },
        ],
      },
    }))
    expect(host.querySelectorAll('[data-resource-status="static-fallback"]')).toHaveLength(2)
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.querySelector('video')).toBeNull()
    expect(host.querySelector('.diui-video-facade')).toBeNull()
    expect(host.querySelector('.diui-video-fallback')?.textContent).toContain(en['video.unavailable'])
    expect(host.querySelector('audio')).toBeNull()
    expect(host.querySelector('.diui-audio-fallback')?.textContent).toContain(en['audio.unavailable'])
    expect(host.querySelector('svg.diui-map-base path.diui-map-land')).not.toBeNull()
    expect(host.querySelector('.diui-map-tiles')).toBeNull()
    expect(host.querySelector('img.diui-map-tile')).toBeNull()
  })

  it('enforces fail-closed policy across mixed composition blocks when policy is omitted', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      act(() => renderer.render({
        kind: 'composition',
        uiId: 'fc-composition',
        version: 1,
        definition: {
          blocks: [
            { id: 'intro', type: 'markdown', text: 'Mixed **summary**' },
            {
              id: 'cat',
              type: 'catalog',
              root: 's',
              components: [
                { id: 's', type: 'Stack', children: ['img', 'math'] },
                { id: 'img', type: 'Image', props: { src: 'https://disallowed.invalid/a.png', alt: 'Blocked photo' } },
                { id: 'math', type: 'Math', props: { tex: 'x^2' } },
              ],
            },
            { id: 'w', type: 'widget', title: 'Comp Widget', html: '<p>widget</p>' },
          ],
        },
      }))
      expect(host.querySelector('.diui-md')?.textContent).toContain('Mixed summary')
      expect(host.querySelector('img')).toBeNull()
      expect(host.querySelector('.diui-photo-fallback')?.textContent).toContain(en['photo.unavailable'])
      expect(host.querySelector('[data-resource-status="static-fallback"]')).not.toBeNull()
      const frame = host.querySelector('.diui-remote-widget iframe')!
      expect(frame).not.toBeNull()
      const srcDoc = frame.getAttribute('srcdoc')!
      expect(srcDoc).toContain("connect-src 'none'")
      expect(srcDoc).not.toContain('importmap')
      expect(srcDoc).not.toContain('https://esm.sh')
      const port = channelFor(frame)
      await act(async () => {
        fromFrame(frame, { type: 'rpc', id: 9, method: 'openLink', params: { url: 'https://example.com' } })
      })
      expect(openSpy).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'rpc-result', id: 9, ok: false }))
    } finally {
      openSpy.mockRestore()
    }
  })

  it('enforces PENDING_POLICY when streaming: true even if artifact carries a permissive policy', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const permissivePolicy: PortableUiArtifact['policy'] = {
      cdn: ['https://esm.sh'],
      allowNetwork: true,
      maxHeight: 2400,
      sendPromptMaxChars: 4000,
      openLinkOrigins: [],
      mapTiles: { url: 'https://tile.example/{z}/{x}/{y}.png', attribution: 'Test', maxZoom: 18 },
      allowMedia: true,
      mediaOrigins: [],
    }
    try {
      act(() => renderer.render({
        kind: 'declarative',
        uiId: 'stream-media',
        version: 1,
        streaming: true,
        policy: permissivePolicy,
        definition: {
          root: 's',
          components: [
            { id: 's', type: 'Stack', children: ['img', 'math', 'map'] },
            { id: 'img', type: 'Image', props: { src: 'https://example.com/p.png', alt: 'Pending photo' } },
            { id: 'math', type: 'Math', props: { tex: 'a+b' } },
            { id: 'map', type: 'Map', props: { title: 'Pending Map', markers: [{ id: 'm1', label: 'Tokyo', lat: 35.68, lon: 139.76 }] } },
          ],
        },
      }))
      expect(host.querySelector('img')).toBeNull()
      expect(host.querySelector('.diui-photo-fallback')?.getAttribute('data-pending')).toBe('true')
      expect(host.querySelector('.diui-src-preview')?.textContent).toBe('a+b')
      expect(host.querySelector('.diui-map-tiles')).toBeNull()
      expect(host.querySelector('iframe')).toBeNull()

      act(() => renderer.render({
        kind: 'widget',
        uiId: 'stream-widget',
        version: 1,
        streaming: true,
        policy: permissivePolicy,
        definition: { html: '<p>streaming preview</p>' },
      }))
      const frame = host.querySelector('iframe')!
      expect(frame).not.toBeNull()
      const srcDoc = frame.getAttribute('srcdoc')!
      expect(srcDoc).not.toContain('https://esm.sh')
      expect(srcDoc).toContain("connect-src 'none'")
      expect(srcDoc).not.toContain('importmap')
      const port = channelFor(frame)
      await act(async () => {
        fromFrame(frame, { type: 'rpc', id: 10, method: 'openLink', params: { url: 'https://example.com' } })
      })
      expect(openSpy).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'rpc-result', id: 10, ok: false }))
    } finally {
      openSpy.mockRestore()
    }
  })

  it('honors an explicit artifact.policy for CDN CSP, declarative Image, and openLink', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const explicitPolicy: PortableUiArtifact['policy'] = {
      cdn: ['https://cdn.approved.example'],
      allowNetwork: false,
      maxHeight: 2400,
      sendPromptMaxChars: 4000,
      openLinkOrigins: ['https://links.approved.example'],
      mapTiles: null,
      allowMedia: true,
      mediaOrigins: ['https://disallowed.invalid'],
    }
    try {
      act(() => renderer.render(widgetArtifact('explicit-widget', explicitPolicy)))
      const frame = host.querySelector('iframe')!
      expect(frame).not.toBeNull()
      const srcDoc = frame.getAttribute('srcdoc')!
      expect(srcDoc).toContain('https://cdn.approved.example')
      expect(srcDoc).not.toContain('https://esm.sh')

      const port = channelFor(frame)
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000)
      try {
        await act(async () => {
          fromFrame(frame, { type: 'rpc', id: 2, method: 'openLink', params: { url: 'https://links.approved.example/docs' } })
        })
        expect(openSpy).toHaveBeenCalledWith('https://links.approved.example/docs', '_blank', 'noopener,noreferrer')
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
          type: 'rpc-result',
          id: 2,
          ok: true,
          value: { opened: true },
        }))

        await act(async () => {
          fromFrame(frame, { type: 'rpc', id: 3, method: 'openLink', params: { url: 'https://unapproved.invalid/docs' } })
        })
        expect(openSpy).toHaveBeenCalledTimes(1)
        expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
          type: 'rpc-result',
          id: 3,
          ok: false,
          error: expect.stringMatching(/not an allowed origin/),
        }))
      } finally {
        nowSpy.mockRestore()
      }

      act(() => renderer.render(imageArtifact('explicit-img', explicitPolicy)))
      const img = host.querySelector<HTMLImageElement>('img')
      expect(img).not.toBeNull()
      expect(img?.getAttribute('src')).toBe('https://disallowed.invalid/marker.png')
    } finally {
      openSpy.mockRestore()
    }
  })
})
