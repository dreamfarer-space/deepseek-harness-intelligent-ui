/**
 * Plugin configuration (Schemastery). Every field is deployment-tunable; the
 * Plugins page renders this schema. Widget policy fields are `volatile`: the
 * official settings service (Desktop forms, Remote clients) edits them live,
 * and every read goes through {@link resolveConfig}'s getters, so the next
 * tool call sees the new value without remounting the plugin. Tool and
 * guidance switches stay structural because they change what is registered.
 * Browser-relevant fields travel to the
 * client through each tool result's `presentationMeta` (see {@link clientPolicy}).
 * @module deepseek-harness-intelligent-ui/config
 */
import { RESOURCE_MODE } from './resource-mode.js';
import Schema from '@deepseek-ai/schemastery';

export const DEFAULTS = Object.freeze({
  enableCatalog: true,
  enableWidget: true,
  enableCompose: true,
  injectGuidance: true,
  lenientValidation: true,
  cdnAllowlist: Object.freeze(['https://esm.sh', 'https://cdn.jsdelivr.net', 'https://unpkg.com']),
  allowNetwork: false,
  maxWidgetHeight: 2400,
  maxWidgetBytes: 400000,
  sendPromptMaxChars: 4000,
  openLinkAllowedOrigins: Object.freeze([]),
  mapTileUrl: '',
  mapTileAttribution: '',
  mapTileMaxZoom: 19,
  mediaAllowedOrigins: Object.freeze([]),
});

export const VOLATILE_BOUNDS = Object.freeze({
  maxWidgetHeight: Object.freeze({ min: 200, max: 8000 }),
  maxWidgetBytes: Object.freeze({ min: 10_000, max: 2_000_000 }),
  sendPromptMaxChars: Object.freeze({ min: 100, max: 20_000 }),
  mapTileMaxZoom: Object.freeze({ min: 1, max: 22 }),
});

export const Config = Schema.object({
  enableCatalog: Schema.boolean().default(DEFAULTS.enableCatalog)
    .description('Register `ui_render` (declarative cards, tables, charts, forms).'),
  enableWidget: Schema.boolean().default(DEFAULTS.enableWidget)
    .description('Register `ui_render_widget` (sandboxed streaming HTML/CSS/JS widgets).'),
  enableCompose: Schema.boolean().default(DEFAULTS.enableCompose)
    .description('Register `ui_compose` (one answer that interleaves markdown, native components and widgets). Needs at least one UI capability.'),
  injectGuidance: Schema.boolean().default(DEFAULTS.injectGuidance)
    .description('Add a system-prompt section telling the model when and how to answer with UI.'),
  lenientValidation: Schema.boolean().default(DEFAULTS.lenientValidation)
    .description('Lenient validation mode: automatically normalize recoverable model schema mistakes (such as top-level component props, option-level sessionTarget on Choice, Alert items array, or Timeline children) with warnings instead of rejecting the whole UI.'),
  cdnAllowlist: Schema.array(Schema.string()).default([...DEFAULTS.cdnAllowlist]).volatile()
    .description('Origins widgets may load scripts, styles, fonts and images from (CSP).'),
  allowNetwork: Schema.boolean().default(DEFAULTS.allowNetwork).volatile()
    .description('Allow widgets to fetch()/WebSocket to the CDN allowlist (CSP connect-src). Off: no script network calls. Resource elements (img/script/style/font/media) still reach allowlisted origins; set cdnAllowlist to [] to block external resource requests. Self-navigation can still send data in its URL.'),
  maxWidgetHeight: Schema.natural().min(VOLATILE_BOUNDS.maxWidgetHeight.min).max(VOLATILE_BOUNDS.maxWidgetHeight.max).default(DEFAULTS.maxWidgetHeight).volatile()
    .description('Maximum widget frame height in pixels.'),
  maxWidgetBytes: Schema.natural().min(VOLATILE_BOUNDS.maxWidgetBytes.min).max(VOLATILE_BOUNDS.maxWidgetBytes.max).default(DEFAULTS.maxWidgetBytes).volatile()
    .description('Reject widgets whose html+css+js exceed this many characters.'),
  sendPromptMaxChars: Schema.natural().min(VOLATILE_BOUNDS.sendPromptMaxChars.min).max(VOLATILE_BOUNDS.sendPromptMaxChars.max).default(DEFAULTS.sendPromptMaxChars).volatile()
    .description('Longest message a widget, button or form may send back to the conversation.'),
  openLinkAllowedOrigins: Schema.array(Schema.string()).default([]).volatile()
    .description('If non-empty, widgets may only open https links on these origins.'),
  mapTileUrl: Schema.string().default(DEFAULTS.mapTileUrl).volatile()
    .description('Raster tile URL template for the Map component, e.g. `https://tile.openstreetmap.org/{z}/{x}/{y}.png` (https, with {z}, {x} and {y}). Empty: maps draw the built-in offline world outline. Follow the provider usage policy.'),
  mapTileAttribution: Schema.string().default(DEFAULTS.mapTileAttribution).volatile()
    .description('Attribution shown on every tiled map, e.g. `© OpenStreetMap contributors`. Required by most tile providers.'),
  mapTileMaxZoom: Schema.natural().min(VOLATILE_BOUNDS.mapTileMaxZoom.min).max(VOLATILE_BOUNDS.mapTileMaxZoom.max).default(DEFAULTS.mapTileMaxZoom).volatile()
    .description('Highest zoom level the tile provider serves.'),
  mediaAllowedOrigins: Schema.array(Schema.string()).default([]).volatile()
    .description('If non-empty, Image, Gallery, Video and Audio components load media only from these https origins; other sources show a placeholder. Empty: any https source (loaded without a Referer).'),
}).i18n({
  'zh-CN': {
    enableCatalog: '注册 `ui_render`（声明式卡片、表格、图表、表单）。',
    enableWidget: '注册 `ui_render_widget`（沙箱中流式渲染的 HTML/CSS/JS 组件）。',
    enableCompose: '注册 `ui_compose`（在一个回答中穿插 Markdown、原生组件和 Widget）。至少需要开启一种 UI 能力。',
    injectGuidance: '在系统提示词中加入何时、如何用 UI 作答的说明。',
    lenientValidation: '宽容校验模式：对可恢复的模型参数结构偏差（如组件属性平铺在顶层、Choice 选项级 sessionTarget、Alert 使用 items 数组、Timeline 误用 children 等）自动归一化并降级为警告，避免整篇回答被拒重发。',
    cdnAllowlist: 'Widget 可加载脚本、样式、字体和图片的来源（CSP）。',
    allowNetwork: '允许 Widget 对 CDN 白名单发起 fetch()/WebSocket（CSP connect-src）。关闭时禁止脚本网络调用；图片、脚本、样式、字体和媒体仍可请求白名单来源。将 cdnAllowlist 设为空数组可阻止外部资源请求，但不能阻止组件自身导航及其 URL 携带的数据。',
    maxWidgetHeight: 'Widget 框架的最大高度（像素）。',
    maxWidgetBytes: 'html+css+js 总字符数超过此值的 Widget 会被拒绝。',
    sendPromptMaxChars: 'Widget、按钮或表单回传到对话的消息最大长度。',
    openLinkAllowedOrigins: '非空时，Widget 只能打开这些来源下的 https 链接。',
    mapTileUrl: 'Map 组件的栅格瓦片 URL 模板，例如 `https://tile.openstreetmap.org/{z}/{x}/{y}.png`（https，需含 {z}、{x}、{y}）。留空时地图绘制内置的离线世界轮廓。请遵守瓦片服务商的使用政策。',
    mapTileAttribution: '瓦片地图上始终显示的署名，例如 `© OpenStreetMap contributors`。多数瓦片服务商要求署名。',
    mapTileMaxZoom: '瓦片服务商提供的最大缩放级别。',
    mediaAllowedOrigins: '非空时，Image、Gallery、Video 和 Audio 组件只从这些 https 来源加载媒体，其他来源显示占位提示。留空：允许任意 https 来源（加载时不发送 Referer）。',
  },
});

/**
 * Clamp a finite numeric value to integer schema bounds, or fall back when
 * the value is non-numeric or non-finite (`NaN`, `Infinity`, `-Infinity`).
 * @param {unknown} value
 * @param {number} fallback
 * @param {{ min: number, max: number }} bounds
 * @returns {number}
 */
function normalizeNatural(value, fallback, bounds) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(bounds.min, Math.min(bounds.max, Math.round(value)));
}

/**
 * Normalize `maxWidgetBytes`: volatile writes are clamped to schema bounds
 * (`10000..2000000`), while direct non-volatile callers may supply stricter
 * positive integer limits (`1..2000000`) without being silently loosened.
 * @param {unknown} value
 * @param {boolean} isVolatile
 * @returns {number}
 */
function normalizeMaxWidgetBytes(value, isVolatile) {
  if (isVolatile) return normalizeNatural(value, DEFAULTS.maxWidgetBytes, VOLATILE_BOUNDS.maxWidgetBytes);
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DEFAULTS.maxWidgetBytes;
  return Math.min(VOLATILE_BOUNDS.maxWidgetBytes.max, Math.max(1, Math.round(value)));
}

/**
 * Return `value` if it is a boolean, otherwise `fallback`.
 * @param {unknown} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
function normalizeBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Return `value` if it is a string, otherwise `fallback`.
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function normalizeString(value, fallback) {
  return typeof value === 'string' ? value : fallback;
}

/** @param {unknown} value @returns {value is readonly string[]} */
function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Normalize `cdnAllowlist`: unset (`undefined`) uses `DEFAULTS.cdnAllowlist`;
 * any defined non-array or array containing non-strings fails closed to `[]`.
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeCdnAllowlist(value) {
  if (value === undefined) return [...DEFAULTS.cdnAllowlist];
  return isStringArray(value) ? [...value] : [];
}

/**
 * Normalize an origin allowlist where `[]` means unrestricted HTTPS:
 * unset (`undefined`) returns `[]`, a valid string array returns a fresh copy,
 * and any malformed defined value returns `null` so `clientPolicy` fails closed
 * instead of treating it as unrestricted.
 * @param {unknown} value
 * @returns {string[] | null}
 */
function normalizeOriginAllowlist(value) {
  if (value === undefined) return [];
  return isStringArray(value) ? [...value] : null;
}

/** @type {Record<string, (value: unknown, isVolatile: boolean) => unknown>} */
const VOLATILE_NORMALIZERS = Object.freeze({
  cdnAllowlist: (value) => normalizeCdnAllowlist(value),
  allowNetwork: (value) => normalizeBoolean(value, DEFAULTS.allowNetwork),
  maxWidgetHeight: (value) => normalizeNatural(value, DEFAULTS.maxWidgetHeight, VOLATILE_BOUNDS.maxWidgetHeight),
  maxWidgetBytes: (value, isVolatile) => normalizeMaxWidgetBytes(value, isVolatile),
  sendPromptMaxChars: (value) => normalizeNatural(value, DEFAULTS.sendPromptMaxChars, VOLATILE_BOUNDS.sendPromptMaxChars),
  openLinkAllowedOrigins: (value) => normalizeOriginAllowlist(value),
  mapTileUrl: (value) => normalizeString(value, DEFAULTS.mapTileUrl),
  mapTileAttribution: (value) => normalizeString(value, DEFAULTS.mapTileAttribution),
  mapTileMaxZoom: (value) => normalizeNatural(value, DEFAULTS.mapTileMaxZoom, VOLATILE_BOUNDS.mapTileMaxZoom),
  mediaAllowedOrigins: (value) => normalizeOriginAllowlist(value),
});

/**
 * Normalize raw config onto defaults (tests and direct callers may skip Schemastery).
 * Volatile fields arrive as live `{ get() }` references; each property is a
 * getter so callers always read the current value, coerced and clamped to the
 * declared `Config` schema bounds.
 * @param {Partial<typeof DEFAULTS> | Record<string, unknown> | undefined} raw
 * @returns {typeof DEFAULTS}
 */
export function resolveConfig(raw) {
  const source = raw || {};
  for (const key of Object.keys(source)) {
    if (!(key in DEFAULTS)) throw new TypeError(`deepseek-harness-intelligent-ui: unknown config key "${key}"`);
  }
  const config = {};
  for (const key of Object.keys(DEFAULTS)) {
    const normalize = Object.hasOwn(VOLATILE_NORMALIZERS, key) ? VOLATILE_NORMALIZERS[key] : undefined;
    Object.defineProperty(config, key, {
      enumerable: true,
      get() {
        const entry = source[key];
        const isVolatile = isVolatileRef(entry);
        const value = isVolatile ? entry.get() : entry;
        if (normalize) return normalize(value, isVolatile);
        return value === undefined ? DEFAULTS[key] : value;
      },
    });
  }
  return /** @type {typeof DEFAULTS} */ (config);
}

/** @param {unknown} value @returns {value is { get(): unknown }} */
function isVolatileRef(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && typeof value.get === 'function';
}

/**
 * The browser-relevant policy persisted on each tool result so replays render
 * with the same constraints the Host had at call time.
 * @param {typeof DEFAULTS} config
 */
export function clientPolicy(config) {
  const openLinkValid = isStringArray(config.openLinkAllowedOrigins);
  const mediaValid = isStringArray(config.mediaAllowedOrigins);
  return {
    cdn: RESOURCE_MODE === 'offline' ? [] : (isStringArray(config.cdnAllowlist) ? [...config.cdnAllowlist] : []),
    allowNetwork: RESOURCE_MODE === 'offline' ? false : config.allowNetwork === true,
    maxHeight: config.maxWidgetHeight,
    sendPromptMaxChars: config.sendPromptMaxChars,
    openLinkOrigins: openLinkValid ? [...config.openLinkAllowedOrigins] : [],
    ...(openLinkValid ? {} : { allowOpenLink: false }),
    mapTiles: RESOURCE_MODE === 'offline' ? null : mapTiles(config),
    allowMedia: RESOURCE_MODE !== 'offline' && mediaValid,
    mediaOrigins: mediaValid ? [...config.mediaAllowedOrigins] : [],
  };
}

/**
 * The Host-approved tile provider, or null when none is configured or the
 * template is unusable (the Map component then draws its offline outline).
 * @param {typeof DEFAULTS} config
 * @returns {{ url: string, attribution: string, maxZoom: number } | null}
 */
export function mapTiles(config) {
  const url = typeof config.mapTileUrl === 'string' ? config.mapTileUrl.trim() : '';
  if (!/^https:\/\/[^/?#\s]+\/\S*$/.test(url) || !['{z}', '{x}', '{y}'].every(p => url.includes(p))) return null;
  const maxZoom = Number.isInteger(config.mapTileMaxZoom)
    ? Math.max(VOLATILE_BOUNDS.mapTileMaxZoom.min, Math.min(VOLATILE_BOUNDS.mapTileMaxZoom.max, config.mapTileMaxZoom))
    : DEFAULTS.mapTileMaxZoom;
  return { url, attribution: String(config.mapTileAttribution ?? '').slice(0, 300), maxZoom };
}
