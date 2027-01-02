/**
 * Theme bridge: map the host's design tokens onto the small `--ui-*`
 * vocabulary that widgets and catalog components use, and notify on changes.
 *
 * DSH Web defines its `--dsw-*` tokens on <body> (not <html>) and switches
 * light/dark by setting `color-scheme` on <html> (following the system theme
 * or the user's choice), so both elements are read and observed.
 */

export type ThemeScheme = 'light' | 'dark'

/**
 * `--ui-*` name → host token candidates (first non-empty wins), light and dark
 * fallbacks, and optional dark-scheme candidates when the best token differs.
 */
export const THEME_TOKEN_MAP: ReadonlyArray<readonly [string, readonly string[], string, string, (readonly string[])?]> = [
  ['--ui-bg', ['--dsw-alias-bg-base'], '#ffffff', '#151517'],
  ['--ui-surface', ['--dsw-alias-bg-module-platform', '--dsw-alias-bg-layer-1'], '#f5f6f7', '#232324', ['--dsw-alias-bg-layer-1']],
  ['--ui-text', ['--dsw-alias-label-primary'], '#0f1115', '#f9fafb'],
  ['--ui-muted', ['--dsw-alias-label-tertiary', '--dsw-alias-label-secondary'], '#595f69', '#adb2b8'],
  ['--ui-border', ['--dsw-alias-border-l2', '--dsw-alias-border-l1'], '#00000014', '#ffffff14'],
  ['--ui-accent', ['--dsw-alias-state-business-primary', '--dsw-alias-brand-primary'], '#2b5fd9', '#7aaaff'],
  ['--ui-accent-text', ['--dsw-alias-label-primary-inverted'], '#ffffff', '#151517'],
  ['--ui-success', ['--dsw-alias-state-success-primary'], '#157035', '#22c55e'],
  ['--ui-warning', ['--dsw-alias-state-warn-primary'], '#925200', '#f59e0b'],
  ['--ui-error', ['--dsw-alias-state-error-primary'], '#c41c1c', '#f25a5a'],
  ['--ui-radius', ['--dsw-radius-sm'], '8px', '8px'],
  ['--ui-font', ['--dsw-font-family', '--ds-font-family-sans'], 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif', 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'],
  ['--ui-mono', ['--ds-font-family-code', '--dsh-font-mono'], 'ui-monospace, SFMono-Regular, Consolas, "PingFang SC", "Noto Sans SC", monospace', 'ui-monospace, SFMono-Regular, Consolas, "PingFang SC", "Noto Sans SC", monospace'],
]

function parseHexRgb(color: string): [number, number, number] | undefined {
  const m = /^#([0-9a-f]{6})/i.exec(color) ?? /^#([0-9a-f]{3})\b/i.exec(color)
  if (!m) return undefined
  const hex = m[1]!.length === 3 ? m[1]!.split('').map(c => c + c).join('') : m[1]!
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ]
}

function cssVarChain(candidates: readonly string[], fallback: string): string {
  return candidates.reduceRight((acc, name) => `var(${name},${acc})`, fallback)
}

/**
 * Generate `--ui-*` CSS custom property declarations from `THEME_TOKEN_MAP`.
 * - `'auto'` emits all 13 tokens with `light-dark()` fallbacks where light/dark differ.
 * - `'light'` emits all 13 tokens with light fallbacks.
 * - `'dark'` emits dark-scheme overrides (using `darkCandidates` when specified) for tokens that differ in dark mode.
 */
export function themeTokenCss(scheme: 'auto' | ThemeScheme = 'auto'): string {
  const decls: string[] = []
  for (const [name, candidates, light, darkFallback, darkCandidates] of THEME_TOKEN_MAP) {
    if (scheme === 'dark') {
      if (light === darkFallback && !darkCandidates) continue
      decls.push(`${name}:${cssVarChain(darkCandidates ?? candidates, darkFallback)};`)
    } else if (scheme === 'light') {
      decls.push(`${name}:${cssVarChain(candidates, light)};`)
    } else {
      const fallback = light === darkFallback ? light : `light-dark(${light},${darkFallback})`
      decls.push(`${name}:${cssVarChain(candidates, fallback)};`)
    }
  }
  return decls.join('\n  ')
}

/** Resolve the built-in WCAG 2.2 AA `--ui-*` fallback palette for a scheme. */
export function themePalette(scheme: ThemeScheme): Record<string, string> {
  const dark = scheme === 'dark'
  const out: Record<string, string> = {}
  for (const [name, , light, darkFallback] of THEME_TOKEN_MAP) {
    out[name] = dark ? darkFallback : light
  }
  out['--ui-scheme'] = scheme
  return out
}

/** Opaque `[r, g, b, 1]` fallback background for `scheme`, derived from `THEME_TOKEN_MAP`. */
export function themeBgRgba(scheme: ThemeScheme): [number, number, number, number] {
  const bg = themePalette(scheme)['--ui-bg'] ?? (scheme === 'dark' ? '#151517' : '#ffffff')
  const rgb = parseHexRgb(bg)
  return rgb ? [rgb[0], rgb[1], rgb[2], 1] : (scheme === 'dark' ? [21, 21, 23, 1] : [255, 255, 255, 1])
}

function luminanceDark(color: string): boolean | undefined {
  const hexRgb = parseHexRgb(color)
  if (hexRgb) return 0.299 * hexRgb[0] + 0.587 * hexRgb[1] + 0.114 * hexRgb[2] < 128
  const rgb = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(color)
  if (rgb) return 0.299 * +rgb[1]! + 0.587 * +rgb[2]! + 0.114 * +rgb[3]! < 128
  return undefined
}

const THEME_ATTRS = ['data-theme', 'data-color-scheme', 'data-ds-theme'] as const

function explicitSchemeOn(node: Element | null | undefined): ThemeScheme | undefined {
  let cur: Element | null | undefined = node
  while (cur) {
    for (const attr of THEME_ATTRS) {
      const val = cur.getAttribute(attr)?.trim().toLowerCase()
      if (val === 'dark' || val === 'light') return val
    }
    if (cur.classList?.contains('dark')) return 'dark'
    cur = cur.parentElement
  }
  return undefined
}

function parseColorScheme(raw: string): boolean | undefined {
  if (/\bdark\b/.test(raw) && !/\blight\b/.test(raw)) return true
  if (/\blight\b/.test(raw) && !/\bdark\b/.test(raw)) return false
  return undefined
}

function readCustomProp(elStyle: CSSStyleDeclaration | undefined, baseStyle: CSSStyleDeclaration, prop: string): string {
  return elStyle?.getPropertyValue(prop).trim() || baseStyle.getPropertyValue(prop).trim()
}

/** Dark when an ancestor/page declares a dark theme or color-scheme, else by background luminance, else by system preference. */
export function isDarkScheme(doc: Document = document, el?: Element | null): boolean {
  const explicit = explicitSchemeOn(el) ?? (!el || !el.isConnected ? explicitSchemeOn(doc.body ?? doc.documentElement) : undefined)
  if (explicit) return explicit === 'dark'
  const elStyle = el ? getComputedStyle(el) : undefined
  if (el && elStyle) {
    const elScheme = parseColorScheme(elStyle.colorScheme || '')
    if (elScheme !== undefined) return elScheme
    // `.diui-frame` sets `color-scheme: normal` to keep iframes transparent,
    // masking an inherited scoped `color-scheme` on its parent container.
    if (el.parentElement) {
      const parentScheme = parseColorScheme(getComputedStyle(el.parentElement).colorScheme || '')
      if (parentScheme !== undefined) return parentScheme
    }
  }
  const rootScheme = parseColorScheme(getComputedStyle(doc.documentElement).colorScheme || '')
  if (rootScheme !== undefined) return rootScheme
  const baseStyle = getComputedStyle(doc.body ?? doc.documentElement)
  const byBg = luminanceDark(readCustomProp(elStyle, baseStyle, '--dsw-alias-bg-base'))
  if (byBg !== undefined) return byBg
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
}

/** Resolve the current `--ui-*` values from the host document (or a scoped element). */
export function readTheme(doc: Document = document, el?: Element | null): Record<string, string> {
  const elStyle = el ? getComputedStyle(el) : undefined
  const baseStyle = getComputedStyle(doc.body ?? doc.documentElement)
  const dark = isDarkScheme(doc, el)
  const out: Record<string, string> = {}
  for (const [name, candidates, light, darkFallback, darkCandidates] of THEME_TOKEN_MAP) {
    let value = ''
    for (const c of dark && darkCandidates ? darkCandidates : candidates) {
      value = readCustomProp(elStyle, baseStyle, c)
      if (value) break
    }
    out[name] = value || (dark ? darkFallback : light)
  }
  out['--ui-scheme'] = dark ? 'dark' : 'light'
  return out
}

/** CSS declarations for host-side catalog components (scoped to `.diui`). */
export function themeStyle(theme: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(theme)) if (k.startsWith('--ui-')) out[k] = v
  return out
}

/**
 * Observe host theme changes (including scoped theme wrappers around `el`).
 * @returns unsubscribe
 */
export function onThemeChange(listener: () => void, doc: Document = document, el?: Element | null): () => void {
  const obs = new MutationObserver(listener)
  const attributeFilter = ['class', 'style', 'data-theme', 'data-color-scheme', 'data-ds-theme', 'data-ds-theme-source']
  const observed = new Set<Element>()
  const watch = (target: Element | null | undefined) => {
    if (!target || observed.has(target)) return
    observed.add(target)
    obs.observe(target, { attributes: true, attributeFilter })
  }
  watch(doc.documentElement)
  watch(doc.body)
  let cur: Element | null | undefined = el
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    watch(cur)
    cur = cur.parentElement
  }
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined
  mq?.addEventListener?.('change', listener)
  return () => { obs.disconnect(); mq?.removeEventListener?.('change', listener) }
}
