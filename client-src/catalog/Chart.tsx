import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactElement, type RefObject } from 'react'
import { computeTickStep, estimateTextWidth, SVG_LABEL_FONT_SIZE, truncateToWidth } from './svg-labels.ts'

/** Categorical palette readable on light and dark surfaces. */
export const PALETTE = ['#4d6bfe', '#22a06b', '#f2a33a', '#e5484d', '#8e6cef', '#12a5c4', '#e0569b', '#7fae2e', '#f07a2e', '#6b7a90', '#1aa89a', '#b25fe0']

export interface ChartSeries { name: string; values: readonly (number | null | undefined)[] }
export interface ChartProps {
  kind: 'bar' | 'hbar' | 'line' | 'area' | 'pie' | 'radar'
  labels: readonly (string | number | boolean | null)[]
  series: readonly ChartSeries[]
  title?: string
  unit?: string
  stacked?: boolean
  height?: number
  emptyText: string
}

/** Widest layout; narrower cards lay the chart out at their real width. */
const MAX_W = 640

/**
 * Lay a drawing out at its container's real width (clamped) so 12px axis text
 * stays 12px on a phone instead of shrinking with a fixed viewBox.
 */
export function useLayoutWidth(ref: RefObject<HTMLElement | null>, max = MAX_W, min = 280): number {
  const [w, setW] = useState(max)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => { const cw = el.clientWidth; if (cw > 0) setW(Math.max(min, Math.min(max, Math.round(cw)))) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, max, min])
  return w
}
const PAD = { top: 12, right: 16, bottom: 36, left: 52 }
const PAD_HBAR = { top: 12, right: 16, bottom: 36, left: 108 }

/** "Nice" axis ticks covering [min, max]. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) { max = min + 1; min = Math.min(0, min) }
  const span = max - min
  const step0 = span / count
  const mag = 10 ** Math.floor(Math.log10(step0))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0) ?? 10 * mag
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Number(v.toPrecision(12)))
  return ticks
}

export function formatNumber(v: number): string {
  const a = Math.abs(v)
  if (a >= 1e9) return `${+(v / 1e9).toFixed(1)}B`
  if (a >= 1e6) return `${+(v / 1e6).toFixed(1)}M`
  if (a >= 1e4) return `${+(v / 1e3).toFixed(1)}k`
  return String(+v.toFixed(2))
}

/**
 * A plotted value. A computed slot resolves to `undefined` when its formula
 * failed and to `null` when the row has no value; neither is a number, so the
 * point is left out instead of being drawn as 0.
 */
function plotted(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/** Placeholder for a point with no value (tooltip and legend). */
const NO_VALUE = '—'

export function Chart(props: ChartProps) {
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set())
  const [hover, setHover] = useState<number | undefined>(undefined)
  const series = props.series.filter((_, i) => !hidden.has(i))
  const stage = useRef<HTMLElement>(null)
  const W = useLayoutWidth(stage)
  const n = props.labels.length
  if (n === 0 || props.series.length === 0) return <div className="diui-empty">{props.emptyText}</div>
  const H = props.height ?? 260
  const legend = (
    <div className="diui-legend">
      {props.series.map((s, i) => (
        <button
          key={i}
          type="button"
          className="diui-legend-item"
          data-off={hidden.has(i) || undefined}
          aria-pressed={!hidden.has(i)}
          onClick={() => props.kind !== 'pie' && setHidden((h) => {
            const next = new Set(h)
            if (next.has(i)) next.delete(i)
            else next.add(i)
            return next
          })}
        >
          <i style={{ background: PALETTE[i % PALETTE.length] }} />{s.name}
        </button>
      ))}
    </div>
  )
  let tipStyle: Record<string, string> | undefined
  if (hover !== undefined && series.length > 0) {
    if (props.kind === 'hbar') {
      const ih = H - PAD_HBAR.top - PAD_HBAR.bottom
      const band = ih / n
      tipStyle = {
        left: `${((PAD_HBAR.left + (W - PAD_HBAR.left - PAD_HBAR.right) * 0.5) / W) * 100}%`,
        top: `${Math.max(6, Math.min(H - 50, PAD_HBAR.top + band * (hover + 0.5) - 16))}px`,
      }
    } else if (props.kind === 'radar') {
      const cx = W / 2
      const cy = H / 2
      const R = Math.max(20, Math.min((W - 140) / 2, (H - 56) / 2))
      const a = -Math.PI / 2 + (hover * 2 * Math.PI) / n
      const tx = cx + R * Math.cos(a)
      const ty = cy + R * Math.sin(a)
      tipStyle = {
        left: `${(Math.max(60, Math.min(W - 60, tx)) / W) * 100}%`,
        top: `${Math.max(6, Math.min(H - 50, ty - 16))}px`,
      }
    } else {
      tipStyle = {
        left: `${((PAD.left + ((W - PAD.left - PAD.right) / n) * (hover + 0.5)) / W) * 100}%`,
      }
    }
  }
  return (
    <figure className="diui-chart" ref={stage}>
      {props.title && <figcaption className="diui-chart-title">{props.title}</figcaption>}
      {props.kind === 'pie'
        ? <Pie {...props} height={H} width={W} />
        : (
            <div className="diui-plot-stage">
              {props.kind === 'hbar' ? (
                <HBar {...props} series={series} height={H} width={W} colorOf={s => PALETTE[props.series.indexOf(s) % PALETTE.length]!} n={n} hover={hover} onHover={setHover} />
              ) : props.kind === 'radar' ? (
                <Radar {...props} series={series} height={H} width={W} colorOf={s => PALETTE[props.series.indexOf(s) % PALETTE.length]!} n={n} hover={hover} onHover={setHover} />
              ) : (
                <Cartesian {...props} series={series} height={H} width={W} colorOf={s => PALETTE[props.series.indexOf(s) % PALETTE.length]!} n={n} hover={hover} onHover={setHover} />
              )}
              {tipStyle && (
                <div className="diui-tooltip" style={tipStyle}>
                  <div className="diui-tooltip-head">{String(props.labels[hover!] ?? '')}</div>
                  {series.map(s => {
                    // A formula that failed has no value: show a gap, never 0.
                    const v = s.values[hover!]
                    return (
                      <div key={s.name}><i style={{ background: PALETTE[props.series.indexOf(s) % PALETTE.length] }} />{s.name}: {plotted(v) ? formatNumber(v) : NO_VALUE}{props.unit ? ` ${props.unit}` : ''}</div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
      {props.kind !== 'pie' && props.series.length > 1 && legend}
      {props.kind === 'pie' && <PieLegend labels={props.labels} values={props.series[0]?.values ?? []} unit={props.unit} />}
    </figure>
  )
}

function Cartesian(props: ChartProps & { height: number; width: number; n: number; colorOf: (s: ChartSeries) => string; hover?: number; onHover: (i: number | undefined) => void }) {
  const { series, n, height: H, width: W } = props
  const stacked = !!props.stacked && (props.kind === 'bar' || props.kind === 'area')
  let lo = 0
  let hi = 0
  for (let i = 0; i < n; i++) {
    let pos = 0
    let neg = 0
    for (const s of series) {
      const v = s.values[i]
      if (!plotted(v)) continue // no value: it must not stretch the scale
      if (stacked) { if (v >= 0) pos += v; else neg += v } else { hi = Math.max(hi, v); lo = Math.min(lo, v) }
    }
    if (stacked) { hi = Math.max(hi, pos); lo = Math.min(lo, neg) }
  }
  const ticks = niceTicks(lo, hi, H < 220 ? 3 : 5)
  const yMin = ticks[0]!
  const yMax = ticks[ticks.length - 1]!
  const iw = W - PAD.left - PAD.right
  const band = iw / n
  const xc = (i: number) => PAD.left + band * i + band / 2
  const labelStrings = props.labels.map(l => String(l ?? ''))
  const maxRawW = labelStrings.reduce((m, s) => Math.max(m, estimateTextWidth(s, SVG_LABEL_FONT_SIZE)), 0)
  const fitsHorizontal = maxRawW <= band - 8 && band >= 20
  const rotateX = !fitsHorizontal
  const ROT_DEG = 35
  const ROT_RAD = (ROT_DEG * Math.PI) / 180
  const COS = Math.cos(ROT_RAD)
  const SIN = Math.sin(ROT_RAD)
  const labelEvery = rotateX ? computeTickStep(n, band, 44) : 1
  const slotPitch = labelEvery * band
  const maxPadBottom = Math.min(Math.max(PAD.bottom, Math.floor(H * 0.42)), 96)
  const vertBudgetW = (maxPadBottom - 22 - (SVG_LABEL_FONT_SIZE + 1) * COS) / SIN
  const minRotatedW = Math.min(24, Math.max(SVG_LABEL_FONT_SIZE, vertBudgetW))
  const maxLabelW = rotateX
    ? Math.max(
        minRotatedW,
        Math.min(
          105,
          (slotPitch - 6 - (SVG_LABEL_FONT_SIZE + 2) * SIN) / COS,
          (PAD.left + band / 2 - 4) / COS,
          vertBudgetW,
        ),
      )
    : Math.max(16, band - 6)
  const shownLabels = labelStrings.map((s, i) => (i % labelEvery === 0 ? truncateToWidth(s, maxLabelW, SVG_LABEL_FONT_SIZE) : ''))
  const maxShownW = shownLabels.reduce((m, s) => (s ? Math.max(m, estimateTextWidth(s, SVG_LABEL_FONT_SIZE)) : m), 0)
  const padBottom = rotateX
    ? Math.min(maxPadBottom, Math.max(PAD.bottom, Math.ceil(22 + maxShownW * SIN + (SVG_LABEL_FONT_SIZE + 1) * COS)))
    : PAD.bottom
  const ih = H - PAD.top - padBottom
  const y = (v: number) => PAD.top + ih - ((v - yMin) / (yMax - yMin)) * ih
  const unit = props.unit ? ` ${props.unit}` : ''
  const marks: ReactElement[] = []

  if (props.kind === 'bar') {
    const groupW = band * 0.72
    const barW = stacked ? groupW : groupW / Math.max(1, series.length)
    for (let i = 0; i < n; i++) {
      let pos = 0
      let neg = 0
      series.forEach((s, si) => {
        const v = s.values[i]
        // A missing point draws no bar at all (0 height would read as a real 0).
        if (!plotted(v)) return
        let from = 0
        let to = v
        if (stacked) {
          if (v >= 0) { from = pos; to = pos + v; pos = to } else { from = neg; to = neg + v; neg = to }
        }
        const x = PAD.left + band * i + (band - groupW) / 2 + (stacked ? 0 : si * barW)
        const top = y(Math.max(from, to))
        const h = Math.max(1, Math.abs(y(from) - y(to)))
        marks.push(
          <rect key={`${si}-${i}`} x={x} y={top} width={Math.max(1, barW - 2)} height={h} rx={2} fill={props.colorOf(s)}>
            <title>{`${String(props.labels[i])} · ${s.name}: ${v}${unit}`}</title>
          </rect>,
        )
      })
    }
  } else {
    const base = new Array<number>(n).fill(0)
    series.forEach((s, si) => {
      const color = props.colorOf(s)
      // Consecutive categories that have a value form one path; a gap breaks
      // the line instead of dropping it to zero.
      const runs: { i: number; v: number; x: number; y: number; y0: number }[][] = []
      let run: { i: number; v: number; x: number; y: number; y0: number }[] = []
      for (let i = 0; i < n; i++) {
        const v = s.values[i]
        if (!plotted(v)) { if (run.length) runs.push(run); run = []; continue }
        const top = stacked ? base[i]! + v : v
        run.push({ i, v, x: xc(i), y: y(top), y0: y(stacked ? base[i]! : Math.max(yMin, Math.min(0, yMax))) })
        if (stacked) base[i] = base[i]! + v
      }
      if (run.length) runs.push(run)
      runs.forEach((pts, k) => {
        const key = k === 0 ? `${si}` : `${si}-${k}`
        const line = pts.map((p, j) => `${j ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('')
        if (props.kind === 'area') {
          const back = [...pts].reverse().map(p => `L${p.x.toFixed(1)},${p.y0.toFixed(1)}`).join('')
          marks.push(<path key={`a${key}`} d={`${line}${back}Z`} fill={color} opacity={0.18} />)
        }
        marks.push(<path key={`l${key}`} d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />)
        if (n <= 60) {
          pts.forEach(p => marks.push(
            <circle key={`p${key}-${p.i}`} cx={p.x} cy={p.y} r={3} fill={color}>
              <title>{`${String(props.labels[p.i])} · ${s.name}: ${p.v}${unit}`}</title>
            </circle>,
          ))
        }
      })
    })
  }

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    if (r.width <= 0) return
    const vx = ((e.clientX - r.left) / r.width) * W
    const i = Math.floor((vx - PAD.left) / band)
    props.onHover(i >= 0 && i < n ? i : undefined)
  }
  // Keyboard: arrows step through categories, Home/End jump, Escape clears; the tooltip follows.
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const h = props.hover
    let next: number | undefined
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = h === undefined ? 0 : Math.min(n - 1, h + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = h === undefined ? n - 1 : Math.max(0, h - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = n - 1
    else if (e.key !== 'Escape') return
    e.preventDefault()
    props.onHover(next)
  }
  return (
    <svg className="diui-chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0} aria-label={props.title ?? 'chart'}
      onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={e => { if (e.pointerType === 'mouse') props.onHover(undefined) }}
      onKeyDown={onKey} onBlur={() => props.onHover(undefined)}>
      {props.hover !== undefined && <rect x={PAD.left + band * props.hover} y={PAD.top} width={band} height={ih} className="diui-hover-band" />}
      {ticks.map(t => (
        <g key={t}>
          <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? 'diui-axis-zero' : 'diui-grid'} />
          <text x={PAD.left - 6} y={y(t)} dy="0.32em" textAnchor="end" className="diui-tick">{formatNumber(t)}</text>
        </g>
      ))}
      {props.labels.map((_, i) => {
        if (i % labelEvery !== 0) return null
        const full = labelStrings[i]!
        const text = shownLabels[i]!
        const lx = xc(i)
        const ly = H - padBottom + (rotateX ? 14 : 16)
        return (
          <text
            key={i}
            x={lx}
            y={ly}
            dy={rotateX ? '0.71em' : undefined}
            textAnchor={rotateX ? 'end' : 'middle'}
            transform={rotateX ? `rotate(-${ROT_DEG} ${lx} ${ly})` : undefined}
            className="diui-tick"
          >
            {text}
            <title>{full}</title>
          </text>
        )
      })}
      {marks}
    </svg>
  )
}

function HBar(props: ChartProps & { height: number; width: number; n: number; colorOf: (s: ChartSeries) => string; hover?: number; onHover: (i: number | undefined) => void }) {
  const { series, n, height: H, width: W } = props
  const stacked = !!props.stacked
  let lo = 0
  let hi = 0
  for (let i = 0; i < n; i++) {
    let pos = 0
    let neg = 0
    for (const s of series) {
      const v = s.values[i]
      if (!plotted(v)) continue
      if (stacked) {
        if (v >= 0) pos += v
        else neg += v
      } else {
        hi = Math.max(hi, v)
        lo = Math.min(lo, v)
      }
    }
    if (stacked) {
      hi = Math.max(hi, pos)
      lo = Math.min(lo, neg)
    }
  }
  const ticks = niceTicks(lo, hi, W < 360 ? 3 : 5)
  const xMin = ticks[0]!
  const xMax = ticks[ticks.length - 1]!
  const iw = W - PAD_HBAR.left - PAD_HBAR.right
  const ih = H - PAD_HBAR.top - PAD_HBAR.bottom
  const xSpan = xMax - xMin || 1
  const x = (v: number) => PAD_HBAR.left + ((v - xMin) / xSpan) * iw
  const band = ih / n
  const labelEvery = computeTickStep(n, band, 16)
  const maxLabelW = Math.max(24, PAD_HBAR.left - 14)
  const groupH = band * 0.72
  const barH = stacked ? groupH : groupH / Math.max(1, series.length)
  const unit = props.unit ? ` ${props.unit}` : ''
  const marks: ReactElement[] = []

  for (let i = 0; i < n; i++) {
    let pos = 0
    let neg = 0
    series.forEach((s, si) => {
      const v = s.values[i]
      if (!plotted(v)) return
      let from = 0
      let to = v
      if (stacked) {
        if (v >= 0) { from = pos; to = pos + v; pos = to }
        else { from = neg; to = neg + v; neg = to }
      }
      const y = PAD_HBAR.top + band * i + (band - groupH) / 2 + (stacked ? 0 : si * barH)
      const left = x(Math.min(from, to))
      const w = Math.max(1, Math.abs(x(to) - x(from)))
      const h = Math.max(1, barH - 2)
      marks.push(
        <rect
          key={`${si}-${i}`}
          className="diui-hbar-rect"
          x={left}
          y={y}
          width={w}
          height={h}
          rx={2}
          fill={props.colorOf(s)}
        >
          <title>{`${String(props.labels[i])} · ${s.name}: ${v}${unit}`}</title>
        </rect>,
      )
    })
  }

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    if (r.height <= 0) return
    const vy = ((e.clientY - r.top) / r.height) * H
    const i = Math.floor((vy - PAD_HBAR.top) / band)
    props.onHover(i >= 0 && i < n ? i : undefined)
  }

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const h = props.hover
    let next: number | undefined
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = h === undefined ? 0 : Math.min(n - 1, h + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = h === undefined ? n - 1 : Math.max(0, h - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = n - 1
    else if (e.key !== 'Escape') return
    e.preventDefault()
    props.onHover(next)
  }

  return (
    <svg
      className="diui-chart-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      tabIndex={0}
      aria-label={props.title ?? 'chart'}
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={e => { if (e.pointerType === 'mouse') props.onHover(undefined) }}
      onKeyDown={onKey}
      onBlur={() => props.onHover(undefined)}
    >
      {props.hover !== undefined && <rect x={PAD_HBAR.left} y={PAD_HBAR.top + band * props.hover} width={iw} height={band} className="diui-hover-band" />}
      {ticks.map(t => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={PAD_HBAR.top} y2={H - PAD_HBAR.bottom} className={t === 0 ? 'diui-axis-zero' : 'diui-grid'} />
          <text x={x(t)} y={H - PAD_HBAR.bottom + 16} textAnchor="middle" className="diui-tick">{formatNumber(t)}</text>
        </g>
      ))}
      {props.labels.map((l, i) => {
        if (i % labelEvery !== 0) return null
        const full = String(l ?? '')
        return (
          <text key={i} x={PAD_HBAR.left - 8} y={PAD_HBAR.top + band * i + band / 2} dy="0.32em" textAnchor="end" className="diui-tick">
            {truncateToWidth(full, maxLabelW, SVG_LABEL_FONT_SIZE)}
            <title>{full}</title>
          </text>
        )
      })}
      {marks}
    </svg>
  )
}

function Radar(props: ChartProps & { height: number; width: number; n: number; colorOf: (s: ChartSeries) => string; hover?: number; onHover: (i: number | undefined) => void }) {
  const { series, n, height: H, width: W } = props
  let lo = 0
  let hi = 0
  for (const s of series) {
    for (let i = 0; i < n; i++) {
      const v = s.values[i]
      if (plotted(v)) {
        lo = Math.min(lo, v)
        hi = Math.max(hi, v)
      }
    }
  }
  const ticks = niceTicks(lo, hi, 4)
  const minVal = ticks[0] ?? 0
  const maxVal = ticks[ticks.length - 1] ?? 1
  const span = maxVal - minVal || 1
  const cx = W / 2
  const cy = H / 2
  const R = Math.max(20, Math.min((W - 140) / 2, (H - 56) / 2))
  const unit = props.unit ? ` ${props.unit}` : ''

  const ringPoints = (r: number) =>
    Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
      return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`
    }).join(' ')

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return
    const vx = ((e.clientX - r.left) / r.width) * W
    const vy = ((e.clientY - r.top) / r.height) * H
    const dx = vx - cx
    const dy = vy - cy
    const dist = Math.hypot(dx, dy)
    if (dist > R + 36) {
      props.onHover(undefined)
      return
    }
    const theta = Math.atan2(dy, dx)
    let norm = (theta - (-Math.PI / 2)) % (2 * Math.PI)
    if (norm < 0) norm += 2 * Math.PI
    const i = Math.round((norm / (2 * Math.PI)) * n) % n
    props.onHover(i >= 0 && i < n ? i : undefined)
  }

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const h = props.hover
    let next: number | undefined
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = h === undefined ? 0 : Math.min(n - 1, h + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = h === undefined ? n - 1 : Math.max(0, h - 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = n - 1
    else if (e.key !== 'Escape') return
    e.preventDefault()
    props.onHover(next)
  }

  return (
    <svg
      className="diui-chart-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      tabIndex={0}
      aria-label={props.title ?? 'chart'}
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={e => { if (e.pointerType === 'mouse') props.onHover(undefined) }}
      onKeyDown={onKey}
      onBlur={() => props.onHover(undefined)}
    >
      {[1, 2, 3, 4].map(k => {
        const r = (k / 4) * R
        return (
          <g key={k}>
            <polygon points={ringPoints(r)} fill="none" className="diui-grid" />
            <text x={cx + 4} y={cy - r} dy="0.32em" className="diui-tick">{formatNumber(minVal + (k / 4) * span)}</text>
          </g>
        )
      })}
      {Array.from({ length: n }, (_, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
        const cos = Math.cos(a)
        const sin = Math.sin(a)
        const tx = cx + (R + 14) * cos
        const ty = cy + (R + 14) * sin
        const anchor = Math.abs(cos) < 0.2 ? 'middle' : cos > 0 ? 'start' : 'end'
        const dy = Math.abs(sin) < 0.2 ? '0.35em' : sin > 0 ? '0.75em' : '0'
        const full = String(props.labels[i] ?? '')
        const availW = anchor === 'start'
          ? W - tx - 4
          : anchor === 'end'
            ? tx - 4
            : Math.min(160, Math.min(tx - 4, W - tx - 4) * 2)
        const maxLabelW = Math.max(24, Math.floor(availW))
        return (
          <g key={i}>
            <line x1={cx} y1={cy} x2={cx + R * cos} y2={cy + R * sin} className={props.hover === i ? 'diui-axis-zero' : 'diui-grid'} />
            <text x={tx} y={ty} textAnchor={anchor} dy={dy} className="diui-tick">
              {truncateToWidth(full, maxLabelW, SVG_LABEL_FONT_SIZE)}
              <title>{full}</title>
            </text>
          </g>
        )
      })}
      {series.map((s, si) => {
        const color = props.colorOf(s)
        const pts: string[] = []
        const runs: string[][] = []
        let cur: string[] = []
        const dots: ReactElement[] = []
        let allPlotted = true
        for (let i = 0; i < n; i++) {
          const v = s.values[i]
          if (!plotted(v)) {
            allPlotted = false
            if (cur.length) { runs.push(cur); cur = [] }
            continue
          }
          const r = Math.max(0, Math.min(R, ((v - minVal) / span) * R))
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
          const px = cx + r * Math.cos(a)
          const py = cy + r * Math.sin(a)
          const pt = `${px.toFixed(1)},${py.toFixed(1)}`
          pts.push(pt)
          cur.push(pt)
          dots.push(
            <circle key={`${si}-${i}`} cx={px} cy={py} r={3.5} fill={color}>
              <title>{`${String(props.labels[i])} · ${s.name}: ${v}${unit}`}</title>
            </circle>,
          )
        }
        if (cur.length) runs.push(cur)
        return (
          <g key={si}>
            {allPlotted && pts.length === n ? (
              <polygon className="diui-radar-poly" points={pts.join(' ')} fill={color} fillOpacity={0.18} stroke={color} strokeWidth={2} />
            ) : (
              runs.map((seg, ri) => (
                <polyline key={ri} className="diui-radar-poly" points={seg.join(' ')} fill="none" stroke={color} strokeWidth={2} />
              ))
            )}
            {dots}
          </g>
        )
      })}
    </svg>
  )
}

function Pie(props: ChartProps & { height: number; width: number }) {
  const W = props.width
  const raw = props.series[0]?.values ?? []
  // A missing slice has no angle; it is left out of the total (never counted as 0).
  const values = raw.map(v => (plotted(v) ? Math.max(0, v) : 0))
  const total = values.reduce((a, b) => a + b, 0)
  if (total <= 0) return <div className="diui-empty">{props.emptyText}</div>
  const H = props.height
  const r = Math.min(H / 2 - 8, 120)
  const cx = W / 2
  const cy = H / 2
  let angle = -Math.PI / 2
  const unit = props.unit ? ` ${props.unit}` : ''
  return (
    <svg className="diui-chart-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.title ?? 'chart'}>
      {values.map((v, i) => {
        if (!plotted(raw[i])) return null
        const a0 = angle
        const a1 = angle + (v / total) * Math.PI * 2
        angle = a1
        const large = a1 - a0 > Math.PI ? 1 : 0
        const p0 = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)]
        const p1 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)]
        const d = values.filter(x => x > 0).length === 1
          ? `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`
          : `M${cx},${cy}L${p0[0]!.toFixed(1)},${p0[1]!.toFixed(1)}A${r},${r} 0 ${large} 1 ${p1[0]!.toFixed(1)},${p1[1]!.toFixed(1)}Z`
        return (
          <path key={i} d={d} fill={PALETTE[i % PALETTE.length]} className="diui-slice">
            <title>{`${String(props.labels[i])}: ${v}${unit} (${((v / total) * 100).toFixed(1)}%)`}</title>
          </path>
        )
      })}
    </svg>
  )
}

function PieLegend(props: { labels: ChartProps['labels']; values: ChartSeries['values']; unit?: string }) {
  const total = props.values.reduce((a: number, b) => a + (plotted(b) ? Math.max(0, b) : 0), 0) || 1
  return (
    <div className="diui-legend">
      {props.labels.map((l, i) => (
        <span key={i} className="diui-legend-item">
          <i style={{ background: PALETTE[i % PALETTE.length] }} />
          {String(l)} · {plotted(props.values[i]) ? `${((Math.max(0, props.values[i]!) / total) * 100).toFixed(1)}%` : NO_VALUE}
        </span>
      ))}
    </div>
  )
}
