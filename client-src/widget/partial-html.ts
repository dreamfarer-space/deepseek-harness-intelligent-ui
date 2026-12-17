/**
 * Make a streaming HTML prefix safe to morph into the preview frame.
 *
 * Strategy:
 * 1. Trim trailing unfinished streaming tokens (unclosed `<...` tag or
 *    unterminated HTML entity at the tail).
 * 2. Parse the prefix using an inert HTML document's `body.innerHTML`
 *    (`document.implementation.createHTMLDocument('')`, falling back to
 *    `new DOMParser().parseFromString(trimmed, 'text/html')`), and sanitize/
 *    serialize only `doc.body.innerHTML`. Parsing directly in `in body`
 *    fragment mode matches the preview container (so `<col>` does not swallow
 *    subsequent elements, leading `<noscript>` fallback content does not leak
 *    out of `in head noscript`, and leading `<frameset>` does not replace
 *    `doc.body`) while faithfully handling HTML5 tree building, foreign
 *    namespaces (`<svg>`, `<math>`), HTML integration points, self-closing
 *    foreign tags (`<svg><title/>`), RCDATA/RAWTEXT states, abrupt comment
 *    terminators (`<!-->`, `<!--->`, `--!>`), and closing-tag quirks.
 * 3. Walk the resulting `doc.body` tree with DOM-clobbering-safe prototype
 *    accessors, removing all comments, forbidden elements across all namespaces
 *    (`script`, `style`, `head`, `base`, `link`, `meta`, `iframe`, `xmp`,
 *    `noembed`, `noframes`, `noscript`), HTML-namespace `title` (preserving
 *    `<svg><title>` and `<math><title>`), malformed tag names, and all `on*`
 *    event handler attributes, recursively sanitizing nested `<template>`
 *    contents, and compensating for HTML5's leading-newline stripping in
 *    `<textarea>`, `<pre>`, and `<listing>` across re-parses.
 */

const FORBIDDEN_ELEMENTS = new Set([
  'script',
  'style',
  'head',
  'base',
  'link',
  'meta',
  'iframe',
  'xmp',
  'noembed',
  'noframes',
  'noscript',
])

const LEADING_NEWLINE_ELEMENTS = new Set(['textarea', 'pre', 'listing'])

const XHTML_NS = 'http://www.w3.org/1999/xhtml'
const VALID_TAG_NAME_RE = /^[a-z][a-z0-9:._-]*$/i
const TRAILING_ENTITY_RE = /&[#a-zA-Z0-9]{0,10}$/

// Lightweight fallback patterns used only in non-DOM environments (e.g. pure Node tests).
const FALLBACK_FORBIDDEN_BLOCK_RE =
  /<(script|style|head|iframe|xmp|noembed|noframes|noscript)(?:[\s/>][^>]*)?>[\s\S]*?(?:<\/\1(?:[\s/][^>]*)?>|$)/gi
const FALLBACK_FORBIDDEN_TAG_RE =
  /<\/?(?:script|style|head|base|link|meta|iframe|xmp|noembed|noframes|noscript)(?:[\s/>][^>]*)?>/gi
const FALLBACK_TAG_RE = /<(?:[^>"']|"[^"]*"|'[^']*')*>/g

/**
 * Trim a trailing unfinished tag (`<` with no subsequent `>`) or unfinished
 * HTML entity (`&am`, `&#12`, `&#x1f`, `&`) from a streaming HTML prefix.
 */
function trimTrailingPartialToken(html: string): string {
  let out = html
  const lt = out.lastIndexOf('<')
  if (lt >= 0 && out.indexOf('>', lt) < 0) {
    out = out.slice(0, lt)
  }
  out = out.replace(TRAILING_ENTITY_RE, '')
  return out
}

function sanitizeWithDom(trimmed: string): string {
  let body: HTMLElement | null = null
  if (typeof document !== 'undefined' && typeof document.implementation?.createHTMLDocument === 'function') {
    const doc = document.implementation.createHTMLDocument('')
    doc.body.innerHTML = trimmed
    body = doc.body
  } else if (typeof DOMParser === 'function') {
    const doc = new DOMParser().parseFromString(trimmed, 'text/html')
    body = doc.body
  } else {
    return sanitizeWithoutDom(trimmed)
  }

  if (!body) return ''

  // Use prototype descriptors/methods so DOM clobbering (e.g. `<form><input name="attributes">`)
  // cannot shadow tree traversal, attribute removal, or serialization.
  const childNodesGet = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')?.get
  const nodeTypeGet = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeType')?.get
  const nodeValueDesc = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue')
  const removeChildFn = Node.prototype.removeChild
  const insertBeforeFn = Node.prototype.insertBefore
  const localNameGet = Object.getOwnPropertyDescriptor(Element.prototype, 'localName')?.get
  const namespaceUriGet = Object.getOwnPropertyDescriptor(Element.prototype, 'namespaceURI')?.get
  const attributesGet = Object.getOwnPropertyDescriptor(Element.prototype, 'attributes')?.get
  const removeAttributeNodeFn = Element.prototype.removeAttributeNode
  const innerHtmlGet = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')?.get
  const templateContentGet =
    typeof HTMLTemplateElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLTemplateElement.prototype, 'content')?.get
      : undefined

  const bodyLocalName = (localNameGet ? (localNameGet.call(body) as string) : body.localName).toLowerCase()
  if (bodyLocalName !== 'body') return ''

  const getChildren = (node: Node): Node[] =>
    Array.from(childNodesGet ? (childNodesGet.call(node) as NodeListOf<ChildNode>) : node.childNodes)

  const sanitizeTree = (root: Node): void => {
    for (const node of getChildren(root)) {
      const nodeType = nodeTypeGet ? (nodeTypeGet.call(node) as number) : node.nodeType

      // Drop all comment nodes (including abrupt/unterminated HTML5 comments).
      if (nodeType === 8) {
        removeChildFn.call(root, node)
        continue
      }

      if (nodeType !== 1) continue

      const el = node as Element
      const localName = (localNameGet ? (localNameGet.call(el) as string) : el.localName).toLowerCase()
      const ns = namespaceUriGet ? (namespaceUriGet.call(el) as string | null) : el.namespaceURI

      if (FORBIDDEN_ELEMENTS.has(localName) || (localName === 'title' && ns === XHTML_NS)) {
        removeChildFn.call(root, el)
        continue
      }

      // Unwrap malformed elements whose tag name contains invalid characters
      // (e.g. `<scr<script>` parsed as `localName === "scr<script"`), preserving
      // their sanitized children without re-emitting malformed `<...` tag names.
      if (!VALID_TAG_NAME_RE.test(localName)) {
        sanitizeTree(el)
        for (const child of getChildren(el)) {
          insertBeforeFn.call(root, child, el)
        }
        removeChildFn.call(root, el)
        continue
      }

      const attrs = Array.from(
        attributesGet ? (attributesGet.call(el) as NamedNodeMap) : el.attributes,
      )
      for (const attr of attrs) {
        if (attr.name.toLowerCase().startsWith('on')) {
          removeAttributeNodeFn.call(el, attr)
        }
      }

      if (localName === 'template' && ns === XHTML_NS) {
        const content = templateContentGet
          ? (templateContentGet.call(el) as DocumentFragment)
          : (el as HTMLTemplateElement).content
        if (content) sanitizeTree(content)
      }

      sanitizeTree(el)

      // HTML5 strips a single leading newline immediately after `<textarea>`,
      // `<pre>`, and `<listing>` start tags on every parse. Compensate before
      // serialization so re-parsing in the preview frame preserves exact text.
      if (ns === XHTML_NS && LEADING_NEWLINE_ELEMENTS.has(localName)) {
        const firstChild = getChildren(el)[0]
        if (firstChild) {
          const firstType = nodeTypeGet ? (nodeTypeGet.call(firstChild) as number) : firstChild.nodeType
          if (firstType === 3) {
            const text =
              (nodeValueDesc?.get ? (nodeValueDesc.get.call(firstChild) as string | null) : firstChild.nodeValue) ?? ''
            if (text.startsWith('\n') || text.startsWith('\r\n')) {
              if (nodeValueDesc?.set) {
                nodeValueDesc.set.call(firstChild, '\n' + text)
              } else {
                firstChild.nodeValue = '\n' + text
              }
            }
          }
        }
      }
    }
  }

  sanitizeTree(body)
  return innerHtmlGet ? (innerHtmlGet.call(body) as string) : body.innerHTML
}

function stripEventAttrsFromOpenTag(tag: string): string {
  if (tag.length < 3 || tag.charAt(1) === '/' || tag.charAt(1) === '!') return tag
  const len = tag.length
  let i = 1
  while (i < len && !/[\s/>]/.test(tag.charAt(i))) i++
  let out = tag.slice(0, i)
  while (i < len) {
    const sepStart = i
    while (i < len && /[\s/]/.test(tag.charAt(i))) i++
    const sep = tag.slice(sepStart, i)
    if (i >= len || tag.charAt(i) === '>') {
      out += sep + tag.slice(i)
      break
    }
    const nameStart = i
    while (i < len && !/[\s=/>]/.test(tag.charAt(i))) i++
    const attrName = tag.slice(nameStart, i)
    let attrEnd = i
    let j = i
    while (j < len && /\s/.test(tag.charAt(j))) j++
    if (j < len && tag.charAt(j) === '=') {
      j++
      while (j < len && /\s/.test(tag.charAt(j))) j++
      if (j < len && (tag.charAt(j) === '"' || tag.charAt(j) === "'")) {
        const q = tag.charAt(j++)
        while (j < len && tag.charAt(j) !== q) j++
        if (j < len) j++
      } else {
        while (j < len && !/[\s/>]/.test(tag.charAt(j))) j++
      }
      attrEnd = j
    }
    if (!attrName.toLowerCase().startsWith('on')) {
      out += (sep || ' ') + tag.slice(nameStart, attrEnd)
    }
    i = attrEnd
  }
  return out
}

function sanitizeWithoutDom(trimmed: string): string {
  let out = trimmed
  const lastComment = out.lastIndexOf('<!--')
  if (
    lastComment >= 0 &&
    out.indexOf('-->', lastComment + 4) < 0 &&
    out.indexOf('--!>', lastComment + 4) < 0
  ) {
    out = out.slice(0, lastComment)
  }
  let prev = ''
  while (out !== prev) {
    prev = out
    out = out.replace(FALLBACK_FORBIDDEN_BLOCK_RE, '')
    out = out.replace(FALLBACK_FORBIDDEN_TAG_RE, '')
  }
  out = out.replace(FALLBACK_TAG_RE, stripEventAttrsFromOpenTag)
  return out
}

/**
 * @param html - possibly truncated body markup.
 * @returns markup ending on a tag boundary, without executable/style blocks or inline handlers.
 */
export function processPartialHtml(html: string): string {
  if (!html) return ''
  const trimmed = trimTrailingPartialToken(html)
  if (!trimmed) return ''
  if (
    (typeof document !== 'undefined' && typeof document.implementation?.createHTMLDocument === 'function') ||
    typeof DOMParser === 'function'
  ) {
    return sanitizeWithDom(trimmed)
  }
  return sanitizeWithoutDom(trimmed)
}
