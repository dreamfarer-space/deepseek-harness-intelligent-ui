/**
 * Make a streaming HTML prefix safe to morph into the preview frame.
 *
 * Strategy:
 * 1. Trim trailing unfinished streaming tokens (unclosed `<...` tag or
 *    unterminated HTML entity at the tail).
 * 2. Parse the prefix using the browser's native inert `<template>` HTML5
 *    parser (`tpl.innerHTML`), which faithfully handles HTML5 tree building,
 *    foreign namespaces (`<svg>`, `<math>`), HTML integration points,
 *    self-closing foreign tags (`<svg><title/>`), RCDATA/RAWTEXT states,
 *    abrupt comment terminators (`<!-->`, `<!--->`, `--!>`), and closing-tag
 *    quirks without flat-tokenizer parser differentials.
 * 3. Walk the resulting DOM tree with DOM-clobbering-safe prototype accessors,
 *    removing all comments, forbidden elements across all namespaces
 *    (`script`, `style`, `head`, `iframe`, `xmp`, `noembed`, `noframes`,
 *    `noscript`), malformed tag names, and all `on*` event handler attributes,
 *    and recursively sanitizing nested `<template>` contents.
 */

const FORBIDDEN_ELEMENTS = new Set([
  'script',
  'style',
  'head',
  'iframe',
  'xmp',
  'noembed',
  'noframes',
  'noscript',
])

const XHTML_NS = 'http://www.w3.org/1999/xhtml'
const VALID_TAG_NAME_RE = /^[a-z][a-z0-9:-]*$/i
const TRAILING_ENTITY_RE = /&(?:#[xX][0-9a-fA-F]*|#[0-9]*|[a-zA-Z][a-zA-Z0-9]{0,31})?$/

// Lightweight fallback patterns used only in non-DOM environments (e.g. pure Node tests).
const FALLBACK_FORBIDDEN_BLOCK_RE =
  /<(script|style|head|iframe|xmp|noembed|noframes|noscript)(?:[\s/>][^>]*)?>[\s\S]*?(?:<\/\1(?:[\s/][^>]*)?>|$)/gi
const FALLBACK_FORBIDDEN_TAG_RE =
  /<\/?(?:script|style|head|iframe|xmp|noembed|noframes|noscript)(?:[\s/>][^>]*)?>/gi
const FALLBACK_EVENT_ATTR_RE =
  /([\s/"'])on[a-z0-9_-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?/gi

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

function sanitizeWithTemplate(trimmed: string): string {
  const tpl = document.createElement('template')
  tpl.innerHTML = trimmed

  // Use prototype descriptors/methods so DOM clobbering (e.g. `<form><input name="attributes">`)
  // cannot shadow tree traversal or attribute removal.
  const childNodesGet = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes')?.get
  const nodeTypeGet = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeType')?.get
  const removeChildFn = Node.prototype.removeChild
  const insertBeforeFn = Node.prototype.insertBefore
  const localNameGet = Object.getOwnPropertyDescriptor(Element.prototype, 'localName')?.get
  const namespaceUriGet = Object.getOwnPropertyDescriptor(Element.prototype, 'namespaceURI')?.get
  const attributesGet = Object.getOwnPropertyDescriptor(Element.prototype, 'attributes')?.get
  const removeAttributeNodeFn = Element.prototype.removeAttributeNode
  const templateContentGet =
    typeof HTMLTemplateElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLTemplateElement.prototype, 'content')?.get
      : undefined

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

      if (FORBIDDEN_ELEMENTS.has(localName)) {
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

      const ns = namespaceUriGet ? (namespaceUriGet.call(el) as string | null) : el.namespaceURI
      if (localName === 'template' && ns === XHTML_NS) {
        const content = templateContentGet
          ? (templateContentGet.call(el) as DocumentFragment)
          : (el as HTMLTemplateElement).content
        if (content) sanitizeTree(content)
      }

      sanitizeTree(el)
    }
  }

  sanitizeTree(tpl.content)
  return tpl.innerHTML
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
  out = out.replace(FALLBACK_EVENT_ATTR_RE, '$1')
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
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    return sanitizeWithTemplate(trimmed)
  }
  return sanitizeWithoutDom(trimmed)
}
