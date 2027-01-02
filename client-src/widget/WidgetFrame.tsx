import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { contextOf, type ControlledEnv, type ActionRequest } from '../controlled.ts'
import { BridgeError, BridgeGuard, readFrameMessage } from '../bridge.ts'
import { en } from '../locales.ts'
import type { WidgetPolicy } from '../policy.ts'
import { getUiState, onResetUiStateMemory, setUiState } from '../state.ts'
import { onThemeChange, readTheme } from '../theme.ts'
import type { Translate } from '../types/dsh.ts'
import { buildFrameDocument, codePayload, schemeOf, themeCss } from './frame.ts'
import { processPartialHtml } from './partial-html.ts'

const fallbackT: Translate = (key, vars) => {
  let text: string = en[key]
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, () => String(v))
  return text
}

const WIDGET_HEIGHT_KEY = 'widget:height'
const WIDGET_STATE_KEY = 'widget:state'

/** Last known height per (sessionId, callId), so a re-mounted frame opens at its previous size. */
const heights = new Map<string, number>()

function heightKey(sessionId: string | undefined, callId: string): string {
  return `${sessionId ?? ''}\0${callId}`
}

onResetUiStateMemory(() => {
  heights.clear()
})

function token(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export interface WidgetFrameProps extends ControlledEnv {
  /** State/height key; one per rendered surface. */
  callId: string
  mode: 'preview' | 'final'
  css: string
  html: string
  jsFunctions?: string
  jsExpressions?: readonly string[]
  resourceLibraries?: readonly string[]
  initialHeight?: number
  policy: WidgetPolicy
  title: string
  /** Shown instead of the frame after the widget navigates out of its sandbox. */
  strayedMessage?: string
  sendPrompt: (text: string) => Promise<void>
  /** Persist control values / UI.state / height for this callId (default true). */
  persist?: boolean
  /** Bump to rebuild the frame from scratch (manual reload after script errors). */
  generation?: number
  t?: Translate
  onSending?: (sending: boolean) => void
  onSent?: (ok: boolean, reason?: string) => void
  onErrors?: (errors: readonly string[]) => void
}

/**
 * One sandboxed widget iframe. A frame first opened in `preview` mode holds
 * css + bootstrap, receives streamed body html through a MessagePort, and is
 * finalized in place when `mode` turns `final` (html + code are posted, the
 * document is not rebuilt). A frame first opened in `final` mode (replay,
 * reload) gets the complete document at once.
 */
export function WidgetFrame(props: WidgetFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null)
  const persist = props.persist !== false && !props.controlled
  const theme = useRef(readTheme())
  const [height, setHeight] = useState(() => heights.get(heightKey(props.sessionId, props.callId))
    ?? (persist ? getUiState<number>(props.callId, WIDGET_HEIGHT_KEY, props.sessionId) : undefined)
    ?? clampHeight(props.initialHeight ?? 160, props.policy.maxHeight))
  const [action, setAction] = useState<{ id: number; request: ActionRequest } | undefined>(undefined)
  const pendingAction = useRef(false)
  const actionFlight = useRef(false)
  const actionEpoch = useRef(0)
  const [actionStatus, setActionStatus] = useState('')
  const [promptReq, setPromptReq] = useState<{ id: number; text: string; source: MessagePort } | undefined>(undefined)
  const [promptSending, setPromptSending] = useState(false)
  const pendingPrompt = useRef(false)
  const promptFlight = useRef(false)
  const promptEpoch = useRef(0)
  const promptBarRef = useRef<HTMLDivElement>(null)
  const promptReturnFocus = useRef<HTMLElement | null>(null)
  const promptTextId = useId()
  const tr = props.t ?? fallbackT
  /** The widget navigated its frame away; the card must say so. */
  const [strayedNotice, setStrayedNotice] = useState(false)
  const ready = useRef(false)
  /** Whether the frame has received (or was built with) the final code. */
  const finalized = useRef(false)
  const errors = useRef<string[]>([])
  /** The document-bound channel; never send host data to the WindowProxy. */
  const port = useRef<MessagePort | null>(null)
  const strayed = useRef(false)
  const watched = useRef<HTMLIFrameElement | null>(null)
  /** Whether the mount load of the current document has been seen. */
  const ownLoad = useRef(false)
  // Policies arrive as fresh objects (pending while running, result meta once
  // settled); key by value so an equal policy never rebuilds the document.
  const resourceKey = JSON.stringify(props.resourceLibraries)
  const policyKey = JSON.stringify(props.policy)
  const policy = useMemo(() => props.policy, [policyKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // A reload must change srcdoc even when its visible content is identical.
  // The fresh credential also rejects messages queued by the previous document.
  const tok = useMemo(token, [props.css, policy, props.generation, resourceKey])
  const guard = useMemo(() => new BridgeGuard({ policy }), [policy])
  const live = useRef(props)
  live.current = props

  // Built once per frame lifetime: later html/code/theme changes travel by
  // the MessagePort so widget state survives. Only a different css or policy, or
  // an explicit reload (generation), rebuilds the document.
  const srcDoc = useMemo(() => {
    const p = live.current
    return buildFrameDocument({
      resourceLibraries: p.resourceLibraries,
      token: tok,
      mode: p.mode,
      css: p.css,
      html: p.mode === 'final' ? p.html : '',
      jsFunctions: p.jsFunctions,
      jsExpressions: p.jsExpressions,
      theme: theme.current,
      policy,
      state: p.mode === 'final' && persist ? getUiState(p.callId, WIDGET_STATE_KEY, p.sessionId) : undefined,
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tok, props.css, policy, props.generation, resourceKey])

  // React reuses the iframe when srcDoc changes. Reset during commit, before
  // its new load task, and revoke the old port and pending action authority.
  useLayoutEffect(() => {
    strayed.current = false
    ownLoad.current = false
    ready.current = false
    finalized.current = live.current.mode === 'final'
    errors.current = []
    pendingAction.current = false
    actionFlight.current = false
    actionEpoch.current++
    setAction(undefined)
    setActionStatus('')
    pendingPrompt.current = false
    promptFlight.current = false
    promptEpoch.current++
    promptReturnFocus.current = null
    setPromptReq(undefined)
    setPromptSending(false)
    setStrayedNotice(false)
    return () => {
      port.current?.close()
      port.current = null
      ready.current = false
      actionEpoch.current++
      promptEpoch.current++
    }
  }, [srcDoc])

  const post = (msg: Record<string, unknown>, target = port.current) => {
    if (strayed.current || !target || target !== port.current) return
    target.postMessage({ ...msg, __diui: tok })
  }

  const finalize = () => {
    const p = live.current
    if (finalized.current || !ready.current || p.mode !== 'final') return
    finalized.current = true
    post({ type: 'final', html: p.html, code: codePayload({ jsFunctions: p.jsFunctions, jsExpressions: p.jsExpressions, state: persist ? getUiState(p.callId, WIDGET_STATE_KEY, p.sessionId) : undefined }) })
  }

  const syncTheme = () => {
    if (!port.current || strayed.current) return
    const next = readTheme(document, ref.current)
    // DSH mutates <html>/<body> attributes for many reasons; only real token changes are sent.
    if (JSON.stringify(next) === JSON.stringify(theme.current)) return
    theme.current = next
    post({ type: 'theme', css: themeCss(next), scheme: schemeOf(next) })
  }

  useEffect(() => {
    syncTheme()
    return onThemeChange(syncTheme, document, ref.current)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tok, strayedNotice])

  // A later load removes the foreign UI. This is only a visual containment
  // signal: an attacker can delay load with an unfinished subresource. Host
  // data travels exclusively on the original document's MessagePort, so a
  // delayed load cannot make the replacement document receive it.
  // The callback ref follows element replacement; the layout effect above
  // handles srcdoc rebuilds on the same element.
  const contain = () => {
    if (strayed.current) return
    strayed.current = true
    port.current?.close()
    port.current = null
    actionEpoch.current++
    promptEpoch.current++
    ready.current = false
    finalized.current = false
    errors.current = []
    setStrayedNotice(true)
    setAction(undefined)
    pendingAction.current = false
    actionFlight.current = false
    setPromptReq(undefined)
    setPromptSending(false)
    pendingPrompt.current = false
    promptFlight.current = false
    promptReturnFocus.current = null
    live.current.onErrors?.([])
  }

  const onFrameLoad = () => {
    if (strayed.current) return
    if (!ownLoad.current) { ownLoad.current = true; return }
    contain()
  }
  const onFrameLoadRef = useRef(onFrameLoad)
  onFrameLoadRef.current = onFrameLoad
  const stableLoad = useCallback(() => onFrameLoadRef.current(), [])
  const attachFrame = useCallback((frame: HTMLIFrameElement | null) => {
    if (watched.current) watched.current.removeEventListener('load', stableLoad)
    watched.current = frame
    ref.current = frame
    if (!frame) return
    // A fresh element means a fresh document lifecycle.
    strayed.current = false
    ownLoad.current = false
    frame.addEventListener('load', stableLoad)
  }, [stableLoad])

  // Stream preview html; switch to the final widget in place.
  useEffect(() => {
    if (props.mode === 'preview') {
      if (ready.current && !finalized.current) post({ type: 'html', html: processPartialHtml(props.html) })
    } else {
      finalize()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.html, props.mode])

  useLayoutEffect(() => {
    const onPortMessage = (ev: MessageEvent, source: MessagePort) => {
      if (strayed.current || source !== port.current) return
      const msg = readFrameMessage(ev.data, tok)
      if (!msg) return
      const p = live.current
      switch (msg.type) {
        case 'ready':
          ready.current = true
          syncTheme()
          if (!msg.final) {
            if (p.mode === 'preview') post({ type: 'html', html: processPartialHtml(p.html) })
            else finalize()
          }
          break
        case 'resize': {
          const h = clampHeight(msg.height, p.policy.maxHeight)
          heights.set(heightKey(p.sessionId, p.callId), h)
          if (persist && finalized.current) setUiState(p.callId, WIDGET_HEIGHT_KEY, h, { sessionId: p.sessionId })
          setHeight(h)
          break
        }
        case 'state':
          if (persist && finalized.current) setUiState(p.callId, WIDGET_STATE_KEY, msg.state, { sessionId: p.sessionId })
          break
        case 'error':
          if (finalized.current) {
            errors.current = [...errors.current, `${msg.kind}: ${msg.message}`].slice(-20)
            p.onErrors?.(errors.current)
          }
          break
        case 'rpc':
          void handleRpc(msg.id, msg.method, msg.params, source)
          break
      }
    }
    const handleRpc = async (id: number, method: string, params: Record<string, unknown>, source: MessagePort) => {
      const reply = (msg: Record<string, unknown>) => post(msg, source)
      const p = live.current
      try {
        if (!finalized.current || p.mode !== 'final') throw new BridgeError('unavailable', 'the widget is still generating')
        if (method === 'sendPrompt') {
          if (pendingPrompt.current) throw new BridgeError('unavailable', 'A prompt is already awaiting confirmation')
          const text = guard.admitPrompt(params.text)
          pendingPrompt.current = true
          setPromptReq({ id, text, source })
          // Generated code never receives authority to send. A native host control below does.
        } else if (method === 'readData') {
          if (!p.controlled) throw new Error('Data binding unavailable')
          const entry = p.controlled.readData(contextOf(p), params.dataRef)
          reply({ type: 'rpc-result', id, ok: true, value: entry.value })
        } else if (method === 'invokeAction') {
          if (!p.controlled) throw new Error('Actions unavailable')
          if (pendingAction.current) throw new Error('An action is already awaiting confirmation')
          const request = p.controlled.prepareAction(contextOf(p), params)
          pendingAction.current = true
          setAction({ id, request }); setActionStatus('')
          // Generated code never receives authority to execute. A native host control below does.
        } else if (method === 'openLink') {
          const url = guard.admitLink(params.url)
          window.open(url, '_blank', 'noopener,noreferrer')
          reply({ type: 'rpc-result', id, ok: true, value: { opened: true } })
        } else {
          throw new BridgeError('unavailable', `unknown bridge method ${method}`)
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        if (method === 'sendPrompt') p.onSent?.(false, reason)
        reply({ type: 'rpc-result', id, ok: false, error: reason })
      }
    }
    // The bootstrap transfers a port before any generated code runs. Never
    // transfer a host-created port back through a potentially navigated window.
    const onConnect = (ev: MessageEvent) => {
      const frame = ref.current
      if (!frame || ev.source !== frame.contentWindow || strayed.current) return
      if (ev.data?.type !== 'connect' || ev.data.__diui !== tok || ev.ports.length !== 1) return
      const incoming = ev.ports[0]!
      if (port.current) { incoming.close(); return }
      port.current = incoming
      incoming.onmessage = ev => onPortMessage(ev, incoming)
      incoming.start()
      syncTheme()
    }
    window.addEventListener('message', onConnect)
    return () => {
      window.removeEventListener('message', onConnect)
      port.current?.close()
      port.current = null
    }
  // Layout registration precedes srcdoc's first script/connection task.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tok, guard])

  const finishAction = async (event: Event, accepted: boolean) => {
    if (!action || !pendingAction.current || actionFlight.current) return
    actionFlight.current = true
    const epoch = actionEpoch.current
    setActionStatus('Loading…')
    try {
      if (!accepted) throw new Error('Action cancelled')
      const p = live.current
      if (!p.controlled) throw new Error('Actions unavailable')
      const value = await p.controlled.invokeAction(contextOf(p), action.request, event)
      if (actionEpoch.current !== epoch) return
      post({ type: 'rpc-result', id: action.id, ok: true, value })
      setActionStatus('Success')
    } catch (err) {
      if (actionEpoch.current !== epoch) return
      const reason = err instanceof Error ? err.message : String(err)
      post({ type: 'rpc-result', id: action.id, ok: false, error: reason }); setActionStatus('Error: ' + reason)
    } finally {
      // A rebuilt document may already have staged its own request; leave it.
      if (actionEpoch.current === epoch) { pendingAction.current = false; actionFlight.current = false; setAction(undefined) }
    }
  }
  useEffect(() => {
    const bar = promptBarRef.current
    if (!promptReq || !bar) return
    const active = document.activeElement
    const fromWidget = active === ref.current || bar.contains(active)
    if (fromWidget) {
      promptReturnFocus.current = active instanceof HTMLElement ? active : ref.current
      bar.focus({ preventScroll: true })
      const rect = bar.getBoundingClientRect()
      const vh = window.innerHeight || document.documentElement.clientHeight
      if (vh > 0 && (rect.top < 0 || rect.bottom > vh) && typeof bar.scrollIntoView === 'function') {
        const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
        bar.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' })
      }
    } else {
      promptReturnFocus.current = null
    }
  }, [promptReq])

  const finishPrompt = async (event: Event, accepted: boolean) => {
    if (!promptReq || !pendingPrompt.current || promptFlight.current) return
    promptFlight.current = true
    const epoch = promptEpoch.current
    const { id, text, source } = promptReq
    const p = live.current
    const hadBarFocus = !!promptBarRef.current?.contains(document.activeElement)
    try {
      if (!accepted) throw new Error('Prompt cancelled')
      if (event.isTrusted !== true) throw new Error('Explicit trusted user click required')
      setPromptSending(true)
      p.onSending?.(true)
      try { await p.sendPrompt(text) } finally { p.onSending?.(false) }
      if (promptEpoch.current !== epoch) return
      p.onSent?.(true)
      post({ type: 'rpc-result', id, ok: true, value: { accepted: true } }, source)
    } catch (err) {
      if (promptEpoch.current !== epoch) return
      const reason = err instanceof Error ? err.message : String(err)
      if (accepted) p.onSent?.(false, reason)
      post({ type: 'rpc-result', id, ok: false, error: reason }, source)
    } finally {
      // A rebuilt document may already have staged its own request; leave it.
      if (promptEpoch.current === epoch) {
        const restore = promptReturnFocus.current
        promptReturnFocus.current = null
        const activeNow = document.activeElement
        const stillInBar = !!promptBarRef.current?.contains(activeNow)
        const droppedFromDisabled = hadBarFocus && (!activeNow || activeNow === document.body)
        if (restore && restore.isConnected && (stillInBar || droppedFromDisabled)) {
          restore.focus({ preventScroll: true })
        }
        pendingPrompt.current = false; promptFlight.current = false; setPromptSending(false); setPromptReq(undefined)
      }
    }
  }
  return (<>
    {action && pendingAction.current && <div className="diui-card" role="group" aria-label="Requested action">
      <strong>{action.request.actionId}</strong><pre className="diui-code">{JSON.stringify(action.request.args, null, 2)}</pre>
      <button type="button" className="diui-button" onClick={e => { void finishAction(e.nativeEvent, true) }}>Run action</button>
      <button type="button" className="diui-button" onClick={e => { void finishAction(e.nativeEvent, false) }}>Cancel</button>
    </div>}
    {actionStatus && <span role="status">{actionStatus}</span>}
    {strayedNotice
      // Unmounting the element destroys the foreign document too, so nothing
      // keeps running or receiving in place of the widget.
      ? <div className="diui-card" role="alert" data-widget-strayed="true">{props.strayedMessage ?? 'The widget navigated to another page and was removed'}</div>
      : <iframe
        ref={attachFrame}
        className="diui-frame"
        title={props.title}
        sandbox="allow-scripts allow-forms"
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        style={{ height }}
        data-mode={props.mode}
      />}
    <span className="diui-sr-only" role="status" aria-live="polite" aria-atomic="true">
      {promptReq && pendingPrompt.current
        ? (promptSending ? tr('bridge.sending') : tr('bridge.promptPending', { text: promptReq.text }))
        : ''}
    </span>
    {promptReq && pendingPrompt.current && (
      <div
        ref={promptBarRef}
        className="diui-prompt-bar"
        role="region"
        aria-label={tr('bridge.confirmPrompt')}
        aria-describedby={promptTextId}
        tabIndex={-1}
        onKeyDown={e => {
          if (e.key === 'Escape' && !promptSending) {
            e.preventDefault()
            void finishPrompt(e.nativeEvent, false)
          }
        }}
      >
        <div className="diui-prompt-body">
          <span className="diui-prompt-label" aria-hidden="true">↳ {tr('bridge.send')}</span>
          <span id={promptTextId} className="diui-prompt-text" data-prompt-text="">{promptReq.text}</span>
        </div>
        <div className="diui-prompt-actions">
          <button
            type="button"
            className="diui-button"
            data-variant="primary"
            disabled={promptSending}
            aria-busy={promptSending || undefined}
            onClick={e => { void finishPrompt(e.nativeEvent, true) }}
          >
            {promptSending ? tr('bridge.sending') : tr('bridge.send')}
          </button>
          <button
            type="button"
            className="diui-button diui-prompt-cancel"
            disabled={promptSending}
            onClick={e => { void finishPrompt(e.nativeEvent, false) }}
          >
            {tr('bridge.cancel')}
          </button>
        </div>
      </div>
    )}
  </>)
}

function clampHeight(h: number, max: number): number {
  return Math.max(50, Math.min(max, Math.round(h)))
}
