/** Browser-side policy: Host config persisted on each tool result's `meta.policy`. */
import { resourceMode } from './resources.ts'

export interface WidgetPolicy {
  cdn: readonly string[]
  allowNetwork: boolean
  maxHeight: number
  sendPromptMaxChars: number
  openLinkOrigins: readonly string[]
  /** When false, `openLink` is denied until a valid Host `meta.policy` arrives. */
  allowOpenLink?: boolean
  /** True while waiting for Host `meta.policy` to settle (streaming / pre-result preview). */
  pending?: boolean
  /** True when settled or stopped without a valid Host `meta.policy` (fail-closed, static). */
  closed?: boolean
  /** Host-approved raster tile provider for Map; null draws the offline outline. */
  mapTiles: MapTiles | null
  /** False in the offline bundle: Image/Gallery/Video show placeholders, never fetch. */
  allowMedia: boolean
  /** Non-empty: the only origins Image/Gallery/Video may load from. */
  mediaOrigins: readonly string[]
}

export interface MapTiles { url: string; attribution: string; maxZoom: number }

const BASE_CLOSED_POLICY = {
  cdn: [],
  allowNetwork: false,
  maxHeight: 2400,
  sendPromptMaxChars: 4000,
  openLinkOrigins: [],
  allowOpenLink: false,
  mapTiles: null,
  allowMedia: false,
  mediaOrigins: [],
} as const

/** Fail-closed policy used when a card has settled or stopped without a valid Host `meta.policy`. */
export const CLOSED_POLICY: WidgetPolicy = Object.freeze({
  ...BASE_CLOSED_POLICY,
  closed: true,
})

/** Fail-closed policy used while streaming before Host `meta.policy` arrives (`phase !== 'result'`). */
export const PENDING_POLICY: WidgetPolicy = Object.freeze({
  ...BASE_CLOSED_POLICY,
  pending: true,
})

/** Default field values for a valid Host `meta.policy` object when legacy fields are omitted. */
export const DEFAULT_POLICY: WidgetPolicy = Object.freeze({
  cdn: ['https://esm.sh', 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
  allowNetwork: false,
  maxHeight: 2400,
  sendPromptMaxChars: 4000,
  openLinkOrigins: [],
  mapTiles: null,
  allowMedia: resourceMode !== 'offline',
  mediaOrigins: [],
})

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every(x => typeof x === 'string') ? v as string[] : undefined

/**
 * Read `meta.policy` defensively; returns `CLOSED_POLICY` (fail closed, static)
 * whenever `meta` or `meta.policy` is absent or malformed, and fails closed
 * per capability field when `meta.policy` omits or supplies invalid types for
 * `cdn`, `allowNetwork`, `openLinkOrigins`, `mapTiles`, `allowMedia`, or
 * `mediaOrigins`.
 * @param meta - persisted `result.meta` (any shape).
 */
export function policyFromMeta(meta: unknown): WidgetPolicy {
  const p = (meta && typeof meta === 'object' ? (meta as Record<string, unknown>).policy : undefined) as Record<string, unknown> | undefined
  if (!p || typeof p !== 'object' || Array.isArray(p)) return CLOSED_POLICY
  const num = (v: unknown, d: number) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d
  const openLinkOrigins = strings(p.openLinkOrigins)
  const allowOpenLink = p.allowOpenLink !== false && openLinkOrigins !== undefined
  const mediaOrigins = strings(p.mediaOrigins)
  const mediaOriginsValid = p.mediaOrigins === undefined || mediaOrigins !== undefined
  const allowMedia = resourceMode !== 'offline' && p.allowMedia === true && mediaOriginsValid
  const mediaClosed = resourceMode !== 'offline' && !allowMedia && p.allowMedia !== false
  return {
    cdn: resourceMode === 'offline' ? [] : (strings(p.cdn) ?? []),
    allowNetwork: resourceMode !== 'offline' && p.allowNetwork === true,
    maxHeight: num(p.maxHeight, DEFAULT_POLICY.maxHeight),
    sendPromptMaxChars: num(p.sendPromptMaxChars, DEFAULT_POLICY.sendPromptMaxChars),
    openLinkOrigins: allowOpenLink ? openLinkOrigins : [],
    ...(allowOpenLink ? {} : { allowOpenLink: false }),
    // A replayed online policy cannot reopen network access in the offline bundle.
    mapTiles: resourceMode === 'offline' ? null : mapTilesFrom(p.mapTiles),
    allowMedia,
    mediaOrigins: mediaOrigins ?? [],
    ...(mediaClosed ? { closed: true } : {}),
  }
}

/** Same rules as the Host: https template with {z}/{x}/{y}; anything else means no tiles. */
function mapTilesFrom(v: unknown): MapTiles | null {
  if (!v || typeof v !== 'object') return null
  const t = v as Record<string, unknown>
  if (typeof t.url !== 'string' || !/^https:\/\/[^/?#\s]+\/\S*$/.test(t.url) || !['{z}', '{x}', '{y}'].every(k => (t.url as string).includes(k))) return null
  const maxZoom = typeof t.maxZoom === 'number' && Number.isInteger(t.maxZoom) ? Math.max(1, Math.min(22, t.maxZoom)) : 19
  return { url: t.url, attribution: typeof t.attribution === 'string' ? t.attribution.slice(0, 300) : '', maxZoom }
}
