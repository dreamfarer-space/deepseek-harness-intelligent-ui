import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export type BlueprintKind = 'render' | 'compose' | 'widget'

export interface BlueprintFrameProps {
  kind: BlueprintKind
  /** True while streaming / assembling; false when settled or stopped. */
  active: boolean
  /** Optional rotating status lines (e.g. widget placeholderMessages). */
  messages?: readonly string[]
  /** Fallback status line when `messages` is empty. */
  fallback?: string
  /** Optional reserved height (px, capped at 480) for stage-like blueprints. */
  height?: number
  /** Accessible status label displayed during progressive streaming of `children`. */
  label?: string
  /** Progressive content; when absent and `active`, renders a structured wireframe. */
  children?: ReactNode
}

/**
 * Lightweight streaming placeholder & layout-stabilizing frame (`BlueprintFrame`).
 *
 * - Before content arrives (`!children && active`): renders a calm, kind-specific
 *   wireframe blueprint (`render` / `compose` / `widget`) with rotating status copy.
 * - While partial content streams (`children && active`): locks a monotonic
 *   `minHeight` so height never shrinks or jitters mid-stream (`streamingCls < 0.05`)
 *   and renders a low-noise progress bar at the bottom.
 * - Once settled or stopped (`!active`): releases the height lock and stays mounted
 *   as a transparent pass-through wrapper so interactive children never remount.
 */
export function BlueprintFrame(props: BlueprintFrameProps) {
  const { kind, active, fallback, height, label, children } = props
  const lines = props.messages?.length ? props.messages : fallback ? [fallback] : []
  const [idx, setIdx] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const peakRef = useRef(0)
  const [lockedHeight, setLockedHeight] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (!active || lines.length < 2) return
    const timer = setInterval(() => setIdx(n => n + 1), 1800)
    return () => clearInterval(timer)
  }, [active, lines.length])

  // Monotonic height lock while streaming to prevent height-shrink CLS jitters.
  useLayoutEffect(() => {
    if (!active) {
      peakRef.current = 0
      setLockedHeight(undefined)
      return
    }
    const el = boxRef.current
    if (!el) return
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (h > peakRef.current) {
        peakRef.current = h
        setLockedHeight(h)
      }
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const obs = new ResizeObserver(measure)
    obs.observe(el)
    return () => obs.disconnect()
  }, [active, children !== undefined])

  const reserved = active && height ? Math.min(height, 480) : undefined
  const minHeight = active ? (lockedHeight && reserved ? Math.max(lockedHeight, reserved) : (lockedHeight ?? reserved)) : undefined

  if (children === undefined || children === null) {
    if (!active) return null
    const text = lines.length ? lines[idx % lines.length] : label
    return (
      <div
        ref={boxRef}
        className="diui-blueprint"
        data-blueprint="skeleton"
        data-kind={kind}
        role="status"
        aria-live="polite"
        aria-busy="true"
        style={minHeight ? { minHeight } : undefined}
      >
        <div className="diui-blueprint-wire" aria-hidden="true">
          {kind === 'compose'
            ? (
                <>
                  <span className="diui-blueprint-line diui-shimmer" style={{ width: '42%' }} />
                  <span className="diui-blueprint-line diui-shimmer" style={{ width: '100%' }} />
                  <span className="diui-blueprint-line diui-shimmer" style={{ width: '82%' }} />
                  <span className="diui-blueprint-block diui-shimmer" />
                </>
              )
            : kind === 'widget'
              ? <span className="diui-blueprint-stage diui-shimmer" />
              : (
                  <>
                    <div className="diui-blueprint-row">
                      <span className="diui-blueprint-card diui-shimmer" />
                      <span className="diui-blueprint-card diui-shimmer" />
                    </div>
                    <span className="diui-blueprint-block diui-shimmer" />
                  </>
                )}
        </div>
        {text && <div className="diui-blueprint-text">{text}</div>}
      </div>
    )
  }

  return (
    <div
      ref={boxRef}
      className="diui-blueprint"
      data-blueprint={active ? 'streaming' : 'settled'}
      data-kind={kind}
      style={minHeight ? { minHeight } : undefined}
    >
      {children}
      {active && (
        <div className="diui-blueprint-bar" role="status" aria-live="polite">
          <span className="diui-blueprint-track" aria-hidden="true" />
          {(label || fallback) && <span className="diui-blueprint-text">{label || fallback}</span>}
        </div>
      )}
    </div>
  )
}

/** Inline slot placeholder for a child node that has not arrived yet during streaming. */
export function BlueprintSlot(props: { id: string; label: string }) {
  return (
    <div
      className="diui-blueprint-slot diui-shimmer"
      role="status"
      aria-label={props.label}
      data-blueprint-slot={props.id}
    />
  )
}
