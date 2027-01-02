/**
 * Pure, zero-dependency widget validation and payload size accounting.
 * Safe to import from both Node Host code and browser bundles.
 * @module deepseek-harness-intelligent-ui/tools/widget-validation
 */

/**
 * Matches `<script` followed by whitespace, `/`, `>`, or end-of-input.
 * Intentionally conservative (consistent with the prior `/<script[\s>]/i` rule):
 * literal `<script` substrings inside attribute values are also rejected rather
 * than relying on quote-aware scanning.
 */
const SCRIPT_TAG_RE = /<script(?:[\s/>]|$)/i;
const DEFAULT_MAX_WIDGET_BYTES = 400_000;
const MAX_MAX_WIDGET_BYTES = 2_000_000;

/**
 * Total character count across all text and string-array fields of a widget payload:
 * `title`, `placeholderMessages`, `css`, `html`, `jsFunctions`, and `jsExpressions`.
 * @param {unknown} args
 * @returns {number}
 */
export function widgetSize(args) {
  if (typeof args !== 'object' || args === null) return 0;
  const record = /** @type {Record<string, unknown>} */ (args);
  let size = 0;
  for (const key of ['title', 'css', 'html', 'jsFunctions']) {
    const value = record[key];
    if (typeof value === 'string') size += value.length;
  }
  for (const key of ['placeholderMessages', 'jsExpressions']) {
    const value = record[key];
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') size += item.length;
      }
    }
  }
  return size;
}

/**
 * Validate `ui_render_widget` arguments (or a composition widget block).
 * @param {unknown} args
 * @param {{ maxWidgetBytes?: number }} [config]
 * @returns {string[]}
 */
export function validateWidget(args, config) {
  const errors = [];
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return ['arguments: expected object'];
  }
  const record = /** @type {Record<string, unknown>} */ (args);
  /** @param {string} k @param {boolean} [required] */
  const str = (k, required) => {
    const v = record[k];
    if (v === undefined) {
      if (required) errors.push(`${k}: required`);
      return;
    }
    if (typeof v !== 'string') errors.push(`${k}: expected string`);
  };
  str('title');
  str('css');
  str('html', true);
  str('jsFunctions');
  if (typeof record.html === 'string' && record.html.trim() === '') {
    errors.push('html: must not be empty');
  }
  for (const k of ['placeholderMessages', 'jsExpressions']) {
    const v = record[k];
    if (v !== undefined && (!Array.isArray(v) || v.some(x => typeof x !== 'string'))) {
      errors.push(`${k}: expected array of strings`);
    }
  }
  if (
    record.initialHeight !== undefined &&
    (typeof record.initialHeight !== 'number' || !Number.isFinite(record.initialHeight) || record.initialHeight <= 0)
  ) {
    errors.push('initialHeight: expected positive number');
  }
  if (typeof record.html === 'string' && SCRIPT_TAG_RE.test(record.html)) {
    errors.push('html: must not contain <script>; put code in jsFunctions/jsExpressions');
  }
  const size = widgetSize(record);
  const rawMaxBytes = config?.maxWidgetBytes;
  const maxBytes = typeof rawMaxBytes === 'number' && Number.isFinite(rawMaxBytes) && rawMaxBytes > 0
    ? Math.min(MAX_MAX_WIDGET_BYTES, Math.max(1, Math.round(rawMaxBytes)))
    : DEFAULT_MAX_WIDGET_BYTES;
  if (size > maxBytes) {
    errors.push(`widget is ${size} characters; the limit is ${maxBytes}`);
  }
  return errors;
}
