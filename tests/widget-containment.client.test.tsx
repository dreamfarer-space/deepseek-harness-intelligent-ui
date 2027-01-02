import { JSDOM } from 'jsdom'
import { buildFrameDocument } from '../client-src/widget/frame.ts'
import { channelFor, connectFrame, frameToken, fromFrame } from './fixtures/widget-channel.ts'
// @vitest-environment jsdom
// Containment of a widget that navigates its own frame (#19).
//
// jsdom drives the component's transferred endpoint and load listener.
// Real document navigation and MessagePort teardown run in e2e:security.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WidgetFrame } from '../client-src/widget/WidgetFrame.tsx'
import { DEFAULT_POLICY } from '../client-src/policy.ts'
import { zh } from '../client-src/locales.ts'
import type { Translate } from '../client-src/types/dsh.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let el: HTMLDivElement, root: Root
beforeEach(() => { localStorage.clear(); el = document.createElement('div'); document.body.append(el); root = createRoot(el) })
afterEach(() => { act(() => root.unmount()); el.remove(); document.body.removeAttribute('style') })

const frameOf = () => el.querySelector('iframe')
const strayedNotice = () => el.querySelector('[data-widget-strayed]')

/**
 * Let the frame's own mount `load` happen. jsdom (like Chrome) fires it once the
 * `srcdoc` document is ready; the component treats the first load as its own
 * and only a later one as "the widget navigated away".
 */
const settleMount = () => act(async () => { await new Promise(r => setTimeout(r, 5)) })
/** The `load` a browser fires when the widget navigated the frame away. */
const strayLoad = () => act(() => { frameOf()!.dispatchEvent(new Event('load')) })

function renderWidget(extra: Record<string, unknown> = {}) {
  act(() => root.render(
    <WidgetFrame callId="w" mode="final" title="Widget" policy={DEFAULT_POLICY} css="" html="<p>x</p>"
      sendPrompt={vi.fn(async () => {})} strayedMessage="left the sandbox" {...extra} />,
  ))
  return frameOf()!
}

describe('widget frame containment', () => {
  it('keeps streaming into the frame on the normal lifecycle', async () => {
    // Preview mode is the live-streaming path: the frame reports `ready` and the
    // host posts html into it. That is exactly what the guard must not disturb.
    renderWidget({ mode: 'preview' })
    const frame = frameOf()!
    await settleMount()
    expect(strayedNotice()).toBeNull()

    const spy = channelFor(frame).postMessage
    await act(async () => {
      fromFrame(frame, { type: 'ready', final: false })
    })
    expect(spy).toHaveBeenCalled()
    const [msg] = spy.mock.calls.at(-1)!
    expect(msg).toMatchObject({ type: 'html', __diui: frameToken(frame) })
    expect(frameOf()).toBe(frame)
    expect(frame.isConnected).toBe(true)
  })

  it('removes the frame and stops addressing it once the widget navigates away', async () => {
    const onErrors = vi.fn()
    renderWidget({ onErrors })
    const frame = frameOf()!
    await settleMount()
    expect(frameOf()).toBe(frame)

    strayLoad()

    expect(strayedNotice()).toBeTruthy()
    expect(strayedNotice()!.textContent).toContain('left the sandbox')
    // The foreign document is destroyed rather than left on screen under the
    // widget's title, and the host can no longer reach it.
    expect(el.querySelector('iframe')).toBeNull()
    expect(onErrors).toHaveBeenCalledWith([])
  })

  it('leaves no addressable frame for host data to reach', async () => {
    renderWidget()
    const frame = frameOf()!
    await settleMount()
    const spy = channelFor(frame).postMessage
    strayLoad()

    // Containment is enforced by removing the element: the foreign document is
    // destroyed, so even a message the host tries to send finds no window.
    // (`post` also refuses early for the window before React commits.)
    expect(frame.isConnected).toBe(false)
    expect(el.querySelector('iframe')).toBeNull()
    act(() => { document.body.style.setProperty('--dsw-alias-label-primary', '#123456') })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(spy).not.toHaveBeenCalled()
  })

  it('ignores further loads and keeps a single notice', async () => {
    renderWidget()
    await settleMount()
    strayLoad()
    expect(strayedNotice()).toBeTruthy()
    // The element is already unmounted; a repeated load must be inert.
    expect(() => { el.dispatchEvent(new Event('load')) }).not.toThrow()
    expect(el.querySelectorAll('[data-widget-strayed]')).toHaveLength(1)
  })

  it('rebuilds cleanly after an explicit reload (generation change)', async () => {
    renderWidget({ generation: 0 })
    await settleMount()
    strayLoad()
    expect(strayedNotice()).toBeTruthy()

    // A reload builds a brand-new document: the guard must re-arm for it.
    renderWidget({ generation: 1 })
    expect(strayedNotice()).toBeNull()
    expect(frameOf()).toBeInstanceOf(HTMLIFrameElement)

    await settleMount()
    expect(frameOf()).toBeInstanceOf(HTMLIFrameElement)
    expect(strayedNotice()).toBeNull()

    strayLoad()
    expect(strayedNotice()).toBeTruthy()
  })

  it('does not treat the pre-mount state as a stray navigation', () => {
    renderWidget()
    expect(frameOf()).toBeInstanceOf(HTMLIFrameElement)
    expect(strayedNotice()).toBeNull()
  })

  it('survives real streaming and theme sends through its bound port', async () => {
    renderWidget({ mode: 'preview' })
    const frame = frameOf()!
    await settleMount()
    const port = channelFor(frame)
    act(() => fromFrame(frame, { type: 'ready', final: false }))
    for (let i = 0; i < 5; i++) renderWidget({ mode: 'preview', html: `<p>chunk ${i}</p>` })
    expect(port.postMessage.mock.calls.filter(([m]) => m.type === 'html')).toHaveLength(6)
    expect(port.postMessage.mock.calls.at(-1)![0].html).toContain('chunk 4')
    expect(strayedNotice()).toBeNull()
    expect(frameOf()).toBe(frame)
  })

  it('accepts one handshake and refuses wrong source, wrong token and window RPCs', () => {
    renderWidget()
    const frame = frameOf()!
    const wrongSource = connectFrame(frame, frameToken(frame), window)
    const wrongToken = connectFrame(frame, 'wrong')
    expect(wrongSource.start).not.toHaveBeenCalled()
    expect(wrongToken.start).not.toHaveBeenCalled()
    const port = channelFor(frame)
    const duplicate = connectFrame(frame)
    expect(duplicate.close).toHaveBeenCalledOnce()
    act(() => window.dispatchEvent(new MessageEvent('message', {
      source: frame.contentWindow, data: { type: 'resize', __diui: frameToken(frame), height: 900 },
    })))
    expect(frame.style.height).not.toBe('900px')
    act(() => fromFrame(frame, { type: 'resize', height: 900 }))
    expect(frame.style.height).toBe('900px')
    expect(port.start).toHaveBeenCalledOnce()
  })

  it.each(['generation', 'policy'])('really replaces srcdoc on a %s-only rebuild and rejects stale ports', key => {
    renderWidget({ generation: 0 })
    const frame = frameOf()!, doc = frame.srcdoc, tok = frameToken(frame)
    const oldPort = channelFor(frame)
    renderWidget(key === 'generation' ? { generation: 1 } : { policy: { ...DEFAULT_POLICY, sendPromptMaxChars: 4001 } })
    expect(frameOf()).toBe(frame)
    expect(frame.srcdoc).not.toBe(doc)
    expect(frameToken(frame)).not.toBe(tok)
    expect(oldPort.close).toHaveBeenCalled()
    const fresh = channelFor(frame)
    act(() => oldPort.onmessage?.(new MessageEvent('message', { data: { type: 'resize', __diui: tok, height: 999 } })))
    expect(frame.style.height).not.toBe('999px')
    act(() => fromFrame(frame, { type: 'resize', height: 777 }))
    expect(frame.style.height).toBe('777px')
    expect(fresh.start).toHaveBeenCalledOnce()
  })

  const trustedClick = (btn: HTMLButtonElement) => {
    const propsKey = Object.keys(btn).find(k => k.startsWith('__reactProps$'))!
    ;(btn as unknown as Record<string, { onClick: (e: { nativeEvent: Event }) => void }>)[propsKey]!.onClick({
      nativeEvent: { isTrusted: true } as Event,
    })
  }

  const promptCard = () => el.querySelector('[aria-label="Confirm widget prompt"]')
  const promptButton = (label: 'Send' | 'Cancel') =>
    [...(promptCard()?.querySelectorAll('button') ?? [])].find(b => b.textContent === label) as HTMLButtonElement | undefined

  it('discards async RPC results after a rebuild and closes channels on unmount', async () => {
    let resolve!: () => void
    const sendPrompt = vi.fn(() => new Promise<void>(r => { resolve = r }))
    renderWidget({ generation: 0, sendPrompt })
    const frame = frameOf()!
    const old = channelFor(frame)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000)
    try {
      act(() => fromFrame(frame, { type: 'rpc', id: 1, method: 'sendPrompt', params: { text: 'hello' } }))
      expect(sendPrompt).not.toHaveBeenCalled()
      expect(promptCard()?.textContent).toContain('hello')
      act(() => trustedClick(promptButton('Send')!))
      expect(sendPrompt).toHaveBeenCalledOnce()
      renderWidget({ generation: 1, sendPrompt })
      const fresh = channelFor(frameOf()!)
      await act(async () => resolve())
      expect(old.postMessage).not.toHaveBeenCalled()
      expect(fresh.postMessage).not.toHaveBeenCalled()
      act(() => root.render(null))
      expect(fresh.close).toHaveBeenCalled()
    } finally { vi.restoreAllMocks() }
  })

  it('stages sendPrompt RPCs in a native confirmation bar below the iframe and requires a trusted Send click', async () => {
    const sendPrompt = vi.fn(async () => {})
    const onSent = vi.fn()
    renderWidget({ sendPrompt, onSent })
    const frame = frameOf()!
    const port = channelFor(frame)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000)
    try {
      // Staging normalizes text, renders below the iframe (no upward layout shift), and does not invoke host sendPrompt yet.
      act(() => fromFrame(frame, { type: 'rpc', id: 1, method: 'sendPrompt', params: { text: '  INERT_AUTO_PROMPT_MARKER  ' } }))
      expect(sendPrompt).not.toHaveBeenCalled()
      expect(promptCard()?.querySelector('[data-prompt-text]')?.textContent).toBe('INERT_AUTO_PROMPT_MARKER')
      expect(frame.compareDocumentPosition(promptCard()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      // Duplicate sendPrompt while one is pending is rejected without overwriting the bar.
      act(() => fromFrame(frame, { type: 'rpc', id: 2, method: 'sendPrompt', params: { text: 'second prompt' } }))
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 2, ok: false, error: expect.stringMatching(/already awaiting confirmation/i),
      }))
      expect(promptCard()?.querySelector('[data-prompt-text]')?.textContent).toBe('INERT_AUTO_PROMPT_MARKER')

      // Untrusted (synthetic) click on Send must not invoke host sendPrompt.
      await act(async () => { promptButton('Send')!.click() })
      expect(sendPrompt).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 1, ok: false, error: expect.stringMatching(/trusted user click/i),
      }))
      expect(promptCard()).toBeNull()

      // Advance past rate limit, stage again, and verify Cancel rejects the RPC without calling onSent(false).
      onSent.mockClear()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)
      act(() => fromFrame(frame, { type: 'rpc', id: 3, method: 'sendPrompt', params: { text: 'cancel me' } }))
      expect(promptCard()?.querySelector('[data-prompt-text]')?.textContent).toBe('cancel me')
      await act(async () => { promptButton('Cancel')!.click() })
      expect(sendPrompt).not.toHaveBeenCalled()
      expect(onSent).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 3, ok: false, error: 'Prompt cancelled',
      }))
      expect(promptCard()).toBeNull()

      // Advance past rate limit, stage again, and verify Escape cancels the pending prompt without calling onSent(false).
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8000)
      act(() => fromFrame(frame, { type: 'rpc', id: 4, method: 'sendPrompt', params: { text: 'escape me' } }))
      expect(promptCard()?.querySelector('[data-prompt-text]')?.textContent).toBe('escape me')
      await act(async () => { promptCard()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
      expect(sendPrompt).not.toHaveBeenCalled()
      expect(onSent).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 4, ok: false, error: 'Prompt cancelled',
      }))
      expect(promptCard()).toBeNull()

      // Advance past rate limit, stage again, and approve with a trusted click on Send.
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11000)
      act(() => fromFrame(frame, { type: 'rpc', id: 5, method: 'sendPrompt', params: { text: '  approved prompt  ' } }))
      await act(async () => { trustedClick(promptButton('Send')!) })
      expect(sendPrompt).toHaveBeenCalledExactlyOnceWith('approved prompt')
      expect(onSent).toHaveBeenCalledWith(true)
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 5, ok: true, value: { accepted: true },
      }))
      expect(promptCard()).toBeNull()
    } finally { vi.restoreAllMocks() }
  })

  it('clears pending sendPrompt confirmation on rebuild and stray navigation', async () => {
    const sendPrompt = vi.fn(async () => {})
    renderWidget({ generation: 0, sendPrompt })
    const frame = frameOf()!
    await settleMount()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000)
    try {
      act(() => fromFrame(frame, { type: 'rpc', id: 1, method: 'sendPrompt', params: { text: 'stale prompt' } }))
      expect(promptCard()).toBeTruthy()
      renderWidget({ generation: 1, sendPrompt })
      expect(promptCard()).toBeNull()

      // React reuses the iframe element on srcdoc rebuild; fire its own mount load first.
      strayLoad()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)
      act(() => fromFrame(frameOf()!, { type: 'rpc', id: 2, method: 'sendPrompt', params: { text: 'stray prompt' } }))
      expect(promptCard()).toBeTruthy()
      strayLoad()
      expect(promptCard()).toBeNull()
      expect(sendPrompt).not.toHaveBeenCalled()
    } finally { vi.restoreAllMocks() }
  })

  it('fast-fails widget Bridge.sendPrompt on mount, timers, and synthetic clicks inside the iframe bootstrap', async () => {
    const html = buildFrameDocument({ token: 'test', mode: 'final', css: '', html: '<button id="go">Go</button>', theme: {}, policy: DEFAULT_POLICY })
    const bootstrap = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]!).find(s => s.includes('window.UI'))!
    const dom = new JSDOM('<button id="go">Go</button>', { runScripts: 'outside-only', url: 'https://example.test' })
    try {
      const posted: unknown[] = []
      dom.window.ResizeObserver = class { observe() {} disconnect() {} } as any
      dom.window.MessageChannel = class {
        port1 = { postMessage(m: unknown) { posted.push(m) }, addEventListener() {}, start() {}, close() {} }
        port2 = {}
      } as any
      dom.window.eval(bootstrap)
      const bridge = (dom.window as any).Bridge
      await expect(bridge.sendPrompt({ text: 'on-mount' })).rejects.toThrow(/user click/)
      await new Promise<void>(resolve => dom.window.setTimeout(() => {
        void expect(bridge.sendPrompt({ text: 'INERT_AUTO_PROMPT_MARKER' })).rejects.toThrow(/user click/).then(() => resolve())
      }, 0))
      let result: Promise<unknown> | undefined
      dom.window.document.querySelector('button')!.addEventListener('click', () => {
        result = bridge.sendPrompt('synthetic-click')
      })
      dom.window.document.querySelector('button')!.click()
      await expect(result).rejects.toThrow(/user click/)
      expect(posted.filter((m: any) => m?.type === 'rpc' && m?.method === 'sendPrompt')).toHaveLength(0)
    } finally { dom.window.close() }
  })

  it('fast-fails widget Bridge.openLink on mount, timers, and synthetic clicks inside the iframe bootstrap', async () => {
    const html = buildFrameDocument({ token: 'test', mode: 'final', css: '', html: '<button id="go">Go</button>', theme: {}, policy: DEFAULT_POLICY })
    const bootstrap = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]!).find(s => s.includes('window.UI'))!
    const dom = new JSDOM('<button id="go">Go</button>', { runScripts: 'outside-only', url: 'https://example.test' })
    try {
      const posted: unknown[] = []
      let clickCapture: ((e: any) => void) | undefined
      const origAdd = dom.window.document.addEventListener.bind(dom.window.document)
      dom.window.document.addEventListener = ((type: string, listener: any, options?: any) => {
        if (type === 'click' && options === true && typeof listener === 'function') clickCapture = listener
        return origAdd(type, listener, options)
      }) as typeof dom.window.document.addEventListener
      dom.window.ResizeObserver = class { observe() {} disconnect() {} } as any
      dom.window.MessageChannel = class {
        port1 = { postMessage(m: unknown) { posted.push(m) }, addEventListener() {}, start() {}, close() {} }
        port2 = {}
      } as any
      dom.window.eval(bootstrap)
      const bridge = (dom.window as any).Bridge
      await expect(bridge.openLink({ url: 'https://example.com/on-mount' })).rejects.toThrow(/user click/)
      await new Promise<void>((resolve, reject) => dom.window.setTimeout(() => {
        void expect(bridge.openLink('https://example.com/timer')).rejects.toThrow(/user click/).then(() => resolve(), reject)
      }, 0))
      const button = dom.window.document.querySelector('button')!
      let result: Promise<unknown> | undefined
      button.addEventListener('click', () => {
        result = bridge.openLink('https://example.com/synthetic-click')
      })
      button.click()
      await expect(result).rejects.toThrow(/user click/)
      expect(posted.filter((m: any) => m?.type === 'rpc' && m?.method === 'openLink')).toHaveLength(0)

      // Trusted click dispatches the openLink RPC to the host port once, then consumes the click.
      expect(clickCapture).toBeTypeOf('function')
      clickCapture!({ isTrusted: true, eventPhase: 2 })
      void bridge.openLink('https://example.com/trusted-click')
      expect(posted.filter((m: any) => m?.type === 'rpc' && m?.method === 'openLink')).toEqual([
        expect.objectContaining({
          type: 'rpc',
          method: 'openLink',
          params: { url: 'https://example.com/trusted-click' },
        }),
      ])
      await expect(bridge.openLink('https://example.com/second-in-same-click')).rejects.toThrow(/user click/)
    } finally { dom.window.close() }
  })

  it('blocks burst credential-bearing and pre-arm openLink RPCs on mount and rate-limits rapid calls in WidgetFrame', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      renderWidget()
      const frame = frameOf()!
      const port = channelFor(frame)
      for (let i = 0; i < 5; i++) {
        act(() => fromFrame(frame, {
          type: 'rpc',
          id: i + 1,
          method: 'openLink',
          params: { url: `https://user:pass@example.invalid/marker-${i}` },
        }))
      }
      // Valid https URL during the arm window is also blocked.
      act(() => fromFrame(frame, {
        type: 'rpc',
        id: 6,
        method: 'openLink',
        params: { url: 'https://example.com/during-arm' },
      }))
      expect(openSpy).not.toHaveBeenCalled()
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 1, ok: false, error: expect.stringMatching(/credentials/i),
      }))
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 6, ok: false, error: expect.stringMatching(/user action/i),
      }))

      // After the arm window, a valid credential-free https link opens once, then rapid repeats are rate-limited.
      const baseNow = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(baseNow + 2000)
      act(() => fromFrame(frame, {
        type: 'rpc',
        id: 7,
        method: 'openLink',
        params: { url: 'https://example.com/ok-1' },
      }))
      act(() => fromFrame(frame, {
        type: 'rpc',
        id: 8,
        method: 'openLink',
        params: { url: 'https://example.com/ok-burst' },
      }))
      expect(openSpy).toHaveBeenCalledTimes(1)
      expect(openSpy).toHaveBeenCalledWith('https://example.com/ok-1', '_blank', 'noopener,noreferrer')
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 7, ok: true, value: { opened: true },
      }))
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'rpc-result', id: 8, ok: false, error: expect.stringMatching(/too often/i),
      }))
    } finally { vi.restoreAllMocks() }
  })

  it('localizes confirmation bar labels, announces via live region, manages focus safely, and scrolls into view when off-screen', async () => {
    const tZh: Translate = (key, vars) => {
      let text: string = zh[key]
      if (vars) for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v))
      return text
    }
    let resolveSend!: () => void
    const sendPrompt = vi.fn(() => new Promise<void>(r => { resolveSend = r }))
    renderWidget({ t: tZh, sendPrompt })
    const frame = frameOf()!
    const liveRegion = el.querySelector('.diui-sr-only[role="status"][aria-live="polite"]')!
    expect(liveRegion).toBeTruthy()
    expect(liveRegion.textContent).toBe('')

    // Simulate focus inside widget iframe before staging prompt
    frame.tabIndex = 0
    frame.focus()
    expect(document.activeElement).toBe(frame)

    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000)
    const origScroll = Element.prototype.scrollIntoView
    const scrollSpy = vi.fn()
    Element.prototype.scrollIntoView = scrollSpy
    const origRect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList.contains('diui-prompt-bar')) {
        return { top: 900, bottom: 960, left: 0, right: 400, width: 400, height: 60, x: 0, y: 900, toJSON() {} }
      }
      return origRect.call(this)
    }
    try {
      act(() => fromFrame(frame, { type: 'rpc', id: 1, method: 'sendPrompt', params: { text: '你好世界' } }))
      const bar = el.querySelector('.diui-prompt-bar') as HTMLDivElement
      expect(bar).toBeTruthy()
      expect(bar.getAttribute('aria-label')).toBe(zh['bridge.confirmPrompt'])
      const textEl = bar.querySelector('[data-prompt-text]')!
      expect(bar.getAttribute('aria-describedby')).toBe(textEl.id)
      const [sendBtn, cancelBtn] = [...bar.querySelectorAll('button')]
      expect(sendBtn!.textContent).toBe(zh['bridge.send'])
      expect(cancelBtn!.textContent).toBe(zh['bridge.cancel'])
      expect(liveRegion.textContent).toContain('你好世界')
      // Focus moves to the bar container, NOT the Send button (so Enter/Space cannot accidentally confirm)
      expect(document.activeElement).toBe(bar)
      expect(scrollSpy).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }))

      // Pressing Escape cancels and restores focus to the iframe
      await act(async () => { bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
      expect(el.querySelector('.diui-prompt-bar')).toBeNull()
      expect(document.activeElement).toBe(frame)
      expect(liveRegion.textContent).toBe('')

      // When focus is in an external input, staging must NOT steal focus or scroll the page
      const extInput = document.createElement('input')
      document.body.append(extInput)
      extInput.focus()
      scrollSpy.mockClear()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000)
      try {
        act(() => fromFrame(frame, { type: 'rpc', id: 2, method: 'sendPrompt', params: { text: 'second' } }))
        expect(document.activeElement).toBe(extInput)
        expect(scrollSpy).not.toHaveBeenCalled()
        const bar2 = el.querySelector('.diui-prompt-bar') as HTMLDivElement
        const sendBtn2 = bar2.querySelector('button[data-variant="primary"]') as HTMLButtonElement
        act(() => { trustedClick(sendBtn2) })
        expect(sendBtn2.textContent).toBe(zh['bridge.sending'])
        expect(liveRegion.textContent).toBe(zh['bridge.sending'])
        await act(async () => { resolveSend() })
      } finally {
        extInput.remove()
      }

      // When focus is on document.body (e.g. background RPC while user reads elsewhere), staging must NOT steal focus or scroll
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      expect(document.activeElement).toBe(document.body)
      scrollSpy.mockClear()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8000)
      act(() => fromFrame(frame, { type: 'rpc', id: 3, method: 'sendPrompt', params: { text: 'background' } }))
      expect(document.activeElement).toBe(document.body)
      expect(scrollSpy).not.toHaveBeenCalled()
      await act(async () => { (el.querySelector('.diui-prompt-cancel') as HTMLButtonElement).click() })

      // Restores focus to the iframe after Send even if disabling the Send button blurs focus to document.body in flight
      frame.focus()
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11000)
      act(() => fromFrame(frame, { type: 'rpc', id: 4, method: 'sendPrompt', params: { text: 'restore-after-send' } }))
      const bar4 = el.querySelector('.diui-prompt-bar') as HTMLDivElement
      const sendBtn4 = bar4.querySelector('button[data-variant="primary"]') as HTMLButtonElement
      sendBtn4.focus()
      expect(document.activeElement).toBe(sendBtn4)
      act(() => { trustedClick(sendBtn4) })
      // Real browsers drop focus to document.body when the active button becomes disabled
      const blurHelper = document.createElement('button')
      document.body.append(blurHelper)
      blurHelper.focus()
      blurHelper.remove()
      expect(document.activeElement).toBe(document.body)
      await act(async () => { resolveSend() })
      expect(document.activeElement).toBe(frame)
    } finally {
      Element.prototype.scrollIntoView = origScroll
      HTMLElement.prototype.getBoundingClientRect = origRect
      vi.restoreAllMocks()
    }
  })

  it('preserves literal $ replacement patterns in default live-region announcements', () => {
    renderWidget()
    const frame = frameOf()!
    const liveRegion = el.querySelector('.diui-sr-only[role="status"][aria-live="polite"]')!
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2000)
    try {
      act(() => fromFrame(frame, { type: 'rpc', id: 1, method: 'sendPrompt', params: { text: 'Total $$50 ($&)' } }))
      expect(liveRegion.textContent).toContain('Total $$50 ($&)')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('syncs scoped dark theme to iframe on connect and ready handshake', async () => {
    el.setAttribute('data-theme', 'dark')
    try {
      renderWidget()
      const frame = frameOf()!
      const port = channelFor(frame)
      expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
        type: 'theme',
        scheme: 'dark',
        css: expect.stringContaining('--ui-text:#f9fafb;'),
      }))
      act(() => fromFrame(frame, { type: 'ready', final: true }))
      expect(port.postMessage.mock.calls.filter(([m]) => m.type === 'theme')).toHaveLength(1)
    } finally {
      el.removeAttribute('data-theme')
    }
  })
})
