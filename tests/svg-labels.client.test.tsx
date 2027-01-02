// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RenderView } from '../client-src/catalog/RenderView.tsx'
import { computeTickStep, estimateTextWidth, SVG_LABEL_FONT_SIZE, truncateToWidth } from '../client-src/catalog/svg-labels.ts'
import { en } from '../client-src/locales.ts'
import { resetUiStateMemory } from '../client-src/state.ts'
import type { ToolViewProps } from '../client-src/types/dsh.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const t = ((key: keyof typeof en, vars?: Record<string, string | number>) =>
  en[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars?.[k] ?? ''))) as ToolViewProps['t']

let host: HTMLDivElement
let root: Root
const origResizeObserver = globalThis.ResizeObserver
const origClientWidthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')

function mockContainerWidth(width: number) {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => width,
  })
  globalThis.ResizeObserver = class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
}

function restoreContainerWidth() {
  if (origClientWidthDesc) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidthDesc)
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
  globalThis.ResizeObserver = origResizeObserver
}

beforeEach(() => {
  localStorage.clear()
  resetUiStateMemory()
  restoreContainerWidth()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  restoreContainerWidth()
})

function show(type: string, props: Record<string, unknown>, callId = 'svg1') {
  const args = { root: 'n', components: [{ id: 'n', type, props }] }
  act(() => root.render(
    <RenderView
      callId={callId}
      toolName="ui_render"
      phase="result"
      t={t}
      sendPrompt={vi.fn(async () => {})}
      block={{
        kind: 'tool-result',
        callId,
        call: { name: 'ui_render', argsRaw: JSON.stringify(args) },
        content: [],
        isError: false,
        meta: { ok: true },
      }}
    />,
  ))
}

/** Extract only the direct text node content of an SVG <text>, ignoring nested <title>. */
function ownText(el: Element): string {
  return [...el.childNodes]
    .filter(n => n.nodeType === Node.TEXT_NODE)
    .map(n => n.textContent ?? '')
    .join('')
}

describe('svg-labels pure helpers', () => {
  it('estimates CJK, tiered Latin widths, and grapheme clusters accurately and scales by fontSize', () => {
    expect(SVG_LABEL_FONT_SIZE).toBe(12)
    const narrow = estimateTextWidth('iiiiii', 12)
    const regular = estimateTextWidth('aaaaaa', 12)
    const wideLatin = estimateTextWidth('WmGQOD', 12)
    const cjk = estimateTextWidth('第一季度线上华东区域', 12)
    expect(narrow).toBeLessThan(regular)
    expect(wideLatin).toBeGreaterThan(regular * 1.4)
    expect(cjk).toBeGreaterThan(estimateTextWidth('abcdefghij', 12) * 1.5)
    expect(estimateTextWidth('第一季度', 24)).toBeCloseTo(estimateTextWidth('第一季度', 12) * 2, 1)
    expect(estimateTextWidth('', 12)).toBe(0)
    // Combining diacritic counts as one Latin grapheme, not two characters
    expect(estimateTextWidth('e\u0301', 12)).toBeCloseTo(estimateTextWidth('e', 12), 1)
    // ZWJ emoji counts as one wide grapheme
    expect(estimateTextWidth('👨‍👩‍👧‍👦', 12)).toBeCloseTo(1.05 * 12, 1)
  })

  it('truncates CJK, Latin, and emoji strings strictly within pixel budget without splitting graphemes', () => {
    expect(truncateToWidth('Q1', 40, 12)).toBe('Q1')
    expect(truncateToWidth('', 40, 12)).toBe('')
    expect(truncateToWidth('Hello', 0, 12)).toBe('')
    // When maxWidthPx < ellipsis width, returns empty string instead of exceeding budget
    expect(truncateToWidth('Hello', 4, 12)).toBe('')
    expect(truncateToWidth('第一季度', 10, 12)).toBe('')

    const longCjk = '第一季度线上华东区域销售渠道'
    const cut = truncateToWidth(longCjk, 60, 12)
    expect(cut.endsWith('…')).toBe(true)
    expect(estimateTextWidth(cut, 12)).toBeLessThanOrEqual(60)

    const astral = '🚀🔥🎯💡🌟✨'
    const cutAstral = truncateToWidth(astral, 38, 12)
    expect(cutAstral.endsWith('…')).toBe(true)
    // Ensure no unpaired UTF-16 surrogates
    expect([...cutAstral].every(ch => ch.codePointAt(0)! < 0xd800 || ch.codePointAt(0)! > 0xdfff)).toBe(true)

    const zwj = '👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦👨‍👩‍👧‍👦'
    const cutZwj = truncateToWidth(zwj, 35, 12)
    expect(cutZwj).toBe('👨‍👩‍👧‍👦👨‍👩‍👧‍👦…')
    expect(estimateTextWidth(cutZwj, 12)).toBeLessThanOrEqual(35)
  })

  it('computes integer tick strides that maintain at least minGapPx and guards non-finite inputs', () => {
    expect(computeTickStep(1, 5, 16)).toBe(1)
    expect(computeTickStep(60, 10, 16)).toBe(2)
    expect(computeTickStep(60, 10 * Math.sin((40 * Math.PI) / 180), 16)).toBe(3)
    expect(computeTickStep(60, 4.8, 16)).toBe(4)
    expect(computeTickStep(60, 20, 16)).toBe(1)
    expect(computeTickStep(10, 0, 16)).toBe(10)
    expect(computeTickStep(10, Number.NaN, 16)).toBe(10)
    expect(computeTickStep(10, 10, 0)).toBe(1)
  })
})

describe('Chart SVG label layout (Cartesian, HBar, Radar, Pie)', () => {
  const LONG_CJK_LABELS = [
    '第一季度线上华东区域',
    '第二季度线上华南区域',
    '第三季度线下华北区域',
    '第四季度海外直营渠道',
    '年度汇总特别促销阶段',
  ]

  it('rotates and truncates long CJK X-axis labels at 360px while preserving full text in title and tooltip without getBBox', () => {
    mockContainerWidth(328)
    const getBBoxSpy = vi.fn()
    Object.defineProperty(SVGElement.prototype, 'getBBox', { configurable: true, value: getBBoxSpy })

    try {
      show('Chart', {
        kind: 'bar',
        title: '超长分类标签柱状图测试',
        labels: LONG_CJK_LABELS,
        series: [{ name: 'Revenue', values: [1280, 1540, 1390, 2120, 3450] }],
      })

      expect(getBBoxSpy).not.toHaveBeenCalled()
      const xTicks = [...host.querySelectorAll('svg.diui-chart-svg text.diui-tick')].filter(el => el.getAttribute('transform')?.includes('rotate(-35'))
      expect(xTicks.length).toBe(5)
      for (let i = 0; i < xTicks.length; i++) {
        const display = ownText(xTicks[i]!)
        expect(display.endsWith('…')).toBe(true)
        expect(xTicks[i]!.querySelector('title')?.textContent).toBe(LONG_CJK_LABELS[i])
      }

      // Keyboard focus shows full untruncated label in diui-tooltip
      const svg = host.querySelector<SVGSVGElement>('svg.diui-chart-svg')!
      act(() => { svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
      expect(host.querySelector('.diui-tooltip-head')?.textContent).toBe(LONG_CJK_LABELS[0])
    } finally {
      delete (SVGElement.prototype as { getBBox?: unknown }).getBBox
    }
  })

  it('keeps short X-axis labels horizontal and thins dense 30-bar charts', () => {
    mockContainerWidth(328)
    show('Chart', {
      kind: 'bar',
      labels: ['Q1', 'Q2', 'Q3', 'Q4'],
      series: [{ name: 'S', values: [10, 20, 30, 40] }],
    })
    const rotatedShort = [...host.querySelectorAll('svg.diui-chart-svg text.diui-tick')].filter(el => el.getAttribute('transform'))
    expect(rotatedShort).toHaveLength(0)

    const denseLabels = Array.from({ length: 30 }, (_, i) => `分类标签第${i + 1}项`)
    show('Chart', {
      kind: 'bar',
      labels: denseLabels,
      series: [{ name: 'S', values: denseLabels.map((_, i) => i + 1) }],
    }, 'svg-dense')
    const rotatedDense = [...host.querySelectorAll('svg.diui-chart-svg text.diui-tick')].filter(el => el.getAttribute('transform')?.includes('rotate(-35'))
    expect(rotatedDense.length).toBeGreaterThan(0)
    expect(rotatedDense.length).toBeLessThan(15)
  })

  it('constrains rotated X-axis labels on short charts (H=160) so they never clip below the SVG viewBox', () => {
    mockContainerWidth(640)
    const H = 160
    show('Chart', {
      kind: 'bar',
      height: H,
      labels: LONG_CJK_LABELS,
      series: [{ name: 'Revenue', values: [1280, 1540, 1390, 2120, 3450] }],
    }, 'svg-short')
    const xTicks = [...host.querySelectorAll('svg.diui-chart-svg text.diui-tick')].filter(el => el.getAttribute('transform')?.includes('rotate(-35'))
    expect(xTicks.length).toBeGreaterThan(0)
    const rad = (35 * Math.PI) / 180
    for (const el of xTicks) {
      const ly = Number(el.getAttribute('y'))
      const textW = estimateTextWidth(ownText(el), SVG_LABEL_FONT_SIZE)
      const bottomEdge = ly + textW * Math.sin(rad) + SVG_LABEL_FONT_SIZE * Math.cos(rad)
      expect(bottomEdge).toBeLessThanOrEqual(H)
    }
  })

  it('truncates HBar long CJK labels by width and thins Y ticks when band < 16', () => {
    const denseRows = Array.from({ length: 30 }, (_, i) => `超长水平柱状图分类名称编号${i + 1}`)
    show('Chart', {
      kind: 'hbar',
      height: 260,
      labels: denseRows,
      series: [{ name: 'Score', values: denseRows.map((_, i) => (i + 1) * 10) }],
    })
    const yTicks = [...host.querySelectorAll('svg.diui-chart-svg text.diui-tick')].filter(el => el.getAttribute('text-anchor') === 'end')
    expect(yTicks.length).toBeLessThan(denseRows.length)
    expect(yTicks.length).toBeGreaterThan(5)
    for (const el of yTicks) {
      expect(estimateTextWidth(ownText(el), SVG_LABEL_FONT_SIZE)).toBeLessThanOrEqual(94)
      expect(el.querySelector('title')?.textContent).toMatch(/^超长水平柱状图分类名称编号\d+$/)
    }
  })

  it('truncates Radar perimeter CJK labels to fit side margins and keeps Pie HTML legend unchanged', () => {
    mockContainerWidth(328)
    const radarLabels = [
      '系统吞吐性能综合评分指标',
      '成本控制效率分析维度',
      '高可用容错稳定性保障',
      '安全性与合规审计能力',
      '移动端响应流畅度体验',
    ]
    show('Chart', {
      kind: 'radar',
      labels: radarLabels,
      series: [{ name: 'A', values: [80, 70, 90, 85, 75] }],
    })
    const spokeTicks = [...host.querySelectorAll('svg.diui-chart-svg text.diui-tick')].filter(el => el.querySelector('title'))
    expect(spokeTicks).toHaveLength(5)
    expect(Number(spokeTicks[0]!.getAttribute('y'))).toBeGreaterThanOrEqual(14)
    expect(spokeTicks.some(el => ownText(el).endsWith('…'))).toBe(true)
    expect(spokeTicks.map(el => el.querySelector('title')?.textContent)).toEqual(radarLabels)

    show('Chart', {
      kind: 'pie',
      labels: ['Web', 'Mobile'],
      series: [{ name: 'Share', values: [60, 40] }],
    }, 'svg-pie')
    expect(host.querySelectorAll('svg.diui-chart-svg text')).toHaveLength(0)
    expect(host.querySelectorAll('.diui-legend-item')).toHaveLength(2)
  })
})

describe('Heatmap and Scatter SVG label layout', () => {
  it('renders 60x60 Heatmap at 1:1 scale inside a horizontal scroll container with thinned labels and full tooltip text', () => {
    mockContainerWidth(328)
    const xLabels = Array.from({ length: 60 }, (_, i) => `C${i + 1}`)
    const yLabels = Array.from({ length: 60 }, (_, i) => `R${i + 1}`)
    const values = Array.from({ length: 60 }, (_, r) => Array.from({ length: 60 }, (__, c) => r - c))

    show('Heatmap', { title: '60x60 Heatmap', xLabels, yLabels, values, scale: 'diverging' })
    const scroller = host.querySelector('.diui-heatmap-scroll')
    expect(scroller).not.toBeNull()
    const svg = host.querySelector<SVGSVGElement>('svg.diui-chart-svg')!
    const [, , vbW] = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
    // 1:1 CSS-to-SVG pixel ratio preserved: SVG width & minWidth match viewBox width so 12px text never shrinks on narrow screens
    expect(Number(svg.getAttribute('width'))).toBe(vbW)
    expect(svg.style.minWidth).toBe(`${vbW}px`)

    const allTicks = [...svg.querySelectorAll('text.diui-tick')]
    const yTicks = allTicks.filter(el => el.getAttribute('text-anchor') === 'end')
    const xTicks = allTicks.filter(el => el.getAttribute('transform')?.includes('rotate(40)'))

    expect(yTicks.length).toBeLessThanOrEqual(30)
    expect(yTicks.length).toBeGreaterThanOrEqual(15)
    expect(xTicks.length).toBeLessThanOrEqual(25)
    expect(xTicks.length).toBeGreaterThanOrEqual(15)
    expect(ownText(yTicks[0]!)).toBe('R1')
    expect(ownText(xTicks[0]!)).toBe('C1')

    act(() => { svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    const tip0 = host.querySelector<HTMLElement>('.diui-tooltip')!
    expect(tip0.querySelector('.diui-tooltip-head')?.textContent).toBe('R1 · C1')
    // Row 0 flips tooltip below the cell so it is not clipped by .diui-heatmap-scroll top edge
    expect(tip0.style.transform).toContain('4px)')
    expect(tip0.style.transform).not.toContain('-100% - 4px')

    // Clicking a lower row restores above-cell placement, and rightmost column clamps to right edge
    const cells = svg.querySelectorAll('g')
    act(() => { cells[6 * 60 + 20]!.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    const tipLower = host.querySelector<HTMLElement>('.diui-tooltip')!
    expect(tipLower.style.transform).toContain('calc(-100% - 4px)')

    act(() => { cells[6 * 60 + 59]!.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    const tipRight = host.querySelector<HTMLElement>('.diui-tooltip')!
    expect(tipRight.querySelector('.diui-tooltip-head')?.textContent).toBe('R7 · C60')
    expect(tipRight.style.transform).toContain('translate(-100%')

    // Long column-0 tooltip that would overflow left edge clamps to translate(0%, ...)
    act(() => root.unmount())
    root = createRoot(host)
    show('Heatmap', {
      title: 'Left Edge Tooltip',
      xLabels: ['第一季度线上核心渠道转化指标', 'C2'],
      yLabels: ['R1', 'R2'],
      values: [[10, 20], [30, 40]],
    }, 'hm-left-clamp')
    const svg2 = host.querySelector<SVGSVGElement>('svg.diui-chart-svg')!
    act(() => { svg2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    const tipLeft = host.querySelector<HTMLElement>('.diui-tooltip')!
    expect(tipLeft.style.transform).toBe('translate(0%, 4px)')
    expect(tipLeft.style.left).toBe('4px')
  })

  it('truncates long CJK axis labels on Scatter while keeping full title', () => {
    mockContainerWidth(328)
    const longX = '非常长的水平坐标轴中文描述标签用于验证宽度截断逻辑'
    const longY = '非常长的垂直坐标轴中文描述标签用于验证宽度截断逻辑'
    show('Scatter', {
      xLabel: longX,
      yLabel: longY,
      series: [{ name: 'S', points: [{ x: 1, y: 2 }, { x: 5, y: 8 }] }],
    })
    const axisLabels = [...host.querySelectorAll('svg.diui-chart-svg text.diui-axis-label')]
    expect(axisLabels).toHaveLength(2)
    expect(ownText(axisLabels[0]!).endsWith('…')).toBe(true)
    expect(axisLabels[0]!.querySelector('title')?.textContent).toBe(longX)
    expect(ownText(axisLabels[1]!).endsWith('…')).toBe(true)
    expect(axisLabels[1]!.querySelector('title')?.textContent).toBe(longY)
  })
})

describe('Plot SVG label layout', () => {
  it('adapts viewBox width and X-axis tick count on narrow 360px cards and truncates long CJK axis labels', () => {
    const longX = '这是一个非常长的函数图横坐标中文标签用于测试窄屏截断'
    const longY = '这是一个非常长的函数图纵坐标中文标签用于测试窄屏截断'
    const plotProps = {
      functions: [{ expr: 'sin(x)', label: 'sin(x)' }],
      xMin: -10,
      xMax: 10,
      xLabel: longX,
      yLabel: longY,
    }

    mockContainerWidth(640)
    show('Plot', plotProps, 'plot-wide')
    const wideSvg = host.querySelector<SVGSVGElement>('svg.diui-chart-svg')!
    const wideXTicks = [...wideSvg.querySelectorAll('text.diui-tick')].filter(el => el.getAttribute('text-anchor') === 'middle')

    act(() => root.unmount())
    root = createRoot(host)
    mockContainerWidth(328)
    show('Plot', plotProps, 'plot-narrow')
    const narrowSvg = host.querySelector<SVGSVGElement>('svg.diui-chart-svg')!
    expect(narrowSvg.getAttribute('viewBox')).toBe('0 0 328 300')
    const narrowXTicks = [...narrowSvg.querySelectorAll('text.diui-tick')].filter(el => el.getAttribute('text-anchor') === 'middle')
    expect(narrowXTicks.length).toBeLessThan(wideXTicks.length)

    const titled = [...narrowSvg.querySelectorAll('text.diui-tick')].filter(el => el.querySelector('title'))
    expect(titled).toHaveLength(2)
    expect(ownText(titled[0]!).endsWith('…')).toBe(true)
    expect(titled[0]!.querySelector('title')?.textContent).toBe(longX)
    expect(ownText(titled[1]!).endsWith('…')).toBe(true)
    expect(titled[1]!.querySelector('title')?.textContent).toBe(longY)
    // yLabel has enough top headroom for 12px CJK ascenders
    expect(Number(titled[1]!.getAttribute('y'))).toBeGreaterThanOrEqual(14)
  })
})

describe('GeoMap greedy 2D marker label placement', () => {
  it('hides colliding non-selected labels, flips right-edge labels left, and always keeps selected marker label visible', () => {
    mockContainerWidth(360)
    show('Map', {
      title: 'Clustered Map',
      center: { lat: 31.23, lon: 121.47 },
      zoom: 10,
      selected: 'm2',
      markers: [
        // Three clustered markers at almost identical coordinates:
        // m2 (selected) claims right, m1 flips left, m0 collides on both sides and hides <text>
        { id: 'm1', lat: 31.2300, lon: 121.4700, label: '上海人民广场核心商圈' },
        { id: 'm0', lat: 31.2302, lon: 121.4702, label: '外滩金融中心观景平台' },
        { id: 'm2', lat: 31.2305, lon: 121.4705, label: '南京东路步行街选中站点' },
        // Marker near right edge of the 360px viewport on a separate vertical band: label should flip to text-anchor="end"
        { id: 'm3', lat: 31.1000, lon: 121.6800, label: '浦东国际机场东侧枢纽' },
      ],
    })

    const m0 = host.querySelector('[data-marker="m0"]')!
    const m1 = host.querySelector('[data-marker="m1"]')!
    const m2 = host.querySelector('[data-marker="m2"]')!
    const m3 = host.querySelector('[data-marker="m3"]')!

    // Selected marker m2 always renders its label; m1 flips left; m0 collides on both sides and hides <text> while keeping <title>
    expect(m2.querySelector('text')).not.toBeNull()
    expect(m1.querySelector('text')?.getAttribute('text-anchor')).toBe('end')
    expect(m0.querySelector('text')).toBeNull()
    expect(m0.querySelector('title')?.textContent).toBe('外滩金融中心观景平台')

    // Right-edge marker m3 flips left (text-anchor="end")
    const m3Text = m3.querySelector('text')
    expect(m3Text).not.toBeNull()
    expect(m3Text!.getAttribute('text-anchor')).toBe('end')
  })

  it('re-truncates centered selected marker label on narrow 240px map so it stays within horizontal bounds', () => {
    mockContainerWidth(240)
    show('Map', {
      title: 'Narrow Map',
      center: { lat: 31.23, lon: 121.47 },
      zoom: 10,
      selected: 'sel',
      markers: [
        { id: 'sel', lat: 31.23, lon: 121.47, label: '超长居中选中标记点名称测试用于验证窄屏重新截断不溢出边界' },
      ],
    }, 'map-narrow')
    const selText = host.querySelector('[data-marker="sel"] text')
    expect(selText).not.toBeNull()
    const x = Number(selText!.getAttribute('x'))
    const anchor = selText!.getAttribute('text-anchor')
    const w = estimateTextWidth(ownText(selText!), SVG_LABEL_FONT_SIZE)
    if (anchor === 'start') {
      expect(x + w).toBeLessThanOrEqual(240)
    } else {
      expect(x - w).toBeGreaterThanOrEqual(0)
    }
  })
})
