// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { JSDOM } from 'jsdom'
import { decodeStringPrefix, MAX_SCAN_DEPTH, parseArgs, scanPartialObject } from '../client-src/stream/partial-json.ts'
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

  it('caps recursion depth on deeply nested alternating input without stack overflow', () => {
    const deep = '{"a":['.repeat(5000)
    const scanned = scanPartialObject(deep)
    expect(Object.getPrototypeOf(scanned)).toBeNull()

    // Walk partialObject chain and confirm it terminates within MAX_SCAN_DEPTH.
    let levels = 0
    let cur = scanned.a
    while (cur?.partialObject) {
      expect(Object.getPrototypeOf(cur.partialObject)).toBeNull()
      levels++
      cur = cur.partialObject.a
    }
    expect(levels).toBeGreaterThan(0)
    expect(levels * 2).toBeLessThanOrEqual(MAX_SCAN_DEPTH)
    expect(cur?.complete).toBe(false)
    expect(cur?.partialObject).toBeUndefined()
  })

  it('scans 800-level unclosed nesting in linear time (< 20ms)', () => {
    const payload = '{"a":['.repeat(800)
    const t0 = performance.now()
    const scanned = scanPartialObject(payload)
    const elapsed = performance.now() - t0
    expect(elapsed).toBeLessThan(20)
    expect(scanned.a?.complete).toBe(false)
  })

  it('uses a null-prototype object and defines __proto__ as an own property', () => {
    const scanned = scanPartialObject('{"__proto__":{"polluted":1},"ok":true}')
    expect(Object.getPrototypeOf(scanned)).toBeNull()
    expect(Object.hasOwn(scanned, '__proto__')).toBe(true)
    expect(scanned['__proto__']).toEqual({ value: { polluted: 1 }, complete: true })
    expect(scanned.ok).toEqual({ value: true, complete: true })
    expect(scanned.constructor).toBeUndefined()
    expect(scanned.toString).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    // Nested partialObject inside arrays must also have null prototype.
    const nested = scanPartialObject('{"items":[{"__proto__":{"x":1},"k":"v')
    const partial = nested.items?.partialObject
    expect(partial).toBeDefined()
    expect(Object.getPrototypeOf(partial)).toBeNull()
    expect(Object.hasOwn(partial!, '__proto__')).toBe(true)
    expect(partial!.constructor).toBeUndefined()
  })

  it('rejects mismatched brackets and handles escaped quotes inside strings', () => {
    const mismatched = scanPartialObject('{"a":[1,2}')
    expect(mismatched.a?.complete).toBe(false)
    expect(mismatched.a?.value).toEqual([1, 2])

    const trailingAfterMismatch = scanPartialObject('{"a":[1,2},"b":3}')
    expect(trailingAfterMismatch.a?.complete).toBe(false)
    expect(trailingAfterMismatch.b).toBeUndefined()

    const malformedSlice = scanPartialObject('{"a":[1 2],"b":3}')
    expect(malformedSlice.a).toBeUndefined()
    expect(malformedSlice.b).toBeUndefined()

    const escaped = scanPartialObject('{"a":"hello \\"} ] \\\\ world","b":[{"c":"[}\\"\\\\"}]}')
    expect(escaped.a).toEqual({ value: 'hello "} ] \\ world', complete: true })
    expect(escaped.b).toEqual({ value: [{ c: '[}"\\' }], complete: true, completeItems: 1 })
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

function assertCleanReparse(raw: string): string {
  const sanitized = processPartialHtml(raw)
  const checkTree = (root: ParentNode) => {
    expect(root.querySelectorAll('script, style, base, link, meta, iframe, xmp, noembed, noframes, noscript').length).toBe(0)
    for (const el of root.querySelectorAll('*')) {
      for (const attr of Array.from(el.attributes)) {
        expect(attr.name.toLowerCase().startsWith('on')).toBe(false)
      }
      if (el.localName.toLowerCase() === 'template' && 'content' in el) {
        checkTree((el as HTMLTemplateElement).content)
      }
    }
  }
  for (const scriptingEnabled of [false, true]) {
    const dom = new JSDOM(
      `<div id="ui-root">${sanitized}</div>`,
      scriptingEnabled ? { runScripts: 'dangerously' } : undefined,
    )
    const root = dom.window.document.getElementById('ui-root')!
    checkTree(root)
  }
  return sanitized
}

describe('processPartialHtml', () => {
  it('drops an unfinished tag, entity, and comment', () => {
    expect(processPartialHtml('<div><span cla')).toBe('<div></div>')
    expect(processPartialHtml('<p>a &am')).toBe('<p>a </p>')
    expect(processPartialHtml('<p>a</p><!-- note')).toBe('<p>a</p>')
  })

  it('strips script/style/head blocks, even unterminated, and inline handlers', () => {
    expect(processPartialHtml('<p>a</p><script>alert(1)</script><b>b</b>')).toBe('<p>a</p><b>b</b>')
    expect(processPartialHtml('<p>a</p><style>p{color:red')).toBe('<p>a</p>')
    expect(processPartialHtml('<button onclick="x()" class=y>go</button>')).toBe('<button class="y">go</button>')
  })

  it('prevents nested tag reconstruction of script, style, and head blocks', () => {
    const nestedScript = assertCleanReparse('<scr<script></script>ipt>alert(1)</script>')
    expect(nestedScript.toLowerCase()).not.toContain('<script')
    expect(nestedScript.toLowerCase()).not.toContain('</script')

    const doubleOpen = assertCleanReparse('<<script></script>script>alert(1)</script>')
    expect(doubleOpen.toLowerCase()).not.toContain('<script')

    const nestedStyle = assertCleanReparse('<st<style></style>yle>body{display:none}</style>')
    expect(nestedStyle.toLowerCase()).not.toContain('<style')

    const nestedHead = assertCleanReparse('<he<head></head>ad><meta http-equiv="refresh"></head><p>ok</p>')
    expect(nestedHead.toLowerCase()).not.toContain('<head')
    expect(nestedHead).toContain('<p>ok</p>')

    const slashScript = assertCleanReparse('<script/src="https://example.com/a.js"></script><p>ok</p>')
    expect(slashScript).toBe('<p>ok</p>')
  })

  it('strips inline on* event handlers regardless of delimiter or casing', () => {
    expect(processPartialHtml('<img/onerror=alert(1) src=x>')).toBe('<img src="x">')
    expect(processPartialHtml('<img src="x"onload=alert(1)>')).toBe('<img src="x">')
    expect(processPartialHtml("<img src='x'ONERROR='alert(1)' alt='ok'>")).toBe('<img src="x" alt="ok">')
    expect(processPartialHtml('<div/onclick="a()" /onmouseover=b() data-id="1" aria-label="box">hi</div>'))
      .toBe('<div data-id="1" aria-label="box">hi</div>')
    expect(processPartialHtml('<button disabled onclick>go</button>')).toBe('<button disabled="">go</button>')
  })

  it('preserves valid widget HTML, SVG, and data-*/aria-* attributes while dropping unterminated tails', () => {
    const svg = '<svg viewBox="0 0 100 100" aria-label="chart"><path d="M0 0 L10 10" data-series="a"/></svg>'
    const sanitizedSvg = processPartialHtml(svg)
    const dom = new JSDOM(`<div id="ui-root">${sanitizedSvg}</div>`)
    const svgEl = dom.window.document.querySelector('svg')!
    const pathEl = dom.window.document.querySelector('path')!
    expect(svgEl.getAttribute('viewBox')).toBe('0 0 100 100')
    expect(svgEl.getAttribute('aria-label')).toBe('chart')
    expect(pathEl.getAttribute('d')).toBe('M0 0 L10 10')
    expect(pathEl.getAttribute('data-series')).toBe('a')

    expect(processPartialHtml('<div data-x="1">ok</div><img src="unterminated')).toBe('<div data-x="1">ok</div>')
    expect(processPartialHtml('<p>price &amp; tax &#x1f')).toBe('<p>price &amp; tax </p>')
  })

  it('drops HTML5 comments including abrupt empty and bang terminators without bypassing sanitization', () => {
    assertCleanReparse('<!--><script>alert(1)</script>-->')
    assertCleanReparse('<!---><img src=x onerror=alert(1)>-->')
    assertCleanReparse('<!-- x --!><img src=x onerror=alert(1)>-->')
    assertCleanReparse('<!----!><img src=x onerror=alert(1)>-->')
    expect(processPartialHtml('<!-- normal comment --><p>ok</p>')).toBe('<p>ok</p>')
    expect(processPartialHtml('<p>a</p><!---')).toBe('<p>a</p>')
    expect(processPartialHtml('<p>a</p><!---!>')).toBe('<p>a</p>')
  })

  it('handles RCDATA/RAWTEXT elements, closing-tag attributes, and preserves textarea text without breakout', () => {
    assertCleanReparse('<textarea><!--</textarea><img src=x onerror=alert(1)>-->')
    assertCleanReparse('<textarea><a title="</textarea><script>alert(1)</script>"></a></textarea>')
    assertCleanReparse('<title><a title="</title><script>alert(1)</script>"></title>')
    assertCleanReparse('<noscript><a title="</noscript><img src=x onerror=alert(1)>"></noscript>')
    assertCleanReparse('<xmp><a title="</xmp><img src=x onerror=alert(1)>"></xmp>')
    assertCleanReparse('<iframe onload="alert(1)"><a title="</iframe><script>alert(1)</script>"></iframe>')
    assertCleanReparse('<noembed><a title="</noembed><img src=x onerror=alert(1)>"></noembed>')
    assertCleanReparse('<noframes><a title="</noframes><img src=x onerror=alert(1)>"></noframes>')

    // Normal content inside RCDATA must preserve exact text value when parsed in DOM.
    const textareaOut = processPartialHtml('<textarea><b class = "example">draft</b></textarea>')
    const dom = new JSDOM(`<div id="ui-root">${textareaOut}</div>`)
    expect(dom.window.document.querySelector('textarea')?.value).toBe('<b class = "example">draft</b>')

    // Closing tag containing `>` inside a quoted attribute must not emit stray `">`.
    expect(processPartialHtml('<textarea>draft</textarea data-x=">"><p>ready</p>'))
      .toBe('<textarea>draft</textarea><p>ready</p>')

    // Unterminated forbidden RAWTEXT at the streaming tail is removed cleanly.
    expect(processPartialHtml('<p>hi</p><noscript>fallback')).toBe('<p>hi</p>')
  })

  it('sanitizes foreign namespaces (<svg> and <math>) and preserves self-closing foreign <title/>', () => {
    assertCleanReparse('<svg><title><img src=x onerror=alert(1)></title></svg>')
    assertCleanReparse('<svg><title><script>alert(1)</script></title></svg>')
    assertCleanReparse('<svg><title><style>body{color:red}</style></title></svg>')
    assertCleanReparse('<svg><textarea><img src=x onerror=alert(1)></textarea></svg>')
    assertCleanReparse('<svg><xmp><img src=x onerror=alert(1)></xmp></svg>')
    assertCleanReparse('<svg><noscript><img src=x onerror=alert(1)></noscript></svg>')
    assertCleanReparse('<math><title><img src=x onerror=alert(1)></title></math>')
    assertCleanReparse('<svg><script>alert(1)</script></svg>')
    assertCleanReparse('<svg><style>body{color:red}</style></svg>')

    // Self-closing <title/> inside <svg> and <math> must not truncate subsequent content.
    const svgOut = assertCleanReparse('<svg><title/><circle r="5"/></svg><p>ready</p>')
    const svgDom = new JSDOM(`<div id="ui-root">${svgOut}</div>`)
    expect(svgDom.window.document.querySelector('svg circle')?.getAttribute('r')).toBe('5')
    expect(svgDom.window.document.querySelector('p')?.textContent).toBe('ready')

    const mathOut = assertCleanReparse('<math><title/><mi>x</mi></math><p>ready</p>')
    const mathDom = new JSDOM(`<div id="ui-root">${mathOut}</div>`)
    expect(mathDom.window.document.querySelector('math mi')?.textContent).toBe('x')
    expect(mathDom.window.document.querySelector('p')?.textContent).toBe('ready')
  })

  it('removes <iframe srcdoc>, sanitizes nested <template>, resists DOM clobbering and mXSS', () => {
    const iframeOut = assertCleanReparse(
      '<iframe srcdoc="<script>alert(1)</script><img src=x onerror=alert(1)>"></iframe><p>safe</p>',
    )
    expect(iframeOut).toBe('<p>safe</p>')

    assertCleanReparse('<template><script>alert(1)</script><img src=x onerror=alert(1)></template>')
    const nestedTemplateOut = assertCleanReparse(
      '<div><template><script>alert(1)</script><img src=x onerror=alert(1)><span>ok</span></template></div>',
    )
    expect(nestedTemplateOut).toContain('<span>ok</span>')
    assertCleanReparse(
      '<form onclick="alert(1)"><input name="attributes"><input name="remove"><input name="childNodes"><input name="localName"><img src=x onerror=alert(1)></form>',
    )
    assertCleanReparse(
      '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
    )
    assertCleanReparse(
      '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>',
    )
    assertCleanReparse('<svg><desc><![CDATA[</desc><script>alert(1)</script>]]></svg>')
  })

  it('treats slash as a tag name delimiter in closing tags', () => {
    expect(processPartialHtml('</script/x><p>ok</p>')).toBe('<p>ok</p>')
    expect(processPartialHtml('</style/x><p>ok</p>')).toBe('<p>ok</p>')
    expect(processPartialHtml('</head/x><p>ok</p>')).toBe('<p>ok</p>')
    expect(processPartialHtml('<div>ok</div/x>')).toBe('<div>ok</div>')
  })

  it('discards <head> metadata (link/meta/base/title), strips leading <noscript>, and ignores leading <frameset>', () => {
    const headOut = assertCleanReparse(
      '<head><title>Widget Title</title><link rel="stylesheet" href="/theme.css"><meta http-equiv="refresh" content="0"><base href="https://evil.test/"></head><p>Ready</p>',
    )
    expect(headOut).toBe('<p>Ready</p>')

    const bodyHeadOut = assertCleanReparse(
      '<p>a</p><head><title>T</title><link rel="stylesheet" href="/theme.css"><meta http-equiv="refresh" content="0"><base href="https://evil.test/"></head><p>b</p>',
    )
    expect(bodyHeadOut).toBe('<p>a</p><p>b</p>')

    // Preserve foreign <svg><title> while stripping HTML <title>.
    const svgTitleOut = assertCleanReparse('<head><title>Doc</title></head><svg><title>Chart</title><circle r="4"/></svg>')
    expect(svgTitleOut).toBe('<svg><title>Chart</title><circle r="4"></circle></svg>')

    // Leading <noscript> fallback content must not leak into the visible preview.
    expect(assertCleanReparse('<noscript><p>Enable JavaScript</p></noscript><main>Ready</main>'))
      .toBe('<main>Ready</main>')
    expect(
      assertCleanReparse(
        '<noscript><img src="https://example.com/a.png" onerror="alert(1)"></noscript><main>Ready</main>',
      ),
    ).toBe('<main>Ready</main>')

    // Leading <frameset> must not wipe out subsequent body content.
    expect(assertCleanReparse('<frameset></frameset><p>Ready</p>')).toBe('<p>Ready</p>')

    const colOut = assertCleanReparse('<col><p>Ready</p>')
    expect(colOut).toContain('<p>Ready</p>')
  })

  it('preserves leading newlines in <textarea>, <pre>, and <listing> across re-parsing', () => {
    const textareaOut = processPartialHtml('<textarea>\n\nline</textarea>')
    const textareaDom = new JSDOM(`<div id="ui-root">${textareaOut}</div>`)
    expect(textareaDom.window.document.querySelector('textarea')?.value).toBe('\nline')

    const preOut = processPartialHtml('<pre>\n\nline</pre>')
    const preDom = new JSDOM(`<div id="ui-root">${preOut}</div>`)
    expect(preDom.window.document.querySelector('pre')?.textContent).toBe('\nline')

    const singleNewlineOut = processPartialHtml('<textarea>\nline</textarea>')
    const singleDom = new JSDOM(`<div id="ui-root">${singleNewlineOut}</div>`)
    expect(singleDom.window.document.querySelector('textarea')?.value).toBe('line')
  })

  it('preserves valid custom element names containing dots and underscores, and long ampersand text', () => {
    expect(processPartialHtml('<chart-axis_v2 class="axis">Data</chart-axis_v2>'))
      .toBe('<chart-axis_v2 class="axis">Data</chart-axis_v2>')
    expect(processPartialHtml('<my.chart-card_1 data-k="v">OK</my.chart-card_1>'))
      .toBe('<my.chart-card_1 data-k="v">OK</my.chart-card_1>')

    expect(processPartialHtml('<p>Team &ResearchAndDevelopment'))
      .toBe('<p>Team &amp;ResearchAndDevelopment</p>')
  })

  it('handles non-DOM fallback without stripping body prose or missing adjacent event attributes', () => {
    const origDOMParser = globalThis.DOMParser
    const origDoc = globalThis.document
    try {
      // @ts-expect-error testing non-DOM fallback branch
      globalThis.DOMParser = undefined
      // @ts-expect-error testing non-DOM fallback branch
      globalThis.document = undefined
      expect(processPartialHtml('<p>Turn on the monitor</p>')).toBe('<p>Turn on the monitor</p>')
      const imgOut = processPartialHtml('<img onclick="x"onload="y" src=z>')
      expect(imgOut.toLowerCase()).not.toContain('onclick')
      expect(imgOut.toLowerCase()).not.toContain('onload')
      expect(imgOut).toContain('src=z')
    } finally {
      globalThis.DOMParser = origDOMParser
      globalThis.document = origDoc
    }
  })

  it('strips dangerous javascript: and vbscript: URL protocols across DOM and non-DOM paths while preserving safe URLs', () => {
    const dangerousCases: Array<{ input: string; attr: string; probe: string }> = [
      {
        input: '<a href="javascript:void(0)" data-probe="preview-js-uri">Click</a>',
        attr: 'href',
        probe: 'preview-js-uri',
      },
      {
        input: '<a href="JaVaScRiPt:alert(1)" data-probe="mixed-case">Click</a>',
        attr: 'href',
        probe: 'mixed-case',
      },
      {
        input: '<a href="&#106;avascript:void(0)" data-probe="preview-js-entity">Click</a>',
        attr: 'href',
        probe: 'preview-js-entity',
      },
      {
        input: '<a href="&#x6a;avascript:void(0)" data-probe="hex-entity">Click</a>',
        attr: 'href',
        probe: 'hex-entity',
      },
      {
        input: '<a href="&#106avascript:void(0)" data-probe="no-semi-entity">Click</a>',
        attr: 'href',
        probe: 'no-semi-entity',
      },
      {
        input: '<a href="javascript&colon;void(0)" data-probe="named-colon">Click</a>',
        attr: 'href',
        probe: 'named-colon',
      },
      {
        input: '<a href="java&Tab;script:void(0)" data-probe="named-tab">Click</a>',
        attr: 'href',
        probe: 'named-tab',
      },
      {
        input: '<map name="m"><area href="  \t\njavascript:void(0)" data-probe="preview-area-js" alt="go"></map>',
        attr: 'href',
        probe: 'preview-area-js',
      },
      {
        input: '<a href="\u0001\u000bjava\tscript:void(0)" data-probe="ctrl-chars">Click</a>',
        attr: 'href',
        probe: 'ctrl-chars',
      },
      {
        input: '<svg><a xlink:href="javascript:void(0)" data-probe="preview-svg-xlink"><text>Click</text></a></svg>',
        attr: 'xlink:href',
        probe: 'preview-svg-xlink',
      },
      {
        input: '<a href="vbscript:msgbox(1)" data-probe="vbs">Click</a>',
        attr: 'href',
        probe: 'vbs',
      },
      {
        input: '<form action="javascript:void(0)" data-probe="form-action"><button formaction="javascript:void(0)" data-probe="btn-formaction">Go</button></form>',
        attr: 'action',
        probe: 'form-action',
      },
      {
        input: '<img src="javascript:void(0)" data-probe="img-src" alt="x">',
        attr: 'src',
        probe: 'img-src',
      },
      {
        input: '<object data="javascript:void(0)" data-probe="obj-data"></object>',
        attr: 'data',
        probe: 'obj-data',
      },
      {
        input: '<video poster="javascript:void(0)" data-probe="vid-poster"></video>',
        attr: 'poster',
        probe: 'vid-poster',
      },
      {
        input: "<a href='javascript:void(0)' data-probe='single-quoted'>Click</a>",
        attr: 'href',
        probe: 'single-quoted',
      },
      {
        input: '<a href=javascript:void(0) data-probe="unquoted">Click</a>',
        attr: 'href',
        probe: 'unquoted',
      },
    ]

    const safeCases = [
      '<a href="https://example.com/docs?a=1&amp;b=2">HTTPS</a>',
      '<a href="http://example.com">HTTP</a>',
      '<a href="mailto:user@example.com">Mail</a>',
      '<a href="tel:+1234567890">Tel</a>',
      '<a href="/relative/path">Relative</a>',
      '<a href="#section-1">Anchor</a>',
      '<img src="data:image/png;base64,iVBORw0KGgo=" alt="pixel">',
      '<a href data-bool>Boolean href</a>',
    ]

    const verifyMode = (mode: 'dom' | 'no-dom') => {
      for (const { input, attr, probe } of dangerousCases) {
        const out = processPartialHtml(input)
        expect(out, `${mode} should keep probe ${probe}`).toContain(probe)
        const dom = new JSDOM(`<div id="ui-root">${out}</div>`)
        const root = dom.window.document.getElementById('ui-root')!
        for (const el of root.querySelectorAll('*')) {
          expect(el.getAttribute(attr), `${mode} should strip ${attr} for ${probe}`).toBeNull()
          expect(el.getAttribute('formaction'), `${mode} should strip formaction for ${probe}`).toBeNull()
        }
      }

      // Safe URLs and valueless boolean attributes must be preserved.
      const httpsOut = processPartialHtml(safeCases[0])
      expect(httpsOut).toContain('https://example.com/docs')
      expect(processPartialHtml(safeCases[1])).toContain('http://example.com')
      expect(processPartialHtml(safeCases[2])).toContain('mailto:user@example.com')
      expect(processPartialHtml(safeCases[3])).toContain('tel:+1234567890')
      expect(processPartialHtml(safeCases[4])).toContain('/relative/path')
      expect(processPartialHtml(safeCases[5])).toContain('#section-1')
      expect(processPartialHtml(safeCases[6])).toContain('data:image/png;base64,iVBORw0KGgo=')
      expect(processPartialHtml(safeCases[7])).toContain('href')
      expect(processPartialHtml(safeCases[7])).toContain('data-bool')
    }

    // 1. DOM path (also check DOM clobbering and nested <template>)
    verifyMode('dom')
    const clobbered = processPartialHtml(
      '<form action="javascript:alert(1)"><input name="attributes"><input name="action"><button formaction="javascript:alert(1)">Go</button></form>',
    )
    const clobberDom = new JSDOM(`<div id="ui-root">${clobbered}</div>`)
    expect(clobberDom.window.document.querySelector('form')?.getAttribute('action')).toBeNull()
    expect(clobberDom.window.document.querySelector('button')?.getAttribute('formaction')).toBeNull()

    const tplOut = processPartialHtml('<template><a href="javascript:void(0)">bad</a><a href="https://example.com">ok</a></template>')
    const tplDom = new JSDOM(`<div id="ui-root">${tplOut}</div>`)
    const tplLinks = tplDom.window.document.querySelector('template')!.content.querySelectorAll('a')
    expect(tplLinks[0]?.getAttribute('href')).toBeNull()
    expect(tplLinks[1]?.getAttribute('href')).toBe('https://example.com')

    // 2. Non-DOM fallback path
    const origDOMParser = globalThis.DOMParser
    const origDoc = globalThis.document
    try {
      // @ts-expect-error testing non-DOM fallback branch
      globalThis.DOMParser = undefined
      // @ts-expect-error testing non-DOM fallback branch
      globalThis.document = undefined
      verifyMode('no-dom')
    } finally {
      globalThis.DOMParser = origDOMParser
      globalThis.document = origDoc
    }
  })
})
