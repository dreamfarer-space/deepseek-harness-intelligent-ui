/**
 * Make a streaming HTML prefix safe to morph into the preview frame.
 * Deterministic, zero-dependency HTML tokenizer state machine: drops trailing
 * unfinished tags/comments/entities, strips `<script>`, `<style>`, and `<head>`
 * elements in a single structural pass (preventing nested-tag reconstruction),
 * and strips all inline `on*` event handler attributes regardless of delimiter.
 */

const FORBIDDEN_ELEMENTS = new Set(['script', 'style', 'head'])
// HTML5 RCDATA (`textarea`, `title`) and RAWTEXT (`xmp`, `iframe`, `noembed`,
// `noframes`, `noscript`) elements whose content is consumed verbatim until
// the matching closing tag without scanning inner tags, attributes, or comments.
const RAW_TEXT_ELEMENTS = new Set([
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
])
const TRAILING_ENTITY_RE = /&(?:#[xX][0-9a-fA-F]*|#[0-9]*|[a-zA-Z][a-zA-Z0-9]{0,31})?$/

function isAsciiWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
}

function isAsciiAlpha(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

/**
 * Advance past the attributes of a start tag starting at `start` (just after
 * the tag name). Returns `null` if EOF is reached before the closing `>`.
 */
function parseStartTagTail(
  html: string,
  start: number,
  collectAttrs: boolean,
): { end: number; selfClosing: boolean; attrs: string[] } | null {
  const len = html.length
  const attrs: string[] = []
  let i = start
  let selfClosing = false

  while (i < len) {
    // Skip ASCII whitespace between attributes.
    while (i < len && isAsciiWhitespace(html[i]!)) i++
    if (i >= len) return null

    const ch = html[i]!
    if (ch === '>') {
      return { end: i + 1, selfClosing, attrs }
    }
    if (ch === '/') {
      if (i + 1 >= len) return null
      if (html[i + 1] === '>') {
        selfClosing = true
        return { end: i + 2, selfClosing, attrs }
      }
      // HTML5 treats a stray '/' before an attribute name (e.g. `<img/onerror=...>`)
      // as an attribute delimiter.
      i++
      continue
    }

    // Read attribute name until whitespace, '/', '=', '>', or EOF.
    const nameStart = i
    while (i < len) {
      const c = html[i]!
      if (isAsciiWhitespace(c) || c === '/' || c === '=' || c === '>') break
      i++
    }
    if (i >= len) return null
    const attrName = html.slice(nameStart, i)
    if (!attrName) {
      // Unexpected '=' without a name; consume it and continue.
      if (html[i] === '=') i++
      continue
    }

    // Skip whitespace before optional '='.
    let j = i
    while (j < len && isAsciiWhitespace(html[j]!)) j++
    if (j >= len) return null

    let rawAttr = attrName
    if (html[j] === '=') {
      j++
      while (j < len && isAsciiWhitespace(html[j]!)) j++
      if (j >= len) return null

      const quote = html[j]!
      if (quote === '"' || quote === "'") {
        const valStart = j
        const closeIdx = html.indexOf(quote, j + 1)
        if (closeIdx < 0) return null
        rawAttr = `${attrName}=${html.slice(valStart, closeIdx + 1)}`
        i = closeIdx + 1
      } else {
        const valStart = j
        while (j < len && !isAsciiWhitespace(html[j]!) && html[j] !== '>') j++
        if (j >= len) return null
        rawAttr = `${attrName}=${html.slice(valStart, j)}`
        i = j
      }
    } else {
      i = j
    }

    if (collectAttrs && !attrName.toLowerCase().startsWith('on')) {
      attrs.push(rawAttr)
    }
  }

  return null
}

/**
 * Find the index immediately after an HTML5 comment starting with `<!--` at
 * `lt`, recognizing abrupt empty comments (`<!-->`, `<!--->`) as well as `-->`
 * and `--!>`. Returns `-1` if the comment is unterminated before EOF.
 */
function findCommentEnd(html: string, lt: number): number {
  const len = html.length
  const bodyStart = lt + 4
  if (bodyStart >= len) return -1
  if (html[bodyStart] === '>') return bodyStart + 1
  if (html[bodyStart] === '-') {
    if (bodyStart + 1 >= len) return -1
    if (html[bodyStart + 1] === '>') return bodyStart + 2
  }
  const endNormal = html.indexOf('-->', bodyStart)
  const endBang = html.indexOf('--!>', bodyStart)
  if (endNormal < 0 && endBang < 0) return -1
  if (endNormal >= 0 && (endBang < 0 || endNormal < endBang)) {
    return endNormal + 3
  }
  return endBang + 4
}

/**
 * Find the matching closing tag `</tagName...>` (case-insensitive, followed by
 * ASCII whitespace, `/`, or `>`) starting at `start`. Returns `{ start, end }`
 * spanning from `<` through the closing `>`, or `null` if unterminated.
 */
function findClosingTag(
  html: string,
  start: number,
  tagNameLower: string,
): { start: number; end: number } | null {
  const len = html.length
  const needleLen = tagNameLower.length
  let i = start

  while (i < len) {
    const lt = html.indexOf('</', i)
    if (lt < 0) return null
    const nameStart = lt + 2
    const nameEnd = nameStart + needleLen
    if (nameEnd <= len && html.slice(nameStart, nameEnd).toLowerCase() === tagNameLower) {
      if (nameEnd === len) return null
      const after = html[nameEnd]!
      if (isAsciiWhitespace(after) || after === '/' || after === '>') {
        const gt = html.indexOf('>', nameEnd)
        return gt < 0 ? null : { start: lt, end: gt + 1 }
      }
    }
    i = lt + 2
  }

  return null
}

/**
 * @param html - possibly truncated body markup.
 * @returns markup ending on a tag boundary, without executable/style blocks or inline handlers.
 */
export function processPartialHtml(html: string): string {
  if (!html) return ''

  const len = html.length
  let out = ''
  let i = 0

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt < 0) {
      out += html.slice(i)
      break
    }

    if (lt > i) {
      out += html.slice(i, lt)
    }

    // Trailing bare '<' is an unfinished tag at the tail: drop it.
    if (lt + 1 >= len) break

    const next = html[lt + 1]!

    // Comment or markup declaration (`<!--...-->`, `<!-->`, `<!--->`, `--!>`, `<!DOCTYPE ...>`).
    if (next === '!') {
      if (html.startsWith('<!--', lt)) {
        const end = findCommentEnd(html, lt)
        if (end < 0) break // Unterminated comment at the tail.
        // Drop comments rather than passing them through verbatim.
        i = end
        continue
      }
      // Partial `<!` or `<!-` at EOF, or unterminated declaration.
      const gt = html.indexOf('>', lt + 2)
      if (gt < 0) break
      out += html.slice(lt, gt + 1)
      i = gt + 1
      continue
    }

    // Processing instruction (`<?...>`).
    if (next === '?') {
      const gt = html.indexOf('>', lt + 2)
      if (gt < 0) break
      i = gt + 1
      continue
    }

    // Closing tag (`</tagName>`).
    if (next === '/') {
      if (lt + 2 >= len) break // Trailing `</` at EOF.
      let j = lt + 2
      while (
        j < len &&
        !isAsciiWhitespace(html[j]!) &&
        html[j] !== '/' &&
        html[j] !== '>' &&
        html[j] !== '<'
      ) {
        j++
      }
      if (j >= len) break // Unterminated closing tag at EOF.
      if (html[j] === '<') {
        // Malformed closing tag interrupted by a new '<': drop the fragment and resync.
        i = j
        continue
      }
      const tagName = html.slice(lt + 2, j)
      const gt = html.indexOf('>', j)
      if (gt < 0) break // Unterminated closing tag at EOF.
      if (tagName && !FORBIDDEN_ELEMENTS.has(tagName.toLowerCase())) {
        out += `</${tagName}>`
      }
      i = gt + 1
      continue
    }

    // Start tag (`<tagName ...>`).
    if (isAsciiAlpha(next)) {
      let j = lt + 1
      while (j < len) {
        const c = html[j]!
        if (isAsciiWhitespace(c) || c === '/' || c === '>' || c === '<') break
        j++
      }
      if (j >= len) break // Unterminated start tag at EOF.
      if (html[j] === '<') {
        // Malformed tag name interrupted by '<' (e.g. `<scr<script>...`):
        // drop the malformed fragment and restart from the inner '<' so
        // stripping the inner element cannot reconstruct a forbidden tag.
        i = j
        continue
      }

      const tagName = html.slice(lt + 1, j)
      const tagLower = tagName.toLowerCase()
      const forbidden = FORBIDDEN_ELEMENTS.has(tagLower)
      const tail = parseStartTagTail(html, j, !forbidden)
      if (!tail) break // Unterminated start tag at EOF.

      if (forbidden) {
        const close = findClosingTag(html, tail.end, tagLower)
        if (!close) break
        i = close.end
      } else if (RAW_TEXT_ELEMENTS.has(tagLower)) {
        const close = findClosingTag(html, tail.end, tagLower)
        if (!close) break // Unterminated RCDATA/RAWTEXT element at the tail.
        const attrPart = tail.attrs.length > 0 ? ' ' + tail.attrs.join(' ') : ''
        out += `<${tagName}${attrPart}>${html.slice(tail.end, close.start)}</${tagName}>`
        i = close.end
      } else {
        const attrPart = tail.attrs.length > 0 ? ' ' + tail.attrs.join(' ') : ''
        out += `<${tagName}${attrPart}${tail.selfClosing ? '/>' : '>'}`
        i = tail.end
      }
      continue
    }

    // Stray '<' in text (not followed by alpha, '/', '!', or '?'):
    // escape as `&lt;` so stripping an adjacent forbidden block (e.g.
    // `<<script></script>script>`) can never reconstruct `<script>`.
    out += '&lt;'
    i = lt + 1
  }

  // Drop trailing unterminated HTML entity (e.g. "&am", "&#12", "&#x1f", "&").
  out = out.replace(TRAILING_ENTITY_RE, '')
  return out
}
