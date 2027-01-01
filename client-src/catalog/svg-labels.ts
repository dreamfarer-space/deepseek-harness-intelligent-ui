/**
 * Deterministic, single-pass SVG label measurement, truncation, and tick-thinning
 * helpers. Never calls getBBox() or triggers synchronous DOM reflows.
 */

const WIDE_CHAR_RE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/

/** Character width in SVG px at the given fontSize (11px baseline: 11.5 wide, 6.6 narrow). */
function charWidth(ch: string, fontSize: number): number {
  const cp = ch.codePointAt(0) ?? 0
  const base = WIDE_CHAR_RE.test(ch) || cp > 0xffff ? 11.5 : 6.6
  return base * (fontSize / 11)
}

/**
 * Estimate rendered SVG text width in pixels without DOM measurement.
 * Wide CJK / fullwidth / astral characters count ~1.74x Latin characters.
 */
export function estimateTextWidth(text: string, fontSize = 11): number {
  if (!text) return 0
  let w = 0
  for (const ch of text) w += charWidth(ch, fontSize)
  return w
}

/**
 * Truncate text with a trailing ellipsis (`…`) so its estimated pixel width
 * stays within `maxWidthPx` at `fontSize`. Iterates Unicode code points so
 * surrogate pairs are never split.
 */
export function truncateToWidth(text: string, maxWidthPx: number, fontSize = 11): string {
  if (!text || maxWidthPx <= 0) return ''
  if (estimateTextWidth(text, fontSize) <= maxWidthPx) return text
  const ellipsisW = charWidth('…', fontSize)
  if (maxWidthPx <= ellipsisW) return '…'
  const budget = maxWidthPx - ellipsisW
  let out = ''
  let w = 0
  for (const ch of text) {
    const cw = charWidth(ch, fontSize)
    if (w + cw > budget) break
    out += ch
    w += cw
  }
  const trimmed = out.trimEnd()
  return trimmed ? `${trimmed}…` : '…'
}

/**
 * Compute an integer tick stride `>= 1` so rendered labels separated by
 * `pitchPx` maintain at least `minGapPx` of clear space between adjacent ticks.
 */
export function computeTickStep(count: number, pitchPx: number, minGapPx: number): number {
  if (count <= 1 || minGapPx <= 0) return 1
  if (pitchPx <= 0) return Math.max(1, count)
  return Math.max(1, Math.ceil(minGapPx / pitchPx))
}
