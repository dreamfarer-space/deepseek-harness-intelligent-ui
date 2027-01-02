/**
 * Deterministic, single-pass SVG label measurement, truncation, and tick-thinning
 * helpers. Never calls getBBox() or triggers synchronous DOM reflows.
 */

/** Shared SVG label font size in px (>= 12px so CJK strokes stay legible). */
export const SVG_LABEL_FONT_SIZE = 12

const WIDE_CHAR_RE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/
const NARROW_CHAR_RE = /^[iIl1|!.,;:'"`\s()[\]]$/
const WIDE_LATIN_RE = /^[WMmGQOD@#%—]$/

const GRAPHEME_SEGMENTER = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null

function splitGraphemes(text: string): string[] {
  if (!GRAPHEME_SEGMENTER) return Array.from(text)
  const out: string[] = []
  for (const { segment } of GRAPHEME_SEGMENTER.segment(text)) out.push(segment)
  return out
}

/**
 * Grapheme cluster width in SVG px at the given fontSize.
 * Uses tiered Latin widths (narrow / regular / wide uppercase) and fullwidth
 * sizing for CJK, fullwidth symbols, and emoji clusters.
 */
function graphemeWidth(seg: string, fontSize: number, cjkEllipsis: boolean): number {
  if (seg === '…') return (cjkEllipsis ? 1.05 : 0.72) * fontSize
  const cp = seg.codePointAt(0) ?? 0
  if (WIDE_CHAR_RE.test(seg) || cp > 0xffff || seg.includes('\u200d') || seg.includes('\ufe0f')) {
    return 1.05 * fontSize
  }
  const base = seg[0] ?? ''
  if (WIDE_LATIN_RE.test(base)) return 0.92 * fontSize
  if (NARROW_CHAR_RE.test(base)) return 0.38 * fontSize
  return 0.6 * fontSize
}

/**
 * Estimate rendered SVG text width in pixels without DOM measurement.
 * Wide CJK / fullwidth / emoji clusters count ~1.75x regular Latin characters.
 */
export function estimateTextWidth(text: string, fontSize = SVG_LABEL_FONT_SIZE): number {
  if (!text) return 0
  const cjkEllipsis = WIDE_CHAR_RE.test(text)
  let w = 0
  for (const seg of splitGraphemes(text)) w += graphemeWidth(seg, fontSize, cjkEllipsis)
  return w
}

/**
 * Truncate text with a trailing ellipsis (`…`) so its estimated pixel width
 * stays strictly within `maxWidthPx` at `fontSize`. Iterates grapheme clusters
 * so surrogate pairs, combining marks, and ZWJ emoji are never split.
 */
export function truncateToWidth(text: string, maxWidthPx: number, fontSize = SVG_LABEL_FONT_SIZE): string {
  if (!text || !Number.isFinite(maxWidthPx) || maxWidthPx <= 0) return ''
  const cjkEllipsis = WIDE_CHAR_RE.test(text)
  const segments = splitGraphemes(text)
  let total = 0
  for (const seg of segments) total += graphemeWidth(seg, fontSize, cjkEllipsis)
  if (total <= maxWidthPx) return text
  const ellipsisW = graphemeWidth('…', fontSize, cjkEllipsis)
  if (maxWidthPx < ellipsisW) return ''
  const budget = maxWidthPx - ellipsisW
  let out = ''
  let w = 0
  for (const seg of segments) {
    const sw = graphemeWidth(seg, fontSize, cjkEllipsis)
    if (w + sw > budget) break
    out += seg
    w += sw
  }
  const trimmed = out.trimEnd()
  return trimmed ? `${trimmed}…` : '…'
}

/**
 * Compute an integer tick stride `>= 1` so rendered labels separated by
 * `pitchPx` maintain at least `minGapPx` of clear space between adjacent ticks.
 */
export function computeTickStep(count: number, pitchPx: number, minGapPx: number): number {
  if (!Number.isFinite(count) || count <= 1 || !Number.isFinite(minGapPx) || minGapPx <= 0) return 1
  if (!Number.isFinite(pitchPx) || pitchPx <= 0) return Math.max(1, Math.floor(count))
  return Math.max(1, Math.ceil(minGapPx / pitchPx))
}
