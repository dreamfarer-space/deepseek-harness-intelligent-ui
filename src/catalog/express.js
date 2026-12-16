/**
 * Zero-dependency A2UI Express DSL compiler, incremental streaming parser,
 * and decompiler.
 *
 * Compiles compact line-by-line A2UI Express syntax into the canonical
 * `{ title?, root, components, computed? }` tree used by `ui_render`:
 *
 *   <a2ui>
 *   title = "Q3 Dashboard"
 *   $total = "price * qty" { style: "currency", currency: "USD" }
 *   root = Stack([
 *     Grid(2, [kpi1, kpi2]),
 *     Text("Summary: {{total}}")
 *   ])
 *   kpi1 = Stat("Revenue", "$4.2M", delta="+12%", trend="up")
 *   kpi2 = Stat("Orders", 1280)
 *   </a2ui>
 *
 * Pure ESM, zero runtime dependencies, safe against prototype pollution.
 * @module deepseek-harness-intelligent-ui/catalog/express
 */

import { CATALOG, componentEntry } from './catalog.js';

/**
 * Ergonomic positional argument order for built-in catalog components.
 * Containers can also receive a child array as the first positional arg
 * (e.g. `Card([a, b])` or `Stack([a, b])`).
 */
const POSITIONAL_PROPS = Object.freeze({
  Card: ['title', 'children', 'subtitle', 'footer'],
  Stack: ['children', 'direction', 'gap', 'align'],
  Grid: ['columns', 'children', 'gap'],
  Tabs: ['labels', 'children'],
  Accordion: ['items', 'children', 'title'],
  Text: ['text', 'variant', 'tone'],
  Code: ['code', 'language'],
  Alert: ['text', 'tone', 'title'],
  Badge: ['text', 'tone'],
  Divider: [],
  Stat: ['label', 'value', 'delta', 'trend', 'hint'],
  Progress: ['value', 'max', 'label', 'tone'],
  List: ['items', 'ordered'],
  Table: ['columns', 'rows', 'caption'],
  Chart: ['kind', 'labels', 'series', 'title'],
  Scatter: ['series', 'title'],
  Heatmap: ['xLabels', 'yLabels', 'values', 'title'],
  CodeDiff: ['files', 'title'],
  FileTree: ['entries', 'title'],
  JsonView: ['data', 'title'],
  Map: ['markers', 'title'],
  Image: ['src', 'alt', 'caption'],
  Gallery: ['images', 'title', 'columns'],
  Video: ['src', 'title'],
  Audio: ['src', 'title'],
  Button: ['label', 'prompt', 'variant'],
  Choice: ['question', 'options'],
  Form: ['fields', 'title', 'prompt'],
  Timeline: ['items'],
  Plot: ['functions', 'params', 'title'],
  Math: ['tex', 'display'],
  Mermaid: ['code'],
  Steps: ['items', 'current', 'title'],
  KeyValue: ['items', 'title', 'columns'],
  EmptyState: ['title', 'description', 'tone'],
  FollowUp: ['items', 'title'],
  Sources: ['items', 'title'],
  Segmented: ['options', 'bindKey', 'defaultValue'],
  Calendar: ['timeZone', 'events', 'view', 'title'],
});

const STACK_DIRECTIONS = new Set(['vertical', 'horizontal']);
const VALID_IDENT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const SAFE_KEY_IDENT = /^[A-Za-z_$][A-Za-z0-9_]*$/;

/** Define an own enumerable property without triggering prototype setters (`__proto__`). */
function setOwn(obj, key, value) {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Extract the inner A2UI block if `<a2ui>` wrapper tags are present, preserving
 * 1-based starting line offset so syntax errors report accurate line numbers.
 * @param {string} src
 * @returns {{ body: string, startLine: number, closed: boolean }}
 */
function unwrapA2ui(src) {
  const openRe = /<a2ui\b[^>]*>/i;
  const openMatch = openRe.exec(src);
  if (!openMatch) {
    return { body: src, startLine: 1, closed: true };
  }
  const before = src.slice(0, openMatch.index + openMatch[0].length);
  const startLine = before.split('\n').length;
  const rest = src.slice(openMatch.index + openMatch[0].length);
  const closeIdx = rest.search(/<\/a2ui\s*>/i);
  if (closeIdx === -1) {
    return { body: rest, startLine, closed: false };
  }
  return { body: rest.slice(0, closeIdx), startLine, closed: true };
}

/**
 * @typedef {{ type: string, value: any, line: number }} Token
 */

class ParseError extends Error {
  /**
   * @param {number} line
   * @param {string} message
   */
  constructor(line, message) {
    super(`line ${line}: ${message}`);
    this.line = line;
  }
}

/**
 * Tokenize A2UI Express source into a flat token stream (including NEWLINE tokens).
 * @param {string} src
 * @param {number} startLine
 * @returns {Token[]}
 */
function tokenize(src, startLine = 1) {
  /** @type {Token[]} */
  const tokens = [];
  let i = 0;
  let line = startLine;
  const len = src.length;

  const isIdentStart = c => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_' || c === '$';
  const isIdentCont = c => isIdentStart(c) || (c >= '0' && c <= '9') || c === '-';

  while (i < len) {
    const ch = src[i];

    // Spaces and tabs
    if (ch === ' ' || ch === '\t' || ch === '\r') {
      i++;
      continue;
    }

    // Newlines
    if (ch === '\n') {
      tokens.push({ type: 'NEWLINE', value: '\n', line });
      line++;
      i++;
      continue;
    }

    // Line comments: `# ...` or `// ...`
    if (ch === '#' || (ch === '/' && src[i + 1] === '/')) {
      while (i < len && src[i] !== '\n') i++;
      continue;
    }

    // Optional markdown code fences (```a2ui or ```)
    if (ch === '`' && src[i + 1] === '`' && src[i + 2] === '`') {
      while (i < len && src[i] !== '\n') i++;
      continue;
    }

    // Triple-quoted strings: """..."""
    if (ch === '"' && src[i + 1] === '"' && src[i + 2] === '"') {
      const startL = line;
      i += 3;
      if (src[i] === '\r' && src[i + 1] === '\n') { i += 2; line++; }
      else if (src[i] === '\n') { i++; line++; }
      let out = '';
      let closed = false;
      while (i < len) {
        if (src[i] === '"' && src[i + 1] === '"' && src[i + 2] === '"') {
          i += 3;
          closed = true;
          break;
        }
        if (src[i] === '\\' && i + 1 < len) {
          const esc = decodeEscape(src, i + 1, line);
          out += esc.char;
          i = esc.next;
          continue;
        }
        if (src[i] === '\n') line++;
        out += src[i++];
      }
      if (!closed) throw new ParseError(startL, 'unterminated triple-quoted string');
      tokens.push({ type: 'STRING', value: out, line: startL });
      continue;
    }

    // Double-quoted or single-quoted strings
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startL = line;
      i++;
      let out = '';
      let closed = false;
      while (i < len) {
        const c = src[i];
        if (c === quote) {
          i++;
          closed = true;
          break;
        }
        if (c === '\n') {
          throw new ParseError(startL, 'unterminated string literal');
        }
        if (c === '\\') {
          if (i + 1 >= len) throw new ParseError(startL, 'unterminated string escape');
          const esc = decodeEscape(src, i + 1, startL);
          out += esc.char;
          i = esc.next;
          continue;
        }
        out += c;
        i++;
      }
      if (!closed) throw new ParseError(startL, 'unterminated string literal');
      tokens.push({ type: 'STRING', value: out, line: startL });
      continue;
    }

    // Numbers: optional leading '-', digits, optional fraction & exponent
    if ((ch >= '0' && ch <= '9') || (ch === '-' && i + 1 < len && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const start = i;
      if (src[i] === '-') i++;
      while (i < len && src[i] >= '0' && src[i] <= '9') i++;
      if (src[i] === '.' && i + 1 < len && src[i + 1] >= '0' && src[i + 1] <= '9') {
        i++;
        while (i < len && src[i] >= '0' && src[i] <= '9') i++;
      }
      if ((src[i] === 'e' || src[i] === 'E') && i + 1 < len) {
        let j = i + 1;
        if (src[j] === '+' || src[j] === '-') j++;
        if (j < len && src[j] >= '0' && src[j] <= '9') {
          i = j;
          while (i < len && src[i] >= '0' && src[i] <= '9') i++;
        }
      }
      const raw = src.slice(start, i);
      const num = Number(raw);
      if (!Number.isFinite(num)) throw new ParseError(line, `invalid number ${raw}`);
      tokens.push({ type: 'NUMBER', value: num, line });
      continue;
    }

    // Identifiers, keywords, booleans, null, $computed
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < len && isIdentCont(src[i])) i++;
      const word = src.slice(start, i);
      if (word === 'true') tokens.push({ type: 'BOOLEAN', value: true, line });
      else if (word === 'false') tokens.push({ type: 'BOOLEAN', value: false, line });
      else if (word === 'null') tokens.push({ type: 'NULL', value: null, line });
      else tokens.push({ type: 'IDENT', value: word, line });
      continue;
    }

    // Single-character punctuation
    if ('()[]{}=,:;'.includes(ch)) {
      tokens.push({ type: ch, value: ch, line });
      i++;
      continue;
    }

    throw new ParseError(line, `unexpected character ${JSON.stringify(ch)}`);
  }

  tokens.push({ type: 'EOF', value: null, line });
  return tokens;
}

function decodeEscape(src, idx, line) {
  const n = src[idx];
  switch (n) {
    case 'n': return { char: '\n', next: idx + 1 };
    case 't': return { char: '\t', next: idx + 1 };
    case 'r': return { char: '\r', next: idx + 1 };
    case '"': return { char: '"', next: idx + 1 };
    case "'": return { char: "'", next: idx + 1 };
    case '\\': return { char: '\\', next: idx + 1 };
    case '/': return { char: '/', next: idx + 1 };
    case 'b': return { char: '\b', next: idx + 1 };
    case 'f': return { char: '\f', next: idx + 1 };
    case 'u': {
      const hex = src.slice(idx + 1, idx + 5);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
        throw new ParseError(line, `invalid unicode escape \\u${hex}`);
      }
      return { char: String.fromCharCode(parseInt(hex, 16)), next: idx + 5 };
    }
    default:
      return { char: n, next: idx + 1 };
  }
}

/** Sentinel wrapper for an inline nested component call. */
class InlineCall {
  constructor(type, positional, keyword, line) {
    this.type = type;
    this.positional = positional;
    this.keyword = keyword;
    this.line = line;
  }
}

/** Sentinel wrapper for a bare identifier reference (e.g. `kpi1` in `children=[kpi1, kpi2]`). */
class RefIdent {
  constructor(name, line) {
    this.name = name;
    this.line = line;
  }
}

/**
 * Determine positional prop names for a component type.
 * @param {string} type
 * @returns {string[]}
 */
function positionalSpecFor(type) {
  if (Object.hasOwn(POSITIONAL_PROPS, type)) return POSITIONAL_PROPS[type];
  const entry = componentEntry(type);
  if (!entry) return [];
  const props = entry.props ? Object.entries(entry.props) : [];
  const required = props.filter(([, s]) => s.required).map(([k]) => k);
  const optional = props.filter(([, s]) => !s.required).map(([k]) => k);
  return [...required, ...optional, ...(entry.children ? ['children'] : [])];
}

/**
 * Recursive-descent parser for A2UI Express tokens.
 */
class ExpressParser {
  /** @param {Token[]} tokens */
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
    /** @type {string | undefined} */
    this.title = undefined;
    /** @type {Array<{ id: string, type: string, componentVersion?: string, props?: Record<string, unknown>, children?: string[] }>} */
    this.components = [];
    /** @type {unknown[]} */
    this.computed = [];
    /** @type {Set<string>} */
    this.usedIds = new Set();
    /** @type {number} */
    this.autoRootCounter = 0;
  }

  peek(offset = 0) {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  next() {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  }

  skipNewlines() {
    while (this.peek().type === 'NEWLINE' || this.peek().type === ';') this.next();
  }

  expect(type, desc) {
    const tok = this.peek();
    if (tok.type !== type) {
      throw new ParseError(tok.line, `expected ${desc ?? JSON.stringify(type)}, got ${tok.type === 'EOF' ? 'end of input' : JSON.stringify(tok.value)}`);
    }
    return this.next();
  }

  parseProgram() {
    this.skipNewlines();
    while (this.peek().type !== 'EOF') {
      this.parseStatement();
      // Statement must end with NEWLINE, ';', or EOF
      const t = this.peek();
      if (t.type !== 'NEWLINE' && t.type !== ';' && t.type !== 'EOF') {
        throw new ParseError(t.line, `unexpected token ${JSON.stringify(t.value)} after statement`);
      }
      this.skipNewlines();
    }
  }

  parseStatement() {
    const first = this.peek();
    if (first.type !== 'IDENT') {
      throw new ParseError(first.line, `expected statement starting with an identifier or component name, got ${JSON.stringify(first.value)}`);
    }

    const name = first.value;
    const second = this.peek(1);

    // Bare top-level component call: `Card(title="Hi", [a, b])`
    if (second.type === '(') {
      this.next();
      const call = this.parseCallArgs(name, first.line);
      const id = !this.usedIds.has('root') && this.components.length === 0
        ? 'root'
        : this.uniqueId(`node_${++this.autoRootCounter}`);
      this.materializeComponent(id, call);
      return;
    }

    // Assignment statement: `lhs = rhs`
    if (second.type === '=') {
      this.next(); // IDENT
      this.next(); // '='
      this.skipNewlines();

      // Top-level `title = "..."`
      if (name === 'title') {
        const val = this.parseValue();
        if (typeof val !== 'string') {
          throw new ParseError(first.line, 'title directive expects a string');
        }
        this.title = val;
        return;
      }

      // Top-level `computed = [...]`
      if (name === 'computed') {
        const val = this.parseValue();
        if (!Array.isArray(val)) {
          throw new ParseError(first.line, 'computed directive expects an array of { id, expr, format? }');
        }
        for (const item of val) this.computed.push(this.resolvePlainValue(item));
        return;
      }

      // Computed binding shorthand: `$total = "price * qty"` or `$total = "price * qty" { style: "currency" }` or `$total = { expr: "...", format: {...} }`
      if (name.startsWith('$')) {
        const id = name.slice(1);
        if (!id) throw new ParseError(first.line, 'computed binding requires an identifier after "$"');
        const val = this.parseValue();
        if (typeof val === 'string') {
          /** @type {Record<string, unknown>} */
          const entry = { id, expr: val };
          if (this.peek().type === '{') {
            entry.format = this.resolvePlainValue(this.parseObject());
          }
          this.computed.push(entry);
          return;
        }
        if (isPlainObject(val)) {
          const resolved = this.resolvePlainValue(val);
          const entry = { id, ...resolved };
          this.computed.push(entry);
          return;
        }
        throw new ParseError(first.line, `computed binding "$${id}" expects an expression string or { expr, format? } object`);
      }

      // Component assignment: `id = ComponentType(...)`
      const rhs = this.peek();
      if (rhs.type === 'IDENT' && this.peek(1).type === '(') {
        this.next();
        const call = this.parseCallArgs(rhs.value, rhs.line);
        if (this.usedIds.has(name)) {
          throw new ParseError(first.line, `duplicate component id ${JSON.stringify(name)}`);
        }
        this.materializeComponent(name, call);
        return;
      }

      throw new ParseError(rhs.line, `expected ComponentType(...) on right-hand side of ${JSON.stringify(name)} =`);
    }

    throw new ParseError(second.line, `expected "=" or "(" after ${JSON.stringify(name)}, got ${second.type === 'EOF' ? 'end of input' : JSON.stringify(second.value)}`);
  }

  /**
   * Parse `(...)` argument list for a component call.
   * @param {string} type
   * @param {number} line
   * @returns {InlineCall}
   */
  parseCallArgs(type, line) {
    this.expect('(', '"("');
    const positional = [];
    /** @type {Array<[string, any, number]>} */
    const keyword = [];
    this.skipNewlines();

    while (this.peek().type !== ')' && this.peek().type !== 'EOF') {
      // Keyword arg: `key = value`
      if (this.peek().type === 'IDENT' && this.peek(1).type === '=') {
        const keyTok = this.next();
        this.next(); // '='
        this.skipNewlines();
        const val = this.parseValue();
        keyword.push([keyTok.value, val, keyTok.line]);
      } else {
        if (keyword.length > 0) {
          throw new ParseError(this.peek().line, 'positional argument cannot follow keyword argument');
        }
        positional.push(this.parseValue());
      }
      this.skipNewlines();
      if (this.peek().type === ',') {
        this.next();
        this.skipNewlines();
      } else if (this.peek().type !== ')') {
        throw new ParseError(this.peek().line, `expected "," or ")" in ${type}(...) arguments`);
      }
    }

    this.expect(')', `")" to close ${type}(...)`);
    return new InlineCall(type, positional, keyword, line);
  }

  parseValue() {
    this.skipNewlines();
    const tok = this.peek();
    switch (tok.type) {
      case 'STRING':
      case 'NUMBER':
      case 'BOOLEAN':
      case 'NULL':
        this.next();
        return tok.value;
      case '[':
        return this.parseArray();
      case '{':
        return this.parseObject();
      case 'IDENT': {
        this.next();
        if (this.peek().type === '(') {
          return this.parseCallArgs(tok.value, tok.line);
        }
        if (tok.value.startsWith('$') && tok.value.length > 1) {
          return { $computed: tok.value.slice(1) };
        }
        return new RefIdent(tok.value, tok.line);
      }
      default:
        throw new ParseError(tok.line, `unexpected token ${tok.type === 'EOF' ? 'end of input' : JSON.stringify(tok.value)} where a value was expected`);
    }
  }

  parseArray() {
    this.expect('[', '"["');
    const items = [];
    this.skipNewlines();
    while (this.peek().type !== ']' && this.peek().type !== 'EOF') {
      items.push(this.parseValue());
      this.skipNewlines();
      if (this.peek().type === ',') {
        this.next();
        this.skipNewlines();
      } else if (this.peek().type !== ']') {
        throw new ParseError(this.peek().line, 'expected "," or "]" in array');
      }
    }
    this.expect(']', '"]"');
    return items;
  }

  parseObject() {
    this.expect('{', '"{"');
    /** @type {Record<string, unknown>} */
    const obj = {};
    this.skipNewlines();
    while (this.peek().type !== '}' && this.peek().type !== 'EOF') {
      const keyTok = this.peek();
      if (keyTok.type !== 'IDENT' && keyTok.type !== 'STRING') {
        throw new ParseError(keyTok.line, `expected object key, got ${JSON.stringify(keyTok.value)}`);
      }
      this.next();
      this.skipNewlines();
      this.expect(':', '":" after object key');
      this.skipNewlines();
      const val = this.parseValue();
      setOwn(obj, keyTok.value, val);
      this.skipNewlines();
      if (this.peek().type === ',') {
        this.next();
        this.skipNewlines();
      } else if (this.peek().type !== '}') {
        throw new ParseError(this.peek().line, 'expected "," or "}" in object literal');
      }
    }
    this.expect('}', '"}"');
    return obj;
  }

  uniqueId(base) {
    if (!this.usedIds.has(base)) return base;
    let n = 2;
    while (this.usedIds.has(`${base}_${n}`)) n++;
    return `${base}_${n}`;
  }

  /**
   * Resolve a plain non-children value (rejecting bare RefIdents and inline calls).
   */
  resolvePlainValue(val) {
    if (val instanceof RefIdent) {
      throw new ParseError(val.line, `unexpected identifier ${JSON.stringify(val.name)} (quote string values with "...")`);
    }
    if (val instanceof InlineCall) {
      throw new ParseError(val.line, `nested component ${val.type}(...) is only allowed inside children`);
    }
    if (Array.isArray(val)) return val.map(item => this.resolvePlainValue(item));
    if (isPlainObject(val)) {
      const out = {};
      for (const key of Object.keys(val)) {
        setOwn(out, key, this.resolvePlainValue(val[key]));
      }
      return out;
    }
    return val;
  }

  /**
   * Materialize a component call into `this.components` in parent-before-children order.
   * @param {string} id
   * @param {InlineCall} call
   */
  materializeComponent(id, call) {
    this.usedIds.add(id);
    const { type, positional, keyword, line } = call;
    const entry = componentEntry(type);
    const isContainer = Boolean(entry?.children);
    const posNames = positionalSpecFor(type);

    /** @type {Record<string, unknown>} */
    const props = {};
    /** @type {unknown[] | undefined} */
    let rawChildren;
    /** @type {string | undefined} */
    let componentVersion;

    // Bind positional args
    let posList = posNames;
    if (type === 'Stack' && positional.length > 0 && typeof positional[0] === 'string' && STACK_DIRECTIONS.has(positional[0])) {
      posList = ['direction', 'children', 'gap', 'align'];
    } else if (type === 'Card' && positional.length === 1 && Array.isArray(positional[0])) {
      posList = ['children'];
    }

    for (let i = 0; i < positional.length; i++) {
      const targetKey = posList[i];
      if (!targetKey) {
        throw new ParseError(line, `too many positional arguments for ${type} (got ${positional.length}, max ${posList.length})`);
      }
      const val = positional[i];
      if (targetKey === 'children') {
        if (!Array.isArray(val)) {
          throw new ParseError(line, `${type} children argument must be an array`);
        }
        rawChildren = val;
      } else {
        setOwn(props, targetKey, this.resolvePlainValue(val));
      }
    }

    // Bind keyword args
    for (const [k, v, kLine] of keyword) {
      if (k === 'children') {
        if (Array.isArray(v)) {
          rawChildren = v;
        } else if (isContainer) {
          throw new ParseError(kLine, `${type}.children must be an array`);
        } else {
          setOwn(props, k, this.resolvePlainValue(v));
        }
        continue;
      }
      if (k === 'componentVersion') {
        componentVersion = this.resolvePlainValue(v);
        continue;
      }
      setOwn(props, k, this.resolvePlainValue(v));
    }

    /** @type {{ id: string, type: string, componentVersion?: string, props?: Record<string, unknown>, children?: string[] }} */
    const node = { id, type };
    if (componentVersion !== undefined) node.componentVersion = componentVersion;
    if (Object.keys(props).length > 0) node.props = props;

    // Reserve this node's slot before hoisting inline children (parents before children).
    this.components.push(node);

    if (rawChildren !== undefined) {
      /** @type {string[]} */
      const childIds = [];
      /** @type {Map<string, number>} */
      const childTypeCounts = new Map();
      /** @type {Array<{ id: string, call: InlineCall }>} */
      const inlineChildren = [];

      for (const item of rawChildren) {
        if (item instanceof RefIdent) {
          childIds.push(item.name);
        } else if (typeof item === 'string') {
          childIds.push(item);
        } else if (item instanceof InlineCall) {
          const lower = item.type.toLowerCase();
          const n = (childTypeCounts.get(lower) ?? 0) + 1;
          childTypeCounts.set(lower, n);
          const childId = this.uniqueId(`${id}__${lower}_${n}`);
          this.usedIds.add(childId);
          childIds.push(childId);
          inlineChildren.push({ id: childId, call: item });
        } else {
          throw new ParseError(line, `${type}.children entries must be component ids or inline component calls`);
        }
      }
      node.children = childIds;

      for (const child of inlineChildren) {
        this.materializeComponent(child.id, child.call);
      }
    }
  }
}

/**
 * Resolve root component ID: `"root"` if defined, else the first component ID.
 * @param {readonly { id: string }[]} components
 * @returns {string | undefined}
 */
function resolveRoot(components) {
  if (components.length === 0) return undefined;
  if (components.some(c => c.id === 'root')) return 'root';
  return components[0].id;
}

/**
 * Compile an A2UI Express DSL string into a canonical `{ title?, root, components, computed? }` tree.
 * @param {string} src
 * @returns {{ ok: true, tree: { title?: string, root: string, components: any[], computed?: any[] }, warnings: string[] } | { ok: false, errors: string[] }}
 */
export function compileExpress(src) {
  if (typeof src !== 'string') {
    return { ok: false, errors: ['express: expected a string'] };
  }
  const { body, startLine } = unwrapA2ui(src);
  try {
    const tokens = tokenize(body, startLine);
    const parser = new ExpressParser(tokens);
    parser.parseProgram();
    const root = resolveRoot(parser.components);
    if (!root) {
      return { ok: false, errors: ['express: no components defined'] };
    }
    const tree = {
      ...(parser.title !== undefined ? { title: parser.title } : {}),
      root,
      components: parser.components,
      ...(parser.computed.length > 0 ? { computed: parser.computed } : {}),
    };
    return { ok: true, tree, warnings: [] };
  } catch (err) {
    if (err instanceof ParseError) {
      return { ok: false, errors: [err.message] };
    }
    return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
  }
}

/**
 * Split a partial streaming A2UI Express body into complete top-level statement
 * chunks, ignoring any incomplete trailing line/statement.
 * @param {string} body
 * @param {boolean} closed - true if the input reached `</a2ui>` or EOF cleanly.
 * @returns {string[]}
 */
function extractCompleteStatements(body, closed) {
  const statements = [];
  let start = 0;
  let depth = 0;
  let quote = null; // '"' | "'" | '"""' | null
  let inComment = false;
  const len = body.length;

  for (let i = 0; i < len; i++) {
    const c = body[i];

    if (inComment) {
      if (c === '\n') {
        inComment = false;
        if (depth === 0) {
          const chunk = body.slice(start, i).trim();
          if (chunk) statements.push(chunk);
          start = i + 1;
        }
      }
      continue;
    }

    if (quote === '"""') {
      if (c === '\\') { i++; continue; }
      if (c === '"' && body[i + 1] === '"' && body[i + 2] === '"') {
        quote = null;
        i += 2;
      }
      continue;
    }

    if (quote !== null) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      else if (c === '\n') {
        // Unterminated single-line string — stop scanning further.
        return statements;
      }
      continue;
    }

    // Outside strings and comments
    if (c === '#' || (c === '/' && body[i + 1] === '/')) {
      inComment = true;
      continue;
    }
    if (c === '"' && body[i + 1] === '"' && body[i + 2] === '"') {
      quote = '"""';
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') {
      depth++;
      continue;
    }
    if (c === ')' || c === ']' || c === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if ((c === '\n' || c === ';') && depth === 0) {
      const chunk = body.slice(start, i).trim();
      if (chunk) statements.push(chunk);
      start = i + 1;
    }
  }

  // Handle the trailing fragment only if balanced and outside any unclosed string.
  if (depth === 0 && quote === null && !inComment) {
    const tail = body.slice(start).trim();
    if (tail) {
      // During streaming, only include the trailing line if it's clearly closed
      // (ends with `)`, `"`, `'`, `]`, `}`) or `</a2ui>` closed the block.
      const lastChar = tail[tail.length - 1];
      if (closed || lastChar === ')' || lastChar === '"' || lastChar === "'" || lastChar === ']' || lastChar === '}') {
        statements.push(tail);
      }
    }
  }

  return statements;
}

/**
 * Incremental, tolerant streaming parser for partial A2UI Express strings.
 * Extracts all complete statements seen so far (ignoring an incomplete trailing
 * line) so the browser can render components top-down line by line as the model
 * streams `args.express`. Never throws.
 *
 * @param {string} src
 * @returns {{ title?: string, root?: string, components: any[], computed: any[], complete: boolean }}
 */
export function parseExpressPartial(src) {
  if (typeof src !== 'string' || !src.trim()) {
    return { components: [], computed: [], complete: false };
  }

  // If the stream is still inside an incomplete opening `<a2ui...` tag, wait.
  const trimmedStart = src.trimStart();
  if (/^<a2ui\b[^>]*$/i.test(trimmedStart)) {
    return { components: [], computed: [], complete: false };
  }

  const { body, closed } = unwrapA2ui(src);
  const hasWrapper = /<a2ui\b[^>]*>/i.test(src);
  const chunks = extractCompleteStatements(body, hasWrapper ? closed : false);

  /** @type {string | undefined} */
  let title;
  const components = [];
  const computed = [];
  const usedIds = new Set();

  for (const stmt of chunks) {
    // Skip fenced code markers or stray closing tag prefixes
    if (stmt.startsWith('```') || /^<\/a2ui/i.test(stmt)) continue;
    try {
      const tokens = tokenize(stmt, 1);
      if (tokens.length <= 1) continue;
      const parser = new ExpressParser(tokens);
      // Pre-seed usedIds so duplicate IDs from partial re-scans don't collide
      for (const id of usedIds) parser.usedIds.add(id);
      parser.parseProgram();
      if (parser.title !== undefined) title = parser.title;
      for (const comp of parser.components) {
        if (!usedIds.has(comp.id)) {
          usedIds.add(comp.id);
          components.push(comp);
        }
      }
      for (const formula of parser.computed) computed.push(formula);
    } catch {
      // Tolerant streaming: ignore incomplete or unparseable statements.
    }
  }

  const root = resolveRoot(components);
  return {
    ...(title !== undefined ? { title } : {}),
    ...(root !== undefined ? { root } : {}),
    components,
    computed,
    complete: hasWrapper ? closed : false,
  };
}

/**
 * Format a JS value as an A2UI Express literal.
 * @param {unknown} val
 * @returns {string}
 */
function formatValue(val) {
  if (val === null) return 'null';
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (typeof val === 'string') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(formatValue).join(', ')}]`;
  if (isPlainObject(val)) {
    const keys = Object.keys(val);
    if (keys.length === 1 && keys[0] === '$computed' && typeof val.$computed === 'string' && SAFE_KEY_IDENT.test(val.$computed)) {
      return `$${val.$computed}`;
    }
    const entries = keys.map(k => {
      const formattedKey = SAFE_KEY_IDENT.test(k) ? k : JSON.stringify(k);
      return `${formattedKey}: ${formatValue(val[k])}`;
    });
    return `{${entries.join(', ')}}`;
  }
  return 'null';
}

/**
 * Format a `children` ID array using bare identifiers where valid, falling back
 * to quoted strings for IDs with unusual characters.
 * @param {readonly string[]} ids
 * @returns {string}
 */
function formatChildren(ids) {
  return `[${ids.map(id => (VALID_IDENT.test(id) && !id.startsWith('$') && id !== 'true' && id !== 'false' && id !== 'null' ? id : JSON.stringify(id))).join(', ')}]`;
}

/**
 * Order components starting from `root` in DFS pre-order, followed by any
 * remaining nodes, so `compileExpress(toExpress(tree))` preserves `root`.
 * @param {string} root
 * @param {readonly any[]} components
 */
function orderForDecompile(root, components) {
  const byId = new Map();
  for (const node of components) {
    if (isPlainObject(node) && typeof node.id === 'string' && !byId.has(node.id)) {
      byId.set(node.id, node);
    }
  }
  const out = [];
  const seen = new Set();
  const walk = (id) => {
    const node = byId.get(id);
    if (!node || seen.has(id)) return;
    seen.add(id);
    out.push(node);
    if (Array.isArray(node.children)) {
      for (const cid of node.children) walk(cid);
    }
  };
  if (typeof root === 'string') walk(root);
  for (const node of components) {
    if (isPlainObject(node) && typeof node.id === 'string' && !seen.has(node.id)) {
      seen.add(node.id);
      out.push(node);
    }
  }
  return out;
}

/**
 * Decompile a canonical `{ title?, root, components, computed? }` tree into
 * readable A2UI Express lines.
 * @param {{ title?: string, root?: string, components?: readonly any[], computed?: readonly any[] }} tree
 * @returns {string}
 */
export function toExpress(tree) {
  if (!isPlainObject(tree) || !Array.isArray(tree.components)) return '';
  const lines = [];

  if (typeof tree.title === 'string') {
    lines.push(`title = ${JSON.stringify(tree.title)}`);
  }

  if (Array.isArray(tree.computed) && tree.computed.length > 0) {
    for (const c of tree.computed) {
      if (!isPlainObject(c) || typeof c.id !== 'string' || typeof c.expr !== 'string') continue;
      if (isPlainObject(c.format)) {
        lines.push(`$${c.id} = ${JSON.stringify(c.expr)} ${formatValue(c.format)}`);
      } else {
        lines.push(`$${c.id} = ${JSON.stringify(c.expr)}`);
      }
    }
  }

  const ordered = orderForDecompile(tree.root ?? '', tree.components);
  for (const node of ordered) {
    if (!isPlainObject(node) || typeof node.id !== 'string' || typeof node.type !== 'string') continue;
    const args = [];
    if (typeof node.componentVersion === 'string') {
      args.push(`componentVersion=${JSON.stringify(node.componentVersion)}`);
    }
    if (isPlainObject(node.props)) {
      for (const key of Object.keys(node.props)) {
        if (node.props[key] === undefined) continue;
        args.push(`${key}=${formatValue(node.props[key])}`);
      }
    }
    if (Array.isArray(node.children)) {
      args.push(`children=${formatChildren(node.children)}`);
    }
    lines.push(`${node.id} = ${node.type}(${args.join(', ')})`);
  }

  return lines.join('\n');
}
