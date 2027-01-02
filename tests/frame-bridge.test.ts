import { describe, expect, it } from 'vitest'
import { BridgeGuard, formatFormSubmission, readFrameMessage } from '../client-src/bridge.ts'
import { CLOSED_POLICY, DEFAULT_POLICY, PENDING_POLICY, policyFromMeta } from '../client-src/policy.ts'
import { buildFrameDocument, codePayload, contentSecurityPolicy, escapeForRawText, jsonForScript, safeOrigins } from '../client-src/widget/frame.ts'

const theme = { '--ui-text': '#111', '--ui-bad': 'x', '--ui-evil': 'red;}</style><script>' }

describe('frame document', () => {
  it('builds a CSP from https origins only and blocks network by default', () => {
    expect(safeOrigins(['https://esm.sh/x', 'http://a.com', 'javascript:alert(1)', 'nope', 'https://esm.sh'])).toEqual(['https://esm.sh'])
    const csp = contentSecurityPolicy(DEFAULT_POLICY)
    expect(csp).toMatch(/default-src 'none'/)
    expect(csp).toMatch(/connect-src 'none'/)
    expect(csp).toMatch(/script-src 'unsafe-inline' 'unsafe-eval' blob: https:\/\/esm\.sh https:\/\/cdn\.jsdelivr\.net/)
    expect(contentSecurityPolicy({ ...DEFAULT_POLICY, allowNetwork: true })).toMatch(/connect-src https:\/\/esm\.sh/)
    expect(contentSecurityPolicy({ ...DEFAULT_POLICY, cdn: [], allowNetwork: true })).toMatch(/connect-src 'none'/)
  })

  it('keeps generated text from escaping its element', () => {
    expect(escapeForRawText('a</style><script>', 'style')).toBe('a<\\/style><script>')
    expect(jsonForScript({ x: '</script><b>' })).not.toMatch(/<\/script/)
    expect(JSON.parse(jsonForScript({ x: '</script> ' }))).toEqual({ x: '</script> ' })
  })

  it('embeds code only in final mode and filters theme declarations', () => {
    const base = { token: 'tok', css: 'p{}', html: '<p>hi</p>', jsFunctions: 'function f(){}', jsExpressions: ['f()'], theme, policy: DEFAULT_POLICY }
    const final = buildFrameDocument({ ...base, mode: 'final' })
    expect(final).toContain('<div id="ui-root"><p>hi</p></div>')
    expect(final).toContain('id="ui-code"')
    expect(final).toContain('"tok"')
    expect(final).toContain('--ui-text:#111;')
    expect(final).not.toContain('--ui-evil')
    expect(final).toContain('<script type="importmap">')
    const preview = buildFrameDocument({ ...base, mode: 'preview', html: '' })
    expect(preview).not.toContain('id="ui-code"')
    expect(buildFrameDocument({ ...base, mode: 'final', policy: { ...DEFAULT_POLICY, cdn: [] } })).not.toContain('importmap')
  })
})

describe('frame runtime', () => {
  const base = { token: 'tok', css: '', html: '<p>x</p>', policy: DEFAULT_POLICY }
  it('carries the color scheme, persisted state and the UI runtime', () => {
    const dark = buildFrameDocument({ ...base, mode: 'final', theme: { '--ui-text': '#eee', '--ui-scheme': 'dark' }, state: { controls: { r: '2' } } })
    expect(dark).toContain('color-scheme:dark;')
    expect(dark).toContain('doc.dataset.theme = "dark"')
    expect(dark).toContain('"state":{"controls":{"r":"2"}}')
    expect(dark).toContain('window.UI')
    expect(dark).toContain('prefers-reduced-motion')
    const light = buildFrameDocument({ ...base, mode: 'preview', theme: {} })
    expect(light).toContain('color-scheme:light;')
    expect(light).not.toContain('id="ui-code"')
  })

  it('emits a bootstrap that is valid JavaScript', () => {
    const doc = buildFrameDocument({ ...base, mode: 'final', theme: {} })
    const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]!)
    const bootstrap = scripts.find(s => s.includes('window.UI'))!
    expect(() => new Function(bootstrap)).not.toThrow()
    expect(bootstrap).toContain('/rgba?\\(([\\d.]+)')
    expect(bootstrap).toContain('[21,21,23,1]')
    expect(bootstrap).toContain('[255,255,255,1]')
  })

  it('builds the code payload a preview frame is finalized with', () => {
    expect(codePayload({ jsFunctions: 'function f(){}', jsExpressions: ['f()'] })).toEqual({ functions: 'function f(){}', expressions: ['f()'], state: null })
  })
})

describe('bridge guard', () => {
  it('refuses sends during the arm window, then rate-limits', () => {
    let now = 1000
    const guard = new BridgeGuard({ policy: DEFAULT_POLICY, now: () => now })
    expect(() => guard.admitPrompt('hi')).toThrow(/user action/)
    now += 1000
    expect(guard.admitPrompt('  hi  ')).toBe('hi')
    expect(() => guard.admitPrompt('again')).toThrow(/too often/)
    now += 2000
    expect(guard.admitPrompt('again')).toBe('again')
  })

  it('validates text and links', () => {
    const guard = new BridgeGuard({ policy: { ...DEFAULT_POLICY, sendPromptMaxChars: 5, openLinkOrigins: ['https://ok.dev'] }, armDelayMs: 0 })
    expect(() => guard.admitPrompt('')).toThrow(/non-empty/)
    expect(() => guard.admitPrompt('123456')).toThrow(/exceeds 5/)
    expect(() => guard.admitLink('http://ok.dev')).toThrow(/https/)
    expect(() => guard.admitLink('https://evil.dev')).toThrow(/not an allowed origin/)
    expect(() => guard.admitLink('https://user:pass@ok.dev/a')).toThrow(/credentials/)
    expect(() => guard.admitLink('https://user@ok.dev/a')).toThrow(/credentials/)
    expect(() => guard.admitLink('https://:pass@ok.dev/a')).toThrow(/credentials/)
    expect(() => guard.admitLink(null)).toThrow(/absolute https URL/)
    expect(() => guard.admitLink(undefined)).toThrow(/absolute https URL/)
    expect(() => guard.admitLink(123)).toThrow(/absolute https URL/)
    expect(() => guard.admitLink({})).toThrow(/absolute https URL/)
    expect(() => guard.admitLink({ toString() { throw new Error('boom') } })).toThrow(/absolute https URL/)
    expect(() => guard.admitLink(Symbol('bad'))).toThrow(/absolute https URL/)
    expect(guard.admitLink('https://ok.dev/a?b=1')).toBe('https://ok.dev/a?b=1')
    const pendingGuard = new BridgeGuard({ policy: PENDING_POLICY, armDelayMs: 0 })
    expect(() => pendingGuard.admitLink('https://ok.dev/a')).toThrow(/not allowed/)
    const closedGuard = new BridgeGuard({ policy: CLOSED_POLICY, armDelayMs: 0 })
    expect(() => closedGuard.admitLink('https://ok.dev/a')).toThrow(/not allowed/)
  })

  it('refuses openLink during the arm window, rate-limits bursts, and tracks lastLink independently from lastSend', () => {
    let now = 1000
    const guard = new BridgeGuard({ policy: DEFAULT_POLICY, now: () => now })
    expect(() => guard.admitLink('https://example.com/a')).toThrow(/user action/)
    now += 1000
    expect(guard.admitLink('https://example.com/a')).toBe('https://example.com/a')
    // Clicking a link must not rate-limit a subsequent sendPrompt call.
    expect(guard.admitPrompt('hello')).toBe('hello')
    // Rapid repeated openLink is rate-limited.
    expect(() => guard.admitLink('https://example.com/b')).toThrow(/too often/)
    now += 2000
    // Sending a prompt must not rate-limit a subsequent openLink call.
    expect(guard.admitPrompt('world')).toBe('world')
    expect(guard.admitLink('https://example.com/b')).toBe('https://example.com/b')
  })

  it('reads only well-formed messages carrying the frame token', () => {
    expect(readFrameMessage({ __diui: 'x', type: 'ready' }, 'tok')).toBeUndefined()
    expect(readFrameMessage({ __diui: 'tok', type: 'resize', height: 'big' }, 'tok')).toBeUndefined()
    expect(readFrameMessage({ __diui: 'tok', type: 'resize', height: 300 }, 'tok')).toEqual({ type: 'resize', height: 300 })
    expect(readFrameMessage({ __diui: 'tok', type: 'rpc', id: 1, method: 'sendPrompt', params: { text: 'a' } }, 'tok'))
      .toEqual({ type: 'rpc', id: 1, method: 'sendPrompt', params: { text: 'a' } })
    expect(readFrameMessage('junk', 'tok')).toBeUndefined()
    expect(readFrameMessage({ __diui: 'tok', type: 'ready', final: true }, 'tok')).toEqual({ type: 'ready', final: true })
    expect(readFrameMessage({ __diui: 'tok', type: 'state', state: { a: 1 } }, 'tok')).toEqual({ type: 'state', state: { a: 1 } })
    expect(readFrameMessage({ __diui: 'tok', type: 'state', state: [1] }, 'tok')).toBeUndefined()
    expect(readFrameMessage({ __diui: 'tok', type: 'state', state: { a: 1 } }, 'other')).toBeUndefined()
  })

  it('formats form submissions and reads policy meta defensively', () => {
    expect(formatFormSubmission('Trip', undefined, { days: 3 })).toBe('Form "Trip" submitted:\n{\n  "days": 3\n}')
    expect(formatFormSubmission(undefined, 'Plan it:', {})).toBe('Plan it:\n{}')
    expect(policyFromMeta(undefined)).toBe(CLOSED_POLICY)
    expect(policyFromMeta(null)).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ ok: true })).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ policy: null })).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ policy: [] })).toBe(CLOSED_POLICY)
    expect(policyFromMeta({ policy: 'bad' })).toBe(CLOSED_POLICY)
    // Empty, partial, or invalid-typed policy fields fail closed per capability.
    expect(policyFromMeta({ policy: {} })).toMatchObject({
      cdn: [],
      allowNetwork: false,
      openLinkOrigins: [],
      allowOpenLink: false,
      mapTiles: null,
      allowMedia: false,
      mediaOrigins: [],
      closed: true,
    })
    expect(policyFromMeta({ policy: { maxHeight: 900, cdn: 'x' } })).toMatchObject({
      maxHeight: 900,
      cdn: [],
      allowNetwork: false,
      openLinkOrigins: [],
      allowOpenLink: false,
      allowMedia: false,
      closed: true,
    })
    expect(policyFromMeta({ policy: { openLinkOrigins: 'https://only.example' } })).toMatchObject({
      openLinkOrigins: [],
      allowOpenLink: false,
    })
    expect(policyFromMeta({ policy: { openLinkOrigins: [] } }).allowOpenLink).toBeUndefined()
    expect(policyFromMeta({ policy: { allowMedia: true, mediaOrigins: 'https://only.example' } })).toMatchObject({
      allowMedia: false,
      mediaOrigins: [],
      closed: true,
    })
    expect(policyFromMeta({ policy: { allowMedia: false } })).toMatchObject({
      allowMedia: false,
      mediaOrigins: [],
    })
    expect(policyFromMeta({ policy: { allowMedia: false } }).closed).toBeUndefined()
    // Historical v0.1.0 Host clientPolicy() shape (cdn, allowNetwork, maxHeight, sendPromptMaxChars, openLinkOrigins).
    const v01 = policyFromMeta({
      policy: {
        cdn: ['https://esm.sh'],
        allowNetwork: false,
        maxHeight: 2400,
        sendPromptMaxChars: 4000,
        openLinkOrigins: [],
      },
    })
    expect(v01).toMatchObject({
      cdn: ['https://esm.sh'],
      allowNetwork: false,
      maxHeight: 2400,
      sendPromptMaxChars: 4000,
      openLinkOrigins: [],
      allowMedia: false,
      closed: true,
    })
    expect(v01.allowOpenLink).toBeUndefined()
  })
})
