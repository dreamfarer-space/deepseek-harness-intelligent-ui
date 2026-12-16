/**
 * Systematic server-side component repair for `validateTree(..., { lenient: true })`.
 *
 * Inspired by `a2ui-playground`'s `repair.ts`, repairs predictable LLM drift
 * instead of rejecting the entire UI:
 * - Coerce stringified numbers (`"42"`, `"$1,200"`, `"85%"`), stringified
 *   booleans (`"true"`/`"false"`), and case-insensitive enum values (`"BAR"` -> `"bar"`).
 * - Map common prop aliases when a required prop is missing and the alias is
 *   not a declared prop of that component.
 * - Drop invalid optional props (with a structured repair warning) rather than
 *   failing the whole component, while keeping all security checks (HTTPS URLs,
 *   credentials, prototype-pollution guards, size/depth limits, controlled
 *   `dataRef`/`actionId` rules) strictly intact and unrelaxed.
 *
 * Pure ESM, zero runtime dependencies.
 * @module deepseek-harness-intelligent-ui/catalog/repair
 */

const PROTOTYPE_KEYS = new Set([
  '__proto__', 'constructor', 'toString', 'hasOwnProperty',
  'valueOf', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString',
]);

/**
 * Security-sensitive or controlled props that must NEVER be silently dropped
 * when invalid — they must always reach strict validation and fail if malformed.
 */
const NEVER_DROP_PROPS = new Set([
  'src', 'creditUrl', 'poster', 'url',
  'dataRef', 'action', 'bindKey', 'sessionTarget',
]);

/**
 * Common prop aliases mapped only when `target` is a required prop of the
 * component, `props[target]` is missing, and `alias` is NOT a declared prop of
 * that component.
 */
const REQUIRED_PROP_ALIASES = Object.freeze({
  text: ['content', 'title', 'label', 'body', 'message', 'value'],
  code: ['text', 'content', 'source'],
  tex: ['latex', 'formula', 'expr', 'code', 'text'],
  data: ['rows', 'items', 'value', 'json'],
  items: ['rows', 'entries', 'data', 'options', 'events', 'steps'],
  label: ['title', 'text', 'name'],
  question: ['title', 'label', 'text'],
  options: ['items', 'choices'],
  fields: ['items', 'inputs'],
  entries: ['items', 'files'],
  events: ['items'],
  images: ['items', 'photos'],
});

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Parse a stringified numeric value such as `"42"`, `"-3.14"`, `"$1,200"`,
 * `"€1,200.50"`, `"1,200"`, or `"85%"`. Returns `undefined` when not numeric.
 * @param {string} raw
 * @returns {number | undefined}
 */
export function coerceNumberString(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Optional leading sign, optional currency symbol, digits with optional comma grouping,
  // optional decimal part, optional trailing `%`.
  const match = /^([+-]?)\s*[$€£¥₩₹]?\s*([+-]?)(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?|\.\d+)([eE][+-]?\d+)?\s*(%?)$/.exec(trimmed);
  if (!match) return undefined;
  const sign1 = match[1];
  const sign2 = match[2];
  if (sign1 && sign2) return undefined;
  const sign = sign1 || sign2;
  const body = match[3].replace(/,/g, '');
  const exp = match[4] || '';
  const num = Number(`${sign}${body}${exp}`);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * Parse a stringified boolean (`"true"` / `"false"`, case-insensitive).
 * @param {string} raw
 * @returns {boolean | undefined}
 */
export function coerceBooleanString(raw) {
  if (typeof raw !== 'string') return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return undefined;
}

/**
 * Match a string case-insensitively against an enum's allowed values.
 * @param {string} raw
 * @param {readonly string[]} values
 * @returns {string | undefined}
 */
export function coerceEnumString(raw, values) {
  if (typeof raw !== 'string' || !Array.isArray(values)) return undefined;
  if (values.includes(raw)) return undefined;
  const trimmed = raw.trim().toLowerCase();
  return values.find(v => typeof v === 'string' && v.toLowerCase() === trimmed);
}

/**
 * Check whether a value is minimally compatible with a prop spec's expected
 * top-level kind (used to guard alias mapping and optional prop dropping).
 */
function matchesSpec(value, spec) {
  if (!spec) return true;
  switch (spec.type) {
    case 'any':
      return true;
    case 'string':
      if (typeof value !== 'string') return false;
      if (spec.max !== undefined && value.length > spec.max) return false;
      if (spec.pattern instanceof RegExp && !spec.pattern.test(value)) return false;
      return true;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (spec.min !== undefined && value < spec.min) return false;
      if (spec.max !== undefined && value > spec.max) return false;
      return true;
    case 'boolean':
      return typeof value === 'boolean';
    case 'scalar':
      return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
    case 'enum':
      return Array.isArray(spec.values) && spec.values.includes(value);
    case 'array':
      if (!Array.isArray(value)) return false;
      if (spec.max !== undefined && value.length > spec.max) return false;
      if (spec.items) return value.every(item => matchesSpec(item, spec.items));
      return true;
    case 'object':
      if (!isPlainObject(value)) return false;
      if (!spec.props) return true;
      for (const [k, s] of Object.entries(spec.props)) {
        if (value[k] === undefined) {
          if (s.required) return false;
          continue;
        }
        if (!matchesSpec(value[k], s)) return false;
      }
      for (const k of Object.keys(value)) {
        if (!Object.hasOwn(spec.props, k)) return false;
      }
      return true;
    case 'union':
      return Array.isArray(spec.anyOf) && spec.anyOf.some(sub => matchesSpec(value, sub));
    default:
      return false;
  }
}

/**
 * Check whether a value violates a size/length limit (which must be rejected,
 * not silently dropped).
 */
function isLimitViolation(value, spec) {
  if (!spec) return false;
  if (spec.type === 'string' && typeof value === 'string' && spec.max !== undefined && value.length > spec.max) {
    return true;
  }
  if (spec.type === 'array' && Array.isArray(value) && spec.max !== undefined && value.length > spec.max) {
    return true;
  }
  return false;
}

/**
 * Check whether an alias value is plausible for a required prop spec.
 */
function isAliasCompatible(value, spec) {
  if (value === undefined || value === null) return false;
  if (spec.type === 'any') return true;
  if (spec.type === 'string') return typeof value === 'string';
  if (spec.type === 'array') return Array.isArray(value);
  if (spec.type === 'object') return isPlainObject(value);
  if (spec.type === 'number') return typeof value === 'number' || coerceNumberString(value) !== undefined;
  if (spec.type === 'boolean') return typeof value === 'boolean' || coerceBooleanString(value) !== undefined;
  if (spec.type === 'scalar') return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
  return true;
}

/**
 * Recursively coerce a value according to its prop spec.
 * @param {unknown} value
 * @param {any} spec
 * @param {string} path
 * @param {string} prop
 * @param {Array<object>} repairs
 * @returns {{ changed: boolean, value: unknown }}
 */
function coerceValue(value, spec, path, prop, repairs) {
  if (!spec || value === undefined || value === null) return { changed: false, value };

  if (spec.type === 'number') {
    if (typeof value === 'string') {
      const n = coerceNumberString(value);
      if (n !== undefined) {
        repairs.push({
          path,
          kind: 'coerce',
          prop,
          from: value,
          to: n,
          message: `${path}: coerced string ${JSON.stringify(value)} to number ${n}`,
        });
        return { changed: true, value: n };
      }
    }
    return { changed: false, value };
  }

  if (spec.type === 'boolean') {
    if (typeof value === 'string') {
      const b = coerceBooleanString(value);
      if (b !== undefined) {
        repairs.push({
          path,
          kind: 'coerce',
          prop,
          from: value,
          to: b,
          message: `${path}: coerced string ${JSON.stringify(value)} to boolean ${b}`,
        });
        return { changed: true, value: b };
      }
    }
    return { changed: false, value };
  }

  if (spec.type === 'enum') {
    if (typeof value === 'string') {
      const matched = coerceEnumString(value, spec.values);
      if (matched !== undefined) {
        repairs.push({
          path,
          kind: 'coerce',
          prop,
          from: value,
          to: matched,
          message: `${path}: coerced enum ${JSON.stringify(value)} to ${JSON.stringify(matched)}`,
        });
        return { changed: true, value: matched };
      }
    }
    return { changed: false, value };
  }

  if (spec.type === 'union' && Array.isArray(spec.anyOf)) {
    // Only coerce number inside a union when the union accepts `number` and does NOT accept `string` or `scalar`.
    const acceptsString = spec.anyOf.some(s => s.type === 'string' || s.type === 'scalar');
    const numberSub = !acceptsString ? spec.anyOf.find(s => s.type === 'number') : undefined;
    if (numberSub && typeof value === 'string') {
      return coerceValue(value, numberSub, path, prop, repairs);
    }
    return { changed: false, value };
  }

  if (spec.type === 'array' && Array.isArray(value) && spec.items) {
    let anyChanged = false;
    for (let i = 0; i < value.length; i++) {
      const res = coerceValue(value[i], spec.items, `${path}[${i}]`, prop, repairs);
      if (res.changed) {
        value[i] = res.value;
        anyChanged = true;
      }
    }
    return { changed: anyChanged, value };
  }

  if (spec.type === 'object' && isPlainObject(value) && spec.props) {
    const changed = repairObjectProps(value, spec.props, path, repairs, false);
    return { changed, value };
  }

  return { changed: false, value };
}

/**
 * Repair an object's props against a spec map (mutates `props` in place).
 * @param {Record<string, unknown>} props
 * @param {Record<string, any>} specs
 * @param {string} path
 * @param {Array<object>} repairs
 * @param {boolean} isTopLevel
 * @returns {boolean} true if any repair was applied.
 */
function repairObjectProps(props, specs, path, repairs, isTopLevel) {
  let repaired = false;

  // 1. Map common prop aliases for missing required props (top-level only).
  if (isTopLevel) {
    for (const [target, spec] of Object.entries(specs)) {
      if (!spec.required || props[target] !== undefined) continue;
      const aliases = REQUIRED_PROP_ALIASES[target];
      if (!aliases) continue;
      for (const alias of aliases) {
        if (PROTOTYPE_KEYS.has(alias) || Object.hasOwn(specs, alias)) continue;
        if (!Object.hasOwn(props, alias) || props[alias] === undefined) continue;
        if (!isAliasCompatible(props[alias], spec)) continue;
        props[target] = props[alias];
        delete props[alias];
        repaired = true;
        repairs.push({
          path: `${path}.${alias}`,
          kind: 'alias',
          prop: target,
          from: alias,
          to: target,
          message: `${path}.${alias}: mapped prop alias ${JSON.stringify(alias)} to ${JSON.stringify(target)}`,
        });
        break;
      }
    }
  }

  // 2. Coerce declared props (and recursively nested objects/arrays).
  for (const [key, spec] of Object.entries(specs)) {
    if (!Object.hasOwn(props, key) || props[key] === undefined) continue;
    if (PROTOTYPE_KEYS.has(key)) continue;
    const res = coerceValue(props[key], spec, `${path}.${key}`, key, repairs);
    if (res.changed) {
      props[key] = res.value;
      repaired = true;
    }
  }

  // 3. Drop invalid optional props (declared with !spec.required) that still fail
  //    spec checks after coercion, while never touching security/controlled/limit rules.
  if (isTopLevel) {
    for (const [key, spec] of Object.entries(specs)) {
      if (spec.required) continue;
      if (!Object.hasOwn(props, key) || props[key] === undefined) continue;
      if (PROTOTYPE_KEYS.has(key) || NEVER_DROP_PROPS.has(key)) continue;
      const val = props[key];
      if (isLimitViolation(val, spec)) continue;
      // Never drop objects that contain prototype pollution keys.
      if (isPlainObject(val) && Object.keys(val).some(k => PROTOTYPE_KEYS.has(k))) continue;
      if (!matchesSpec(val, spec)) {
        delete props[key];
        repaired = true;
        repairs.push({
          path: `${path}.${key}`,
          kind: 'drop',
          prop: key,
          from: val,
          message: `${path}.${key}: dropped invalid optional prop ${JSON.stringify(key)}`,
        });
      }
    }
  }

  return repaired;
}

/**
 * Repair a list of component nodes against the built-in catalog definitions.
 * Mutates `components` in place and returns structured repair records + warnings.
 *
 * @param {unknown[]} components
 * @param {Record<string, { props?: Record<string, any> }>} catalog - built-in CATALOG map.
 * @returns {{
 *   repaired: boolean,
 *   repairs: Array<{ path: string, kind: 'coerce' | 'alias' | 'drop', prop: string, from?: unknown, to?: unknown, message: string }>,
 *   warnings: string[],
 * }}
 */
export function repairTreeComponents(components, catalog) {
  const repairs = [];
  if (!Array.isArray(components) || !isPlainObject(catalog)) {
    return { repaired: false, repairs, warnings: [] };
  }

  let repaired = false;
  components.forEach((node, i) => {
    if (!isPlainObject(node) || typeof node.type !== 'string') return;
    if (!Object.hasOwn(catalog, node.type)) return;
    const entry = catalog[node.type];
    if (!entry || !isPlainObject(entry.props) || !isPlainObject(node.props)) return;
    const idLabel = typeof node.id === 'string' && node.id ? `(${node.id})` : '';
    const path = `components[${i}]${idLabel}.props`;
    if (repairObjectProps(node.props, entry.props, path, repairs, true)) {
      repaired = true;
    }
  });

  return {
    repaired,
    repairs,
    warnings: repairs.map(r => r.message),
  };
}
