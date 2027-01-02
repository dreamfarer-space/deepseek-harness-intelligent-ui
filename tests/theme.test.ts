// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { STYLES } from '../client-src/styles.ts'
import { readTheme, THEME_TOKEN_MAP, themeBgRgba, themePalette, themeTokenCss, type ThemeScheme } from '../client-src/theme.ts'
import { BASE_CSS, themeCss } from '../client-src/widget/frame.ts'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseHexRgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) throw new Error(`Expected 6-digit hex color, received: ${hex}`)
  const n = m[1]!
  return [
    parseInt(n.slice(0, 2), 16),
    parseInt(n.slice(2, 4), 16),
    parseInt(n.slice(4, 6), 16),
  ]
}

/** WCAG 2.2 relative luminance per https://www.w3.org/TR/WCAG22/#dfn-relative-luminance */
function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map(channel => {
    const s = channel / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** WCAG 2.2 contrast ratio (L1 + 0.05) / (L2 + 0.05) */
function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function mixHex(fg: string, bg: string, fgRatio: number): string {
  const [fr, fgC, fb] = parseHexRgb(fg)
  const [br, bgC, bb] = parseHexRgb(bg)
  const blend = (a: number, b: number) => Math.round(a * fgRatio + b * (1 - fgRatio)).toString(16).padStart(2, '0')
  return `#${blend(fr, br)}${blend(fgC, bgC)}${blend(fb, bb)}`
}

afterEach(() => {
  document.body.removeAttribute('style')
  document.documentElement.removeAttribute('style')
})

describe('theme bridge', () => {
  it('reads DSH tokens from <body> and prefers the blue business accent', () => {
    document.body.style.setProperty('--dsw-alias-bg-base', '#fff')
    document.body.style.setProperty('--dsw-alias-brand-primary', '#0f1115')
    document.body.style.setProperty('--dsw-alias-state-business-primary', '#4176e6')
    document.body.style.setProperty('--dsw-alias-bg-module-platform', '#f5f6f7')
    const theme = readTheme()
    expect(theme['--ui-scheme']).toBe('light')
    expect(theme['--ui-accent']).toBe('#4176e6')
    expect(theme['--ui-surface']).toBe('#f5f6f7')
  })

  it('switches to dark tokens and fallbacks for a dark page', () => {
    document.body.style.setProperty('--dsw-alias-bg-base', '#151517')
    document.body.style.setProperty('--dsw-alias-bg-module-platform', '#353638')
    document.body.style.setProperty('--dsw-alias-bg-layer-1', '#232324')
    const theme = readTheme()
    expect(theme['--ui-scheme']).toBe('dark')
    expect(theme['--ui-surface']).toBe('#232324')
    expect(theme['--ui-text']).toBe('#f9fafb')
    expect(themeCss(theme)).toContain('color-scheme:dark;')
  })

  it('preserves --dsh-font-mono fallback when --ds-font-family-code is unset', () => {
    document.body.style.setProperty('--dsh-font-mono', '"JetBrains Mono", monospace')
    const theme = readTheme()
    expect(theme['--ui-mono']).toBe('"JetBrains Mono", monospace')
  })

  it('detects scoped dark mode from ancestor data-theme or .dark markers', () => {
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-theme', 'dark')
    const inner = document.createElement('div')
    wrapper.append(inner)
    document.body.append(wrapper)
    try {
      const theme = readTheme(document, inner)
      expect(theme['--ui-scheme']).toBe('dark')
      expect(theme['--ui-bg']).toBe('#151517')
      expect(theme['--ui-surface']).toBe('#232324')
      expect(theme['--ui-text']).toBe('#f9fafb')
      expect(themeCss(theme)).toContain('--ui-text:#f9fafb;')
      expect(themeCss(theme)).toContain('color-scheme:dark;')

      wrapper.removeAttribute('data-theme')
      wrapper.classList.add('dark')
      expect(readTheme(document, inner)['--ui-scheme']).toBe('dark')

      // Inherited scoped `color-scheme: dark` still applies even when the iframe resets `color-scheme: normal`
      wrapper.classList.remove('dark')
      wrapper.style.colorScheme = 'dark'
      inner.style.colorScheme = 'normal'
      expect(readTheme(document, inner)['--ui-scheme']).toBe('dark')
    } finally {
      wrapper.remove()
    }
  })

  it('falls back to document-level data-theme and body tokens when reading a scoped or detached element', () => {
    document.documentElement.setAttribute('data-theme', 'dark')
    document.body.style.setProperty('--dsw-alias-label-primary', '#e5e7eb')
    const detached = document.createElement('div')
    try {
      const theme = readTheme(document, detached)
      expect(theme['--ui-scheme']).toBe('dark')
      expect(theme['--ui-text']).toBe('#e5e7eb')
    } finally {
      document.documentElement.removeAttribute('data-theme')
    }
  })
})

describe('WCAG 2.2 AA theme palette contrast and SSOT parity', () => {
  const schemes: readonly ThemeScheme[] = ['light', 'dark']
  const foregroundTokens = ['--ui-text', '--ui-muted', '--ui-accent', '--ui-success', '--ui-warning', '--ui-error'] as const
  const surfaceTokens = ['--ui-bg', '--ui-surface'] as const
  const badgeBackgroundTokens = ['--ui-accent', '--ui-success', '--ui-error'] as const
  const badgeTintTokens = ['--ui-accent', '--ui-success', '--ui-warning', '--ui-error'] as const

  it.each(schemes)('meets >= 4.5:1 contrast for all %s foreground tokens on --ui-bg and --ui-surface', scheme => {
    const palette = themePalette(scheme)
    expect(palette['--ui-scheme']).toBe(scheme)
    for (const surface of surfaceTokens) {
      for (const fg of foregroundTokens) {
        const ratio = contrastRatio(palette[fg]!, palette[surface]!)
        expect(ratio, `${scheme} ${fg} (${palette[fg]}) on ${surface} (${palette[surface]})`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it.each(schemes)('meets >= 4.5:1 contrast for %s low-saturation tinted badges', scheme => {
    const palette = themePalette(scheme)
    const neutralBg = mixHex(palette['--ui-text']!, palette['--ui-bg']!, 0.07)
    expect(contrastRatio(palette['--ui-muted']!, neutralBg)).toBeGreaterThanOrEqual(4.5)
    for (const tok of badgeTintTokens) {
      const tintBg = mixHex(palette[tok]!, palette['--ui-bg']!, 0.08)
      const ratio = contrastRatio(palette[tok]!, tintBg)
      expect(ratio, `${scheme} badge ${tok} (${palette[tok]}) on 8% tint (${tintBg})`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(schemes)('meets >= 4.5:1 contrast for %s --ui-accent-text on filled semantic badges', scheme => {
    const palette = themePalette(scheme)
    for (const bg of badgeBackgroundTokens) {
      const ratio = contrastRatio(palette['--ui-accent-text']!, palette[bg]!)
      expect(ratio, `${scheme} --ui-accent-text (${palette['--ui-accent-text']}) on ${bg} (${palette[bg]})`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(schemes)('meets >= 4.5:1 contrast for %s prompt confirmation bar text and muted labels', scheme => {
    const palette = themePalette(scheme)
    const barBg = mixHex(palette['--ui-accent']!, palette['--ui-surface']!, 0.05)
    expect(contrastRatio(palette['--ui-text']!, barBg)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(palette['--ui-muted']!, barBg)).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps .diui styles aligned with THEME_TOKEN_MAP, dark overrides, and --dsh-font-mono fallback', () => {
    const diuiBlock = /\.diui\{([^}]+)\}/.exec(STYLES)?.[1] ?? ''
    expect(diuiBlock).toContain('background:var(--ui-bg);')
    expect(diuiBlock).toContain('color:var(--ui-text);')
    expect(diuiBlock).toContain('font-family:var(--ui-font);')
    expect(diuiBlock).toContain('--dsh-font-mono')
    for (const [token, candidates] of THEME_TOKEN_MAP) {
      const decl = new RegExp(`${token}\\s*:\\s*([^;]+);`).exec(diuiBlock)
      expect(decl, `missing ${token} in .diui`).not.toBeNull()
      for (const candidate of candidates) {
        expect(decl![1], `${token} should reference ${candidate}`).toContain(candidate)
      }
    }
    // Dark-mode host overrides must skip --dsw-alias-bg-module-platform for --ui-surface and provide dark fallbacks
    expect(STYLES).toContain('--ui-surface:var(--dsw-alias-bg-layer-1,#232324);')
    expect(STYLES).toContain('--ui-bg:var(--dsw-alias-bg-base,#151517);')
    expect(STYLES).toContain('@media (prefers-color-scheme:dark)')
  })

  it('generates nested CSS var() chains and RGBA fallbacks from THEME_TOKEN_MAP', () => {
    const autoCss = themeTokenCss('auto')
    expect(autoCss).toContain('--ui-muted:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,light-dark(#595f69,#adb2b8)));')
    expect(autoCss).toContain('--ui-border:var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,light-dark(#00000014,#ffffff14)));')
    expect(autoCss).toContain('--ui-accent:var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary,light-dark(#2b5fd9,#7aaaff)));')
    expect(autoCss).toContain('--ui-font:var(--dsw-font-family,var(--ds-font-family-sans,system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif));')
    expect(autoCss).toContain('--ui-mono:var(--ds-font-family-code,var(--dsh-font-mono,ui-monospace, SFMono-Regular, Consolas, "PingFang SC", "Noto Sans SC", monospace));')

    const lightCss = themeTokenCss('light')
    expect(lightCss).toContain('--ui-bg:var(--dsw-alias-bg-base,#ffffff);')
    expect(lightCss).toContain('--ui-surface:var(--dsw-alias-bg-module-platform,var(--dsw-alias-bg-layer-1,#f5f6f7));')

    const darkCss = themeTokenCss('dark')
    expect(darkCss).toContain('--ui-surface:var(--dsw-alias-bg-layer-1,#232324);')
    expect(darkCss).not.toContain('--dsw-alias-bg-module-platform')
    expect(darkCss).not.toContain('--ui-radius:')

    expect(themeBgRgba('light')).toEqual([255, 255, 255, 1])
    expect(themeBgRgba('dark')).toEqual([21, 21, 23, 1])
  })

  it('keeps client-src/styles.ts free of hand-maintained tokens and aligns primary buttons with widget/frame.ts', () => {
    const stylesSrc = readFileSync(path.join(rootDir, 'client-src/styles.ts'), 'utf8')
    expect(stylesSrc).not.toMatch(/^\s*--ui-[a-z-]+\s*:/m)
    expect(stylesSrc).not.toContain('--ds-font-family-code')
    expect(stylesSrc).not.toContain('--dsh-font-mono')

    const stylesPrimary = /\.diui-button\[data-variant=primary\](?!:)[^{]*\{([^}]+)\}/.exec(STYLES)?.[1]?.trim()
    const framePrimary = /button\.primary,button\[data-variant=primary\]\{([^}]+)\}/.exec(BASE_CSS)?.[1]?.trim()
    expect(stylesPrimary).toBe('background:var(--ui-text);border-color:var(--ui-text);color:var(--ui-bg)')
    expect(framePrimary).toBe(stylesPrimary)

    const stylesPrimaryHover = /\.diui-button\[data-variant=primary\]:hover:not\(:disabled\)[^{]*\{([^}]+)\}/.exec(STYLES)?.[1]?.trim()
    const framePrimaryHover = /button\.primary:hover:not\(:disabled\),button\[data-variant=primary\]:hover:not\(:disabled\)\{([^}]+)\}/.exec(BASE_CSS)?.[1]?.trim()
    expect(stylesPrimaryHover).toBe('background:var(--ui-text);border-color:var(--ui-text);opacity:.88')
    expect(framePrimaryHover).toBe(stylesPrimaryHover)
  })
})
