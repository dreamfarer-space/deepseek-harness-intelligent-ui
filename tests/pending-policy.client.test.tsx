// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BridgeGuard } from '../client-src/bridge.ts'
import { LibFrame } from '../client-src/catalog/LibFrame.tsx'
import { PatchView } from '../client-src/catalog/PatchView.tsx'
import { RenderView } from '../client-src/catalog/RenderView.tsx'
import { ComposeView } from '../client-src/compose/ComposeView.tsx'
import { resetInterruptedMemory, stashInterrupted } from '../client-src/interrupted.ts'
import { en } from '../client-src/locales.ts'
import { CLOSED_POLICY, PENDING_POLICY, policyFromMeta } from '../client-src/policy.ts'
import { resetUiStateMemory } from '../client-src/state.ts'
import { TurnTail } from '../client-src/TurnTail.tsx'
import type { ToolViewProps } from '../client-src/types/dsh.ts'
import { WidgetView } from '../client-src/widget/WidgetView.tsx'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const t = ((key: keyof typeof en, vars?: Record<string, string | number>) =>
  en[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ''))) as ToolViewProps['t']

const noopSend = vi.fn(async () => {})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
  resetInterruptedMemory()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(el: React.ReactElement) {
  act(() => root.render(el))
}

const MEDIA_TREE = {
  root: 'stack',
  components: [
    { id: 'stack', type: 'Stack', children: ['img1', 'aud1', 'vid1', 'txt1'] },
    { id: 'img1', type: 'Image', props: { src: 'https://disallowed.invalid/marker.png', alt: 'Marker photo' } },
    { id: 'aud1', type: 'Audio', props: { src: 'https://disallowed.invalid/marker.mp3', title: 'Marker audio' } },
    { id: 'vid1', type: 'Video', props: { src: 'https://disallowed.invalid/marker.mp4', title: 'Marker video' } },
    { id: 'txt1', type: 'Text', props: { text: 'Streaming text stays visible' } },
  ],
}

const WIDGET_PAYLOAD = {
  title: 'WidgetTest',
  css: '.box{color:red}',
  html: '<p>hi</p>',
  jsFunctions: 'function markerFn(){}',
  jsExpressions: ['window.__ran=1'],
}

const COMPOSE_PAYLOAD = {
  title: 'ComposedTest',
  blocks: [
    { id: 'cat', type: 'catalog', root: MEDIA_TREE.root, components: MEDIA_TREE.components },
    { id: 'wid', type: 'widget', ...WIDGET_PAYLOAD },
  ],
}

describe('fail-closed pre-result policy and widget final-mode gating', () => {
  it('PENDING_POLICY and CLOSED_POLICY fail closed across CDN, network, media, tiles, and openLink', () => {
    for (const pol of [PENDING_POLICY, CLOSED_POLICY]) {
      expect(pol.cdn).toEqual([])
      expect(pol.allowNetwork).toBe(false)
      expect(pol.allowMedia).toBe(false)
      expect(pol.mediaOrigins).toEqual([])
      expect(pol.mapTiles).toBeNull()
      expect(pol.allowOpenLink).toBe(false)
      const guard = new BridgeGuard({ policy: pol, armDelayMs: 0 })
      expect(() => guard.admitLink('https://example.com')).toThrow(/not allowed/)
    }
    expect(PENDING_POLICY.pending).toBe(true)
    expect(PENDING_POLICY.closed).toBeUndefined()
    expect(CLOSED_POLICY.pending).toBeUndefined()
    expect(CLOSED_POLICY.closed).toBe(true)

    expect(policyFromMeta(undefined)).toBe(CLOSED_POLICY)
    expect(policyFromMeta(null)).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ ok: true })).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ policy: null })).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ policy: [] })).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ policy: 'malformed' })).toBe(CLOSED_POLICY)

    const settled = policyFromMeta({
      ok: true,
      policy: {
        cdn: ['https://cdn.approved.example'],
        allowNetwork: false,
        allowMedia: true,
        mediaOrigins: ['https://media.approved.example'],
        openLinkOrigins: ['https://links.approved.example'],
      },
    })
    expect(settled.cdn).toEqual(['https://cdn.approved.example'])
    expect(settled.allowMedia).toBe(true)
    expect(settled.mediaOrigins).toEqual(['https://media.approved.example'])
    const settledGuard = new BridgeGuard({ policy: settled, armDelayMs: 0 })
    expect(settledGuard.admitLink('https://links.approved.example/path')).toBe('https://links.approved.example/path')
    expect(() => settledGuard.admitLink('https://disallowed.invalid/path')).toThrow(/not an allowed origin/)
  })

  it('RenderView mounts zero <img>/<audio>/<video> in preparing, start, and interrupted phases with missing meta.policy', () => {
    const argsRaw = JSON.stringify(MEDIA_TREE)

    // preparing
    render(
      <RenderView
        callId="rv-prep"
        toolName="ui_render"
        t={t}
        sendPrompt={noopSend}
        phase="preparing"
        block={{ phase: 'preparing', callId: 'rv-prep' }}
        useToolCallArgumentsPartial={() => argsRaw}
      />,
    )
    expect(host.textContent).toContain('Streaming text stays visible')
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('audio')).toBeNull()
    expect(host.querySelector('video')).toBeNull()

    // start
    render(
      <RenderView
        callId="rv-start"
        toolName="ui_render"
        t={t}
        sendPrompt={noopSend}
        phase="start"
        block={{ phase: 'start', callId: 'rv-start', argsRaw }}
      />,
    )
    expect(host.textContent).toContain('Streaming text stays visible')
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('audio')).toBeNull()
    expect(host.querySelector('video')).toBeNull()

    // interrupted (no meta): fail-closed AND static (never stuck in data-pending shimmer)
    render(
      <RenderView
        callId="rv-int"
        toolName="ui_render"
        t={t}
        sendPrompt={noopSend}
        phase="result"
        block={{
          kind: 'tool-result',
          callId: 'rv-int',
          call: { name: 'ui_render', argsRaw },
          content: [],
          isError: true,
          error: { name: 'Interrupted', code: 'interrupted' },
        }}
      />,
    )
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('audio')).toBeNull()
    expect(host.querySelector('video')).toBeNull()
    expect(host.querySelector('[data-pending="true"]')).toBeNull()
    expect(host.textContent).not.toContain(en['photo.pending'])
    expect(host.textContent).not.toContain(en['video.pending'])
    expect(host.textContent).not.toContain(en['audio.pending'])
    expect(host.textContent).toContain(en['photo.unavailable'])
    expect(host.textContent).toContain(en['video.unavailable'])
    expect(host.textContent).toContain(en['audio.unavailable'])

    // result with Host-approved policy allows matching origin only
    render(
      <RenderView
        callId="rv-start"
        toolName="ui_render"
        t={t}
        sendPrompt={noopSend}
        phase="result"
        block={{
          kind: 'tool-result',
          callId: 'rv-start',
          call: { name: 'ui_render', argsRaw },
          content: [],
          isError: false,
          meta: { ok: true, policy: { allowMedia: true, mediaOrigins: ['https://disallowed.invalid'] } },
        }}
      />,
    )
    expect(host.querySelector('img')).not.toBeNull()
    expect(host.querySelector('audio')).not.toBeNull()
    expect(host.querySelector('video')).not.toBeNull()
  })

  it('ComposeView blocks media and public CDN CSP in preparing, start, and interrupted phases with missing meta.policy', () => {
    const argsRaw = JSON.stringify(COMPOSE_PAYLOAD)

    for (const view of [
      <ComposeView
        key="prep"
        callId="cv-prep"
        toolName="ui_compose"
        t={t}
        sendPrompt={noopSend}
        phase="preparing"
        block={{ phase: 'preparing', callId: 'cv-prep' }}
        useToolCallArgumentsPartial={() => argsRaw}
      />,
      <ComposeView
        key="start"
        callId="cv-start"
        toolName="ui_compose"
        t={t}
        sendPrompt={noopSend}
        phase="start"
        block={{ phase: 'start', callId: 'cv-start', argsRaw }}
      />,
      <ComposeView
        key="int"
        callId="cv-int"
        toolName="ui_compose"
        t={t}
        sendPrompt={noopSend}
        phase="result"
        block={{
          kind: 'tool-result',
          callId: 'cv-int',
          call: { name: 'ui_compose', argsRaw },
          content: [],
          isError: true,
          error: { name: 'Interrupted', code: 'interrupted' },
        }}
      />,
    ]) {
      render(view)
      expect(host.querySelector('img')).toBeNull()
      expect(host.querySelector('audio')).toBeNull()
      expect(host.querySelector('video')).toBeNull()
      const frame = host.querySelector('iframe')!
      expect(frame).not.toBeNull()
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
      expect(frame.getAttribute('data-mode')).toBe('preview')
      const srcDoc = frame.getAttribute('srcdoc')!
      expect(srcDoc).not.toContain('id="ui-code"')
      expect(srcDoc).not.toContain('window.__ran=1')
      expect(srcDoc).not.toContain('https://esm.sh')
      expect(srcDoc).not.toContain('https://cdn.jsdelivr.net')
      expect(srcDoc).not.toContain('https://unpkg.com')
      if (view.key === 'int') {
        expect(host.querySelector('[data-pending="true"]')).toBeNull()
        expect(host.textContent).not.toContain(en['photo.pending'])
        expect(host.textContent).not.toContain(en['video.pending'])
        expect(host.textContent).not.toContain(en['audio.pending'])
        expect(host.textContent).toContain(en['photo.unavailable'])
      } else {
        expect(host.querySelector('[data-pending="true"]')).not.toBeNull()
      }
    }
  })

  it('WidgetView stays in preview with no ui-code and no public CDN during preparing, start, and TurnTail interrupted flows, then transitions cleanly on result', () => {
    const argsRaw = JSON.stringify(WIDGET_PAYLOAD)

    // start
    render(
      <WidgetView
        callId="wv-start"
        toolName="ui_render_widget"
        t={t}
        sendPrompt={noopSend}
        phase="start"
        block={{ phase: 'start', callId: 'wv-start', argsRaw }}
      />,
    )
    const startFrame = host.querySelector('iframe')!
    expect(host.querySelector('.diui-shell-status')?.textContent).toBe(en['widget.preview'])
    expect(startFrame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
    expect(startFrame.getAttribute('data-mode')).toBe('preview')
    const startDoc = startFrame.getAttribute('srcdoc')!
    expect(startDoc).not.toContain('id="ui-code"')
    expect(startDoc).not.toContain('window.__ran=1')
    expect(startDoc).not.toContain('markerFn')
    expect(startDoc).not.toContain('https://esm.sh')
    expect(startDoc).not.toContain('https://cdn.jsdelivr.net')
    expect(startDoc).not.toContain('https://unpkg.com')

    // result with Host-approved policy transitions the same iframe cleanly to final
    render(
      <WidgetView
        callId="wv-start"
        toolName="ui_render_widget"
        t={t}
        sendPrompt={noopSend}
        phase="result"
        block={{
          kind: 'tool-result',
          callId: 'wv-start',
          call: { name: 'ui_render_widget', argsRaw },
          content: [],
          isError: false,
          meta: {
            ok: true,
            policy: {
              cdn: ['https://cdn.approved.example'],
              allowNetwork: false,
              maxHeight: 2400,
              sendPromptMaxChars: 4000,
              openLinkOrigins: [],
              allowMedia: false,
              mediaOrigins: [],
            },
          },
        }}
      />,
    )
    const finalFrame = host.querySelector('iframe')!
    expect(finalFrame).toBe(startFrame)
    expect(finalFrame.getAttribute('data-mode')).toBe('final')
    const finalDoc = finalFrame.getAttribute('srcdoc')!
    expect(finalDoc).toContain('id="ui-code"')
    expect(finalDoc).toContain('window.__ran=1')
    expect(finalDoc).toContain('https://cdn.approved.example')
    expect(finalDoc).not.toContain('https://esm.sh')

    // TurnTail interrupted flow with complete argsRaw must NOT run final mode or leak CDN
    const now = Date.now()
    stashInterrupted('s-int', {
      callId: 'wv-tail-int',
      toolName: 'ui_render_widget',
      argsRaw,
      at: now,
    })
    const owner = {
      seq: 1,
      turn: { start: { time: now - 1000 }, end: { seq: 1, time: now + 100 }, data: { get: () => ({ results: [] }) } },
    }
    render(<TurnTail {...owner} t={t} sendPrompt={noopSend} sessionId="s-int" />)
    const tailFrame = host.querySelector('iframe')!
    expect(tailFrame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
    expect(tailFrame.getAttribute('data-mode')).toBe('preview')
    const tailDoc = tailFrame.getAttribute('srcdoc')!
    expect(tailDoc).not.toContain('id="ui-code"')
    expect(tailDoc).not.toContain('window.__ran=1')
    expect(tailDoc).not.toContain('https://esm.sh')
  })

  it('PatchView fails closed with static fallbacks (no pending shimmer) when result meta lacks policy', () => {
    const patchTree = {
      root: 'stack',
      components: [
        { id: 'stack', type: 'Stack', children: ['img1', 'aud1', 'vid1', 'diag1'] },
        { id: 'img1', type: 'Image', props: { src: 'https://disallowed.invalid/marker.png', alt: 'Marker photo' } },
        { id: 'aud1', type: 'Audio', props: { src: 'https://disallowed.invalid/marker.mp3', title: 'Marker audio' } },
        { id: 'vid1', type: 'Video', props: { src: 'https://disallowed.invalid/marker.mp4', title: 'Marker video' } },
        { id: 'diag1', type: 'Mermaid', props: { code: 'graph LR; A-->B;' } },
      ],
    }
    render(
      <PatchView
        callId="pv-1"
        toolName="ui_patch"
        t={t}
        sendPrompt={noopSend}
        phase="result"
        block={{
          kind: 'tool-result',
          callId: 'pv-1',
          call: { name: 'ui_patch', argsRaw: '{}' },
          content: [],
          isError: false,
          meta: {
            ok: true,
            ui: { uiId: 'u1', version: 2, root: patchTree.root, components: patchTree.components },
          },
        }}
      />,
    )
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('audio')).toBeNull()
    expect(host.querySelector('video')).toBeNull()
    expect(host.querySelector('iframe')).toBeNull()
    expect(host.querySelector('[data-pending="true"]')).toBeNull()
    expect(host.querySelector('[data-resource-status="pending"]')).toBeNull()
    expect(host.querySelector('[data-resource-status="static-fallback"]')).not.toBeNull()
    expect(host.textContent).not.toContain(en['photo.pending'])
    expect(host.textContent).not.toContain(en['video.pending'])
    expect(host.textContent).not.toContain(en['audio.pending'])
    expect(host.textContent).not.toContain(en['lib.pending'])
    expect(host.textContent).toContain(en['photo.unavailable'])
    expect(host.textContent).toContain(en['video.unavailable'])
    expect(host.textContent).toContain(en['audio.unavailable'])
  })

  it('shows calm pending preview placeholders, reserves image height (including < 120px), and blocks start-phase sendPrompt/LibFrame', async () => {
    const send = vi.fn(async () => {})
    const richTree = {
      root: 'stack',
      components: [
        { id: 'stack', type: 'Stack', children: ['img1', 'imgSmall', 'vid1', 'aud1', 'diag1', 'btn1'] },
        { id: 'img1', type: 'Image', props: { src: 'https://cdn.approved.example/hero.png', alt: 'Hero diagram', height: 220 } },
        { id: 'imgSmall', type: 'Image', props: { src: 'https://cdn.approved.example/thumb.png', alt: 'Small thumb', height: 80 } },
        { id: 'vid1', type: 'Video', props: { src: 'https://cdn.approved.example/demo.mp4', title: 'Demo clip' } },
        { id: 'aud1', type: 'Audio', props: { src: 'https://cdn.approved.example/voice.mp3', title: 'Voice note' } },
        { id: 'diag1', type: 'Mermaid', props: { code: 'graph LR; A-->B;' } },
        { id: 'btn1', type: 'Button', props: { label: 'Send early', prompt: 'x'.repeat(500) } },
      ],
    }
    const argsRaw = JSON.stringify(richTree)
    render(
      <RenderView
        callId="rv-ux"
        toolName="ui_render"
        t={t}
        sendPrompt={send}
        phase="start"
        block={{ phase: 'start', callId: 'rv-ux', argsRaw }}
      />,
    )
    // Fail-closed: still zero remote media or library iframe mounted before result
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('video')).toBeNull()
    expect(host.querySelector('audio')).toBeNull()
    expect(host.querySelector('iframe')).toBeNull()

    // Calm pending placeholders with reserved image height (including < 120px minHeight: 0)
    const photoFallbacks = [...host.querySelectorAll('.diui-photo-fallback')] as HTMLElement[]
    expect(photoFallbacks).toHaveLength(2)
    expect(photoFallbacks[0]!.getAttribute('data-pending')).toBe('true')
    expect(photoFallbacks[0]!.style.height).toBe('220px')
    expect(photoFallbacks[0]!.style.minHeight).toBe('0')
    expect(photoFallbacks[0]!.textContent).toContain(en['photo.pending'])
    expect(photoFallbacks[0]!.textContent).not.toContain(en['photo.offline'])

    expect(photoFallbacks[1]!.getAttribute('data-pending')).toBe('true')
    expect(photoFallbacks[1]!.style.height).toBe('80px')
    expect(photoFallbacks[1]!.style.minHeight).toBe('0')

    const videoFallback = host.querySelector('.diui-video-fallback') as HTMLElement
    expect(videoFallback.getAttribute('data-pending')).toBe('true')
    expect(videoFallback.textContent).toContain(en['video.pending'])
    expect(videoFallback.textContent).not.toContain(en['video.offline'])

    const audioFallback = host.querySelector('.diui-audio-fallback') as HTMLElement
    expect(audioFallback.getAttribute('data-pending')).toBe('true')
    expect(audioFallback.textContent).toContain(en['audio.pending'])
    expect(audioFallback.textContent).not.toContain(en['audio.offline'])

    // RenderView in phase="start" is unsettled: Mermaid renders calm <pre> preview (not LibFrame)
    const srcPreview = host.querySelector('pre.diui-src-preview') as HTMLElement
    expect(srcPreview).not.toBeNull()
    expect(srcPreview.textContent).toBe('graph LR; A-->B;')
    expect(host.textContent).not.toContain('Static fallback: no rendering library allowed.')

    // Button click during phase="start" must not trigger sendPrompt before Host policy arrives
    const button = [...host.querySelectorAll('button')].find(b => b.textContent === 'Send early') as HTMLButtonElement
    expect(button).not.toBeNull()
    await act(async () => { button.click() })
    expect(send).not.toHaveBeenCalled()

    // Direct LibFrame distinguishes PENDING_POLICY vs CLOSED_POLICY
    render(
      <LibFrame
        kind="mermaid"
        source="graph LR; A-->B;"
        surfaceId="lib-pending"
        policy={PENDING_POLICY}
        title="Diagram"
        pendingText={en['lib.pending']}
      />,
    )
    expect(host.querySelector('[data-resource-status="pending"]')?.textContent).toContain(en['lib.pending'])

    render(
      <LibFrame
        kind="mermaid"
        source="graph LR; A-->B;"
        surfaceId="lib-closed"
        policy={CLOSED_POLICY}
        title="Diagram"
        pendingText={en['lib.pending']}
      />,
    )
    expect(host.querySelector('[data-resource-status="pending"]')).toBeNull()
    expect(host.querySelector('[data-resource-status="static-fallback"]')).not.toBeNull()
    expect(host.textContent).not.toContain(en['lib.pending'])
  })
})
