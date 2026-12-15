import { describe, expect, it } from 'vitest'
import { decodeStringPrefix, parseArgs, scanPartialObject } from '../client-src/stream/partial-json.ts'
import { processPartialHtml } from '../client-src/widget/partial-html.ts'

const FULL = JSON.stringify({
  title: 'Sine "wave"',
  initialHeight: 320,
  placeholderMessages: ['Drawing axes', 'Wiring sliders'],
  css: 'body{color:red}\n.a{}',
  html: '<div class="a">héllo 😀 <b>x</b></div>',
  jsFunctions: 'function go(){}',
  jsExpressions: ['go()', 'go(2)'],
})

describe('scanPartialObject', () => {
  it('never throws and agrees with JSON.parse on every prefix', () => {
    const full = JSON.parse(FULL) as Record<string, unknown>
    for (let i = 0; i <= FULL.length; i++) {
      const fields = scanPartialObject(FULL.slice(0, i))
      for (const [k, f] of Object.entries(fields)) {
        if (f.complete) expect(f.value).toEqual(full[k])
        else if (typeof f.value === 'string') expect((full[k] as string).startsWith(f.value)).toBe(true)
        else if (Array.isArray(f.value)) expect(full[k]).toEqual(expect.arrayContaining(f.value))
      }
    }
    const done = scanPartialObject(FULL)
    expect(Object.keys(done)).toEqual(Object.keys(full))
    expect(Object.values(done).every(f => f.complete)).toBe(true)
  })

  it('marks fields complete only once their value ends', () => {
    const cut = FULL.indexOf('"html"')
    const fields = scanPartialObject(FULL.slice(0, cut))
    expect(fields.css?.complete).toBe(true)
    expect(fields.html).toBeUndefined()
    const mid = scanPartialObject(FULL.slice(0, FULL.indexOf('héllo') + 3))
    expect(mid.html).toMatchObject({ complete: false, value: '<div class="a">hél' })
  })

  it('treats a number running to the end as incomplete', () => {
    expect(scanPartialObject('{"initialHeight": 32').initialHeight).toMatchObject({ complete: false })
    expect(scanPartialObject('{"initialHeight": 320,').initialHeight).toMatchObject({ complete: true, value: 320 })
  })

  it('exposes completed array items and the string tail', () => {
    const src = '{"jsExpressions": ["a()", "b(\\"x'
    const f = scanPartialObject(src).jsExpressions!
    expect(f).toMatchObject({ complete: false, value: ['a()'], completeItems: 1, partialItem: 'b("x' })
    const objs = scanPartialObject('{"root":"r","components":[{"id":"r","type":"Stack","children":["a"]},{"id":"a","ty')
    expect(objs.components?.value).toEqual([{ id: 'r', type: 'Stack', children: ['a'] }])
  })

  it('handles junk and non-objects', () => {
    expect(scanPartialObject('')).toEqual({})
    expect(scanPartialObject('[1,2]')).toEqual({})
    expect(scanPartialObject('{"a" 1}')).toEqual({})
    expect(parseArgs('[1]')).toBeUndefined()
    expect(parseArgs('{"a":1}')).toEqual({ a: 1 })
    expect(parseArgs('{"a":')).toBeUndefined()
  })
})

describe('decodeStringPrefix', () => {
  it('holds back cut escapes and lone surrogates', () => {
    expect(decodeStringPrefix('ab\\')).toBe('ab')
    expect(decodeStringPrefix('ab\\u00')).toBe('ab')
    expect(decodeStringPrefix('\\u00e9\\n\\t')).toBe('é\n\t')
    expect(decodeStringPrefix('x\\ud83d')).toBe('x')
    expect(decodeStringPrefix('x\\ud83d\\ude00')).toBe('x😀')
  })
})

describe('processPartialHtml', () => {
  it('drops an unfinished tag, entity, and comment', () => {
    expect(processPartialHtml('<div><span cla')).toBe('<div>')
    expect(processPartialHtml('<p>a &am')).toBe('<p>a ')
    expect(processPartialHtml('<p>a</p><!-- note')).toBe('<p>a</p>')
  })

  it('strips script/style/head blocks, even unterminated, and inline handlers', () => {
    expect(processPartialHtml('<p>a</p><script>alert(1)</script><b>b</b>')).toBe('<p>a</p><b>b</b>')
    expect(processPartialHtml('<p>a</p><style>p{color:red')).toBe('<p>a</p>')
    expect(processPartialHtml('<button onclick="x()" class=y>go</button>')).toBe('<button class=y>go</button>')
  })

  it('prevents nested tag reconstruction of script, style, and head blocks', () => {
    const nestedScript = processPartialHtml('<scr<script></script>ipt>alert(1)</script>')
    expect(nestedScript.toLowerCase()).not.toContain('<script')
    expect(nestedScript.toLowerCase()).not.toContain('</script')

    const doubleOpen = processPartialHtml('<<script></script>script>alert(1)</script>')
    expect(doubleOpen.toLowerCase()).not.toContain('<script')

    const nestedStyle = processPartialHtml('<st<style></style>yle>body{display:none}</style>')
    expect(nestedStyle.toLowerCase()).not.toContain('<style')

    const nestedHead = processPartialHtml('<he<head></head>ad><meta http-equiv="refresh"></head><p>ok</p>')
    expect(nestedHead.toLowerCase()).not.toContain('<head')
    expect(nestedHead).toContain('<p>ok</p>')

    const slashScript = processPartialHtml('<script/src="https://example.com/a.js"></script><p>ok</p>')
    expect(slashScript).toBe('<p>ok</p>')
  })

  it('strips inline on* event handlers regardless of delimiter or casing', () => {
    expect(processPartialHtml('<img/onerror=alert(1) src=x>')).toBe('<img src=x>')
    expect(processPartialHtml('<img src="x"onload=alert(1)>')).toBe('<img src="x">')
    expect(processPartialHtml("<img src='x'ONERROR='alert(1)' alt='ok'>")).toBe("<img src='x' alt='ok'>")
    expect(processPartialHtml('<div/onclick="a()" /onmouseover=b() data-id="1" aria-label="box">hi</div>'))
      .toBe('<div data-id="1" aria-label="box">hi</div>')
    expect(processPartialHtml('<button disabled onclick>go</button>')).toBe('<button disabled>go</button>')
  })

  it('preserves valid widget HTML, SVG, and data-*/aria-* attributes while dropping unterminated tails', () => {
    const svg = '<svg viewBox="0 0 100 100" aria-label="chart"><path d="M0 0 L10 10" data-series="a"/></svg>'
    expect(processPartialHtml(svg)).toBe(svg)
    expect(processPartialHtml('<div data-x="1">ok</div><img src="unterminated')).toBe('<div data-x="1">ok</div>')
    expect(processPartialHtml('<p>price &amp; tax &#x1f')).toBe('<p>price &amp; tax ')
  })
})
