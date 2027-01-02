/**
 * Per-call UI state that survives remounts. A generated UI is mounted more
 * than once over its life: inline while streaming, again beneath the reply
 * when the Turn ends (see turn.ts), and again after a page reload. Interaction
 * state (form values, a submitted flag, the open tab, slider positions, widget
 * `UI.state`) is kept here keyed by tool call id, in memory and mirrored to
 * localStorage so a reload restores it.
 *
 * Storage is best-effort: it can be unavailable (private mode, quota) and the
 * UI must work without it. Entries are bounded in size and count.
 */
import { useCallback, useSyncExternalStore } from 'react'

const LEGACY_PREFIX = 'diui:v1:'
const V2_PREFIX = 'diui:v2:'
const UI_PREFIX = 'diui:v2:ui:'
const DURABLE_PREFIX = 'diui:v2:durable:'
const DEFAULT_SESSION = '_'
/** Longest JSON a single call's state may serialize to. */
export const MAX_STATE_CHARS = 100_000
/** Oldest ephemeral entries are evicted beyond this many stored calls. */
const MAX_ENTRIES = 200
/** Bounded eviction-and-retry attempts on QuotaExceededError. */
const MAX_QUOTA_RETRIES = 8

type Bag = Record<string, unknown>

const uiMemory = new Map<string, Bag>()
const durableMemory = new Map<string, Bag>()
const listeners = new Map<string, Set<() => void>>()
const sharedListeners = new Map<string, Set<() => void>>()

/**
 * A state bag has no prototype. Keys are user-controlled (`Form` field names,
 * which the model writes), so `constructor`, `toString` and `__proto__` are
 * ordinary keys here: a plain `{}` would answer `bag.constructor` with the
 * Object constructor and `bag['__proto__'] = v` would set the prototype
 * instead of storing a value.
 */
function emptyBag(): Bag {
  return Object.create(null) as Bag
}

/** Copy `source`'s own enumerable keys onto a fresh prototype-less bag. */
function toBag(source: Record<string, unknown> | undefined): Bag {
  const bag = emptyBag()
  if (!source || typeof source !== 'object' || Array.isArray(source)) return bag
  for (const key of Object.keys(source)) define(bag, key, source[key])
  return bag
}

/** Define one own key, including `__proto__`, as plain data. */
function define(bag: Bag, key: string, value: unknown): void {
  Object.defineProperty(bag, key, { value, enumerable: true, writable: true, configurable: true })
}

/** Read one own value; the prototype chain must never answer for a bag. */
function readOwn(bag: Bag, key: string): unknown {
  return Object.hasOwn(bag, key) ? bag[key] : undefined
}

/**
 * Root identity of a UI: the tool call that owns it. A composition block is
 * addressed as `<root>#<blockId>` (see `blockUiId`), so several blocks of one
 * answer share a root.
 */
export function rootCallId(callId: string): string {
  const at = callId.indexOf('#')
  return at > 0 ? callId.slice(0, at) : callId
}

/**
 * Keys carry their own visibility. A key prefixed with `<nodeId>:` (table page,
 * open tab, form values, a widget's state) is private to that component; any
 * other key is a shared variable (`threshold`, `rate`) stored under the root
 * call id, so every block of one answer reads and writes the same value.
 */
function isSharedKey(key: string): boolean {
  return !key.includes(':')
}

function scopeOf(callId: string, key: string): string {
  return isSharedKey(key) ? rootCallId(callId) : callId
}

function sessionSegment(sessionId?: string): string {
  return sessionId ? `s_${encodeURIComponent(sessionId)}` : DEFAULT_SESSION
}

function scopedKey(scope: string, sessionId?: string): string {
  return `${sessionSegment(sessionId)}:${scope}`
}

function storage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}

function parseEnvelopeBag(raw: string | null): Bag | undefined {
  if (raw === null) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const stored = (parsed as { v?: unknown }).v
      if (stored && typeof stored === 'object' && !Array.isArray(stored)) return toBag(stored as Record<string, unknown>)
    }
  } catch { /* corrupt or unavailable */ }
  return undefined
}

function loadBag(memory: Map<string, Bag>, prefix: string, scope: string, sessionId?: string): Bag {
  const sKey = scopedKey(scope, sessionId)
  const hit = memory.get(sKey)
  if (hit) return hit
  let bag: Bag | undefined
  try {
    const s = storage()
    if (s) {
      bag = parseEnvelopeBag(s.getItem(prefix + sKey))
      // Anonymous surfaces / legacy golden fixtures without sessionId fall back to v1 read.
      if (!bag && !sessionId) bag = parseEnvelopeBag(s.getItem(LEGACY_PREFIX + scope))
    }
  } catch { /* corrupt or unavailable */ }
  const resolved = bag ?? emptyBag()
  memory.set(sKey, resolved)
  return resolved
}

function loadUi(scope: string, sessionId?: string): Bag {
  return loadBag(uiMemory, UI_PREFIX, scope, sessionId)
}

function loadDurable(scope: string, sessionId?: string): Bag {
  return loadBag(durableMemory, DURABLE_PREFIX, scope, sessionId)
}

function readUiValue(scope: string, key: string, sessionId?: string): unknown {
  const ui = loadUi(scope, sessionId)
  if (Object.hasOwn(ui, key)) return ui[key]
  return readOwn(loadDurable(scope, sessionId), key)
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: unknown; code?: unknown }
  return e.name === 'QuotaExceededError'
    || e.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || e.code === 22
    || e.code === 1014
}

function listEphemeralEntries(s: Storage, excludeKey?: string): { key: string; t: number }[] {
  const keys: { key: string; t: number }[] = []
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i)
    if (!key?.startsWith(UI_PREFIX) || key === excludeKey) continue
    let t = 0
    try { t = (JSON.parse(s.getItem(key) ?? '{}') as { t?: number }).t ?? 0 } catch { /* unreadable */ }
    keys.push({ key, t })
  }
  keys.sort((a, b) => a.t - b.t)
  return keys
}

function evictOldestEphemeral(s: Storage, excludeKey: string, attempt: number): number {
  const entries = listEphemeralEntries(s, excludeKey)
  if (entries.length === 0) return 0
  const overflow = entries.length > MAX_ENTRIES ? entries.length - MAX_ENTRIES : 0
  const count = Math.min(entries.length, Math.max(overflow + 1, 1 << attempt))
  for (const { key } of entries.slice(0, count)) s.removeItem(key)
  return count
}

function persist(storageKey: string, bag: Bag, preserveUiKey?: string): boolean {
  const s = storage()
  if (!s) return false
  const json = JSON.stringify({ t: Date.now(), v: bag })
  const excludeKey = preserveUiKey ?? storageKey
  let written = false
  for (let attempt = 0; attempt <= MAX_QUOTA_RETRIES; attempt++) {
    try {
      s.setItem(storageKey, json)
      if (s.getItem(storageKey) !== json) return false
      written = true
      break
    } catch (err) {
      if (!isQuotaError(err) || attempt === MAX_QUOTA_RETRIES) return false
      let evicted = 0
      try { evicted = evictOldestEphemeral(s, excludeKey, attempt) } catch { return false }
      if (evicted === 0) return false
    }
  }
  if (!written) return false
  // Cleanup failure must not invalidate an otherwise successful recovery write.
  try { evict(s, excludeKey) } catch { /* retry cleanup on a later write */ }
  return true
}

function evict(s: Storage, excludeKey?: string): void {
  const keys = listEphemeralEntries(s, excludeKey)
  const excludedPresent = Boolean(excludeKey?.startsWith(UI_PREFIX) && s.getItem(excludeKey) !== null)
  const limit = excludedPresent ? MAX_ENTRIES - 1 : MAX_ENTRIES
  if (keys.length <= limit) return
  for (const { key } of keys.slice(0, keys.length - limit)) s.removeItem(key)
}

/** Read one value of a call's state. */
export function getUiState<T>(callId: string, key: string, sessionId?: string): T | undefined {
  return readUiValue(scopeOf(callId, key), key, sessionId) as T | undefined
}

function isLegacyNewSessionKeyFor(key: string, sessionId: string): boolean {
  if (!key.startsWith('newSession:')) return false
  try {
    const parsed = JSON.parse(key.slice('newSession:'.length)) as unknown
    return Array.isArray(parsed) && parsed.length >= 1 && parsed[0] === sessionId
  } catch {
    return false
  }
}

function readLegacyKey(scope: string, key: string): unknown {
  const s = storage()
  if (!s) return undefined
  let raw: string | null
  try { raw = s.getItem(LEGACY_PREFIX + scope) } catch { return undefined }
  const legacy = parseEnvelopeBag(raw)
  return legacy ? readOwn(legacy, key) : undefined
}

/** Never interpret unavailable or corrupt recovery storage as a missing launch. */
export function getPersistentUiState<T>(callId: string, key: string, sessionId?: string): T | undefined {
  const scope = scopeOf(callId, key)
  const bag = readPersistentBag(scope, sessionId)
  if (Object.hasOwn(bag, key)) return bag[key] as T
  if (sessionId && isLegacyNewSessionKeyFor(key, sessionId)) {
    return readLegacyKey(scope, key) as T | undefined
  }
  return undefined
}

function readPersistentBag(scope: string, sessionId?: string): Bag {
  const s = storage()
  if (!s) throw new Error('Browser storage is unavailable')
  const raw = s.getItem(DURABLE_PREFIX + scopedKey(scope, sessionId))
  if (raw !== null) return parseStrictBag(raw)
  // Restrict legacy diui:v1: bag fallback strictly to anonymous (!sessionId) surfaces.
  if (!sessionId) {
    const legacyRaw = s.getItem(LEGACY_PREFIX + scope)
    if (legacyRaw !== null) return parseStrictBag(legacyRaw)
  }
  return emptyBag()
}

function parseStrictBag(raw: string): Bag {
  const bag = (JSON.parse(raw) as { v?: unknown } | null)?.v
  if (!bag || typeof bag !== 'object' || Array.isArray(bag)) throw new Error('Invalid recovery state')
  return toBag(bag as Record<string, unknown>)
}

function readEphemeralBag(scope: string, sessionId?: string): Bag | undefined {
  try {
    const s = storage()
    if (!s) return undefined
    return parseEnvelopeBag(s.getItem(UI_PREFIX + scopedKey(scope, sessionId)))
  } catch {
    return undefined
  }
}

/**
 * Write one value. Values must be JSON-serializable; a write that would push
 * the call's state past {@link MAX_STATE_CHARS} is refused.
 * @returns whether the value was stored in memory; persistence is best-effort.
 */
export function setUiState(callId: string, key: string, value: unknown, options?: { durable?: boolean; sessionId?: string }): boolean {
  return writeUiState(callId, key, value, options?.durable ?? false, options?.sessionId)
}

/** Recovery state must reach localStorage before it can authorize an external action. */
export function setPersistentUiState(callId: string, key: string, value: unknown, sessionId?: string): boolean {
  return writeUiState(callId, key, value, true, sessionId)
}

function clearEphemeralShadow(scope: string, sKey: string, key: string, sessionId?: string): void {
  const uiBag = readEphemeralBag(scope, sessionId) ?? uiMemory.get(sKey)
  if (!uiBag || !Object.hasOwn(uiBag, key)) return
  const cleaned = toBag(uiBag)
  delete cleaned[key]
  const s = storage()
  if (Object.keys(cleaned).length === 0) {
    const hasLegacyFallback = !sessionId && (() => {
      try { return s?.getItem(LEGACY_PREFIX + scope) !== null } catch { return false }
    })()
    if (hasLegacyFallback) {
      if (persist(UI_PREFIX + sKey, cleaned, UI_PREFIX + sKey)) uiMemory.set(sKey, cleaned)
      else uiMemory.set(sKey, uiBag)
      return
    }
    let removed = !s
    if (s) {
      try {
        s.removeItem(UI_PREFIX + sKey)
        removed = s.getItem(UI_PREFIX + sKey) === null
      } catch { removed = false }
    }
    if (removed) uiMemory.delete(sKey)
    else uiMemory.set(sKey, uiBag)
    return
  }
  if (persist(UI_PREFIX + sKey, cleaned, UI_PREFIX + sKey)) uiMemory.set(sKey, cleaned)
  else uiMemory.set(sKey, uiBag)
}

/** Delete one durable recovery key directly from `diui:v2:durable:` (and clear any ephemeral shadow). */
export function deletePersistentUiState(callId: string, key: string, sessionId?: string): boolean {
  const shared = isSharedKey(key)
  const scope = shared ? rootCallId(callId) : callId
  const sKey = scopedKey(scope, sessionId)
  let persisted: Bag
  try { persisted = readPersistentBag(scope, sessionId) } catch { return false }
  const s = storage()
  if (!s) return false
  if (Object.hasOwn(persisted, key)) {
    const next = toBag(persisted)
    delete next[key]
    const hasLegacyFallback = !sessionId && (() => {
      try { return s.getItem(LEGACY_PREFIX + scope) !== null } catch { return false }
    })()
    if (Object.keys(next).length === 0 && !hasLegacyFallback) {
      try {
        s.removeItem(DURABLE_PREFIX + sKey)
        if (s.getItem(DURABLE_PREFIX + sKey) !== null) return false
      } catch { return false }
      durableMemory.delete(sKey)
    } else {
      if (!persist(DURABLE_PREFIX + sKey, next, UI_PREFIX + sKey)) return false
      durableMemory.set(sKey, next)
    }
  }
  clearEphemeralShadow(scope, sKey, key, sessionId)
  notifyScope(sKey, shared)
  return true
}

function notifyScope(sKey: string, shared: boolean): void {
  touch(sKey)
  for (const l of [...(listeners.get(sKey) ?? [])]) l()
  if (shared) {
    touchShared(sKey)
    for (const l of [...(sharedListeners.get(sKey) ?? [])]) l()
  }
}

function writeUiState(callId: string, key: string, value: unknown, requirePersistence: boolean, sessionId?: string): boolean {
  const shared = isSharedKey(key)
  const scope = shared ? rootCallId(callId) : callId
  const sKey = scopedKey(scope, sessionId)
  if (requirePersistence) {
    let persisted: Bag
    try { persisted = readPersistentBag(scope, sessionId) } catch { return false }
    const next = toBag(persisted)
    define(next, key, value)
    let json: string
    try { json = JSON.stringify(next) } catch { return false }
    if (json.length > MAX_STATE_CHARS) return false
    if (!persist(DURABLE_PREFIX + sKey, next, UI_PREFIX + sKey)) return false
    durableMemory.set(sKey, next)
    clearEphemeralShadow(scope, sKey, key, sessionId)
    notifyScope(sKey, shared)
    return true
  }
  const persisted = readEphemeralBag(scope, sessionId)
  const next = toBag(persisted ?? loadUi(scope, sessionId))
  define(next, key, value)
  let json: string
  try { json = JSON.stringify(next) } catch { return false }
  if (json.length > MAX_STATE_CHARS) return false
  uiMemory.set(sKey, next)
  persist(UI_PREFIX + sKey, next)
  notifyScope(sKey, shared)
  return true
}

/** Global, monotonically increasing write clock: `uiStateRevision` never goes back. */
let clock = 0
/** Last write tick per storage scope (root id for shared keys, call id for private ones). */
const changedAt = new Map<string, number>()

/** Separate clock and tick map for shared-key writes (keys without `:`), keyed by root call id. */
let sharedClock = 0
const sharedChangedAt = new Map<string, number>()

function touch(sKey: string): void {
  changedAt.set(sKey, ++clock)
}

function touchShared(rootScopeKey: string): void {
  sharedChangedAt.set(rootScopeKey, ++sharedClock)
}

function hasSharedKeys(bag: Bag | undefined): boolean {
  if (!bag) return false
  for (const k of Object.keys(bag)) if (isSharedKey(k)) return true
  return false
}

function applyStorageEventUpdate(memory: Map<string, Bag>, sKey: string, newValue: string | null): void {
  const prev = memory.get(sKey)
  let next: Bag | undefined
  if (newValue === null) {
    memory.delete(sKey)
  } else {
    next = parseEnvelopeBag(newValue) ?? emptyBag()
    memory.set(sKey, next)
  }
  notifyScope(sKey, hasSharedKeys(prev) || hasSharedKeys(next) || sharedListeners.has(sKey))
}

function onStorageEvent(event: StorageEvent): void {
  const s = storage()
  if (event.storageArea && s && event.storageArea !== s) return
  if (event.key === null) {
    const affected = new Set<string>([
      ...uiMemory.keys(),
      ...durableMemory.keys(),
      ...listeners.keys(),
      ...sharedListeners.keys(),
    ])
    uiMemory.clear()
    durableMemory.clear()
    for (const sKey of affected) notifyScope(sKey, sharedListeners.has(sKey))
    return
  }
  if (!event.key.startsWith(V2_PREFIX)) return
  if (event.key.startsWith(UI_PREFIX)) {
    applyStorageEventUpdate(uiMemory, event.key.slice(UI_PREFIX.length), event.newValue)
    return
  }
  if (event.key.startsWith(DURABLE_PREFIX)) {
    applyStorageEventUpdate(durableMemory, event.key.slice(DURABLE_PREFIX.length), event.newValue)
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', onStorageEvent)
}

/**
 * Revision of everything a component under `callId` can see: its own private
 * keys and the shared keys of its root. Subscribing to it re-renders a surface
 * whenever a form field in any block broadcasts a new shared value.
 */
export function uiStateRevision(callId: string, sessionId?: string): number {
  const rootKey = scopedKey(rootCallId(callId), sessionId)
  const ownKey = scopedKey(callId, sessionId)
  return Math.max(changedAt.get(rootKey) ?? 0, changedAt.get(ownKey) ?? 0)
}

/** Revision of shared keys (keys without `:`) under `rootCallId(callId)`. */
export function sharedUiStateRevision(callId: string, sessionId?: string): number {
  return sharedChangedAt.get(scopedKey(rootCallId(callId), sessionId)) ?? 0
}

/**
 * Shared keys live under the root id, so a listener attached to a block must
 * hear the root's writes (and its own); a root listener hears only itself.
 */
function subscribe(callId: string, l: () => void, sessionId?: string): () => void {
  const ownKey = scopedKey(callId, sessionId)
  const rootKey = scopedKey(rootCallId(callId), sessionId)
  const ids = ownKey === rootKey ? [ownKey] : [ownKey, rootKey]
  for (const id of ids) {
    let set = listeners.get(id)
    if (!set) listeners.set(id, set = new Set())
    set.add(l)
  }
  return () => {
    for (const id of ids) {
      const set = listeners.get(id)
      set?.delete(l)
      if (set && set.size === 0) listeners.delete(id)
    }
  }
}

/** Subscribe only to shared-key writes under `rootCallId(callId)`. */
function subscribeShared(callId: string, l: () => void, sessionId?: string): () => void {
  const rootKey = scopedKey(rootCallId(callId), sessionId)
  let set = sharedListeners.get(rootKey)
  if (!set) sharedListeners.set(rootKey, set = new Set())
  set.add(l)
  return () => {
    const current = sharedListeners.get(rootKey)
    current?.delete(l)
    if (current && current.size === 0) sharedListeners.delete(rootKey)
  }
}

const noopUnsubscribe = () => {}
const zeroSnapshot = () => 0

export interface UiStateRevisionOptions {
  /** Only subscribe to shared-key writes (keys without `:`). */
  sharedOnly?: boolean
  /** When false, registers a no-op subscription and returns 0. */
  enabled?: boolean
  /** Session identifier isolating storage and revisions across sessions. */
  sessionId?: string
}

/** `useUiState`-style subscription to {@link uiStateRevision} or {@link sharedUiStateRevision}. */
export function useUiStateRevision(callId: string | undefined, options?: UiStateRevisionOptions): number {
  const id = callId ?? ''
  const enabled = options?.enabled ?? true
  const sharedOnly = options?.sharedOnly ?? false
  const sessionId = options?.sessionId
  const sub = useCallback(
    (l: () => void) => (!enabled ? noopUnsubscribe : sharedOnly ? subscribeShared(id, l, sessionId) : subscribe(id, l, sessionId)),
    [id, enabled, sharedOnly, sessionId],
  )
  const snapshot = !enabled
    ? zeroSnapshot
    : sharedOnly
      ? () => sharedUiStateRevision(id, sessionId)
      : () => uiStateRevision(id, sessionId)
  return useSyncExternalStore(sub, snapshot, snapshot)
}

/**
 * Subscribe to revisions across several call ids (for example, a multi-Choice
 * group spanning composition blocks or separate tool calls in the same turn).
 */
export function useUiStatesRevision(callIds: readonly string[], enabled = true, sessionId?: string): number {
  const key = callIds.join('\0')
  const sub = useCallback(
    (l: () => void) => {
      if (!enabled || callIds.length === 0) return noopUnsubscribe
      const unique = [...new Set(callIds)]
      const unsubs = unique.map(id => subscribe(id, l, sessionId))
      return () => { for (const u of unsubs) u() }
    },
    // `key` captures the ordered list; callers may pass a fresh array per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, enabled, sessionId],
  )
  const snapshot = useCallback(() => {
    if (!enabled || callIds.length === 0) return 0
    let max = 0
    for (const id of callIds) {
      const r = uiStateRevision(id, sessionId)
      if (r > max) max = r
    }
    return max
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, sessionId])
  return useSyncExternalStore(sub, snapshot, snapshot)
}

/**
 * `useState` whose value lives in the call's state bag. With no `callId`
 * (e.g. a test or an anonymous surface) the value lives under the empty id.
 */
export function useUiState<T>(callId: string | undefined, key: string, initial: T | (() => T), sessionId?: string): [T, (next: T | ((prev: T) => T)) => void] {
  const id = callId ?? ''
  const scope = scopeOf(id, key)
  const sub = useCallback((l: () => void) => subscribe(id, l, sessionId), [id, sessionId])
  const stored = useSyncExternalStore(sub, () => readUiValue(scope, key, sessionId), () => readUiValue(scope, key, sessionId)) as T | undefined
  const value = stored === undefined ? (typeof initial === 'function' ? (initial as () => T)() : initial) : stored
  const set = useCallback((next: T | ((prev: T) => T)) => {
    const prev = (readUiValue(scope, key, sessionId) as T | undefined) ?? (typeof initial === 'function' ? (initial as () => T)() : initial)
    setUiState(id, key, typeof next === 'function' ? (next as (p: T) => T)(prev) : next, { sessionId })
  // `initial` is only a fallback for a missing value; it need not be fresh.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, key, scope, sessionId])
  return [value, set]
}

const resetListeners = new Set<() => void>()

/** Register a cleanup hook invoked when {@link resetUiStateMemory} clears in-memory state. */
export function onResetUiStateMemory(listener: () => void): () => void {
  resetListeners.add(listener)
  return () => { resetListeners.delete(listener) }
}

/** Test hook: forget in-memory state (storage is left alone). */
export function resetUiStateMemory(): void {
  uiMemory.clear()
  durableMemory.clear()
  changedAt.clear()
  sharedChangedAt.clear()
  for (const listener of [...resetListeners]) listener()
}
