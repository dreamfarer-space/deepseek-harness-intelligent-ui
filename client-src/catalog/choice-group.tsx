/**
 * Coordinated multi-Choice submission (Issue #109).
 *
 * When a UI tree, composition, tab panel, or assistant turn renders two or more
 * Choice cards with compatible session targets, users can answer them in any
 * order and confirm once: every chosen answer is combined into a single message
 * (so none are dropped) and every participating Choice locks together.
 *
 * Ownership is tracked per submitted/frozen batch (by member keys) AND mirrored
 * via durable per-member `:frozenBatch` references, so:
 * - Already-submitted groups stay locked without locking newly patched Choices.
 * - Standalone Choices with a pending frozen new-session launch keep their own
 *   Retry launch surface and are never absorbed into a later group.
 * - Frozen multi-Choice groups remain frozen across turns, patches, and scope
 *   changes (e.g. TurnTail -> PatchView or Surface -> TurnTail), retaining their
 *   exact original payload, uiId/callId, and launch actionId, with exactly one
 *   live Retry launch entry on the page.
 * - Nested Tabs form independent ChoiceGroup scopes without blocking or leaking
 *   into enclosing groups.
 */
import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { componentEntry, validateComponentVersion, validateProps } from '../../src/catalog/catalog.js'
import { resolveComputedProps } from '../../src/catalog/computed.js'
import { BridgeGuard, formatChoiceGroupSubmission } from '../bridge.ts'
import type { WidgetPolicy } from '../policy.ts'
import { getUiState, setPersistentUiState, setUiState, useUiState, useUiStatesRevision } from '../state.ts'
import type { Translate } from '../types/dsh.ts'
import type { ComputedContext } from './computed-context.ts'
import { extensionRenderer } from './extensions.tsx'

export type SessionTarget = 'current' | 'new'
export type ChoiceGroupScope = 'turn' | 'surface' | 'tab'

export interface ChoiceOption {
  id?: string
  label: string
  description?: string
  prompt: string
}

export interface ChoiceProps {
  question: string
  options: ChoiceOption[]
  recommended?: string
  submitLabel?: string
  sessionTarget?: SessionTarget
  multiple?: boolean
  minSelect?: number
  maxSelect?: number
  variant?: 'cards' | 'chips'
}

export interface ChoiceNodeShape {
  id: string
  type: string
  componentVersion?: string
  props?: Record<string, unknown>
  children?: string[]
}

export interface ChoiceItem {
  /** Storage callId where `${nodeId}:picked`, `${nodeId}:pickedMulti`, `${nodeId}:done`, `${nodeId}:launchPrompt`, and `${nodeId}:frozenBatch` live. */
  callId: string
  nodeId: string
  props: ChoiceProps
}

export interface ChoiceSelection {
  isMulti: boolean
  index: number
  option: ChoiceOption | undefined
  selectedIndices: number[]
  selectedOptions: ChoiceOption[]
  minReq: number
  maxReq: number
  hasValidSelection: boolean
  promptPayload: string
  groupPromptPayload: string
  launchSuffix: string
}

export interface SendEnv {
  callId?: string
  t: Translate
  policy: WidgetPolicy
  send: (text: string) => Promise<void>
  sendNewSession?: (text: string, nodeId: string, uiId?: string) => Promise<void>
}

interface StoredBatch {
  /** Stable batch identifier within the group container (e.g. '$choiceGroup', '$choiceGroup@1'). */
  id: string
  /** Exact `choiceMemberKey(callId, nodeId)` entries that participated in this batch. */
  members: string[]
  /** Set once submission succeeds. */
  done: SessionTarget | null
  /** Durably frozen new-session payload & recovery action id. */
  launch?: { text: string; nodeId: string }
  /** True only when synthesized from pre-batch flat `:done`/`:launchPrompt` storage keys. */
  legacy?: boolean
}

/** Durable per-member pointer from `(memberCallId, memberNodeId)` to its owning frozen batch. */
export interface MemberFrozenBatchRef {
  storageCallId: string
  groupNodeId: string
  batchId: string
}

/** A resolved frozen batch with its originating storage coordinates and global key. */
export interface ResolvedFrozenBatch {
  key: string
  storageCallId: string
  groupNodeId: string
  batch: StoredBatch
  /** 0 for the originating ChoiceGroup scope; 1 for a cross-scope/cross-turn host (e.g. a later PatchView). */
  priority: 0 | 1
}

export function batchGlobalKey(storageCallId: string, groupNodeId: string, batchId: string): string {
  return `${storageCallId}\0${groupNodeId}\0${batchId}`
}

// ---------------------------------------------------------------------------
// Single live Retry-button ownership registry per frozen batch key.
// Priority 0 (native batch owner) always beats priority 1 (patched mirror).
// If all priority-0 hosts unmount (e.g. superseded), a mounted priority-1 host
// automatically takes over so recovery is never lost and never duplicated.
// ---------------------------------------------------------------------------

interface RetryClaim { id: string; priority: 0 | 1 }
const retryClaims = new Map<string, RetryClaim[]>()
const retryListeners = new Map<string, Set<() => void>>()

function notifyRetryKey(key: string): void {
  for (const listener of [...(retryListeners.get(key) ?? [])]) listener()
}

function addRetryClaim(key: string, claim: RetryClaim): void {
  let list = retryClaims.get(key)
  if (!list) retryClaims.set(key, list = [])
  if (!list.some(c => c.id === claim.id)) list.push(claim)
  notifyRetryKey(key)
}

function removeRetryClaim(key: string, claimId: string): void {
  const list = retryClaims.get(key)
  if (!list) return
  const next = list.filter(c => c.id !== claimId)
  if (next.length === 0) retryClaims.delete(key)
  else retryClaims.set(key, next)
  notifyRetryKey(key)
}

function retryWinnerId(key: string): string | undefined {
  const list = retryClaims.get(key)
  if (!list || list.length === 0) return undefined
  let best = list[0]!
  for (let i = 1; i < list.length; i++) {
    if (list[i]!.priority < best.priority) best = list[i]!
  }
  return best.id
}

function subscribeRetryKey(key: string, listener: () => void): () => void {
  let set = retryListeners.get(key)
  if (!set) retryListeners.set(key, set = new Set())
  set.add(listener)
  return () => {
    set!.delete(listener)
    if (set!.size === 0) retryListeners.delete(key)
  }
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set()

function useOwnedFrozenBatchKeys(
  entries: readonly { key: string; priority: 0 | 1 }[],
): ReadonlySet<string> {
  const claimId = useId()
  const sig = entries.map(e => `${e.priority}:${e.key}`).join('\x01')

  useLayoutEffect(() => {
    if (entries.length === 0) return
    for (const e of entries) addRetryClaim(e.key, { id: claimId, priority: e.priority })
    return () => {
      for (const e of entries) removeRetryClaim(e.key, claimId)
    }
    // `sig` uniquely captures every `(key, priority)` pair in `entries`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, claimId])

  const subscribe = useMemo(() => (listener: () => void) => {
    if (entries.length === 0) return () => {}
    const unsubs = entries.map(e => subscribeRetryKey(e.key, listener))
    return () => { for (const u of unsubs) u() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig])

  const getSnapshot = useMemo(() => () => {
    if (entries.length === 0) return ''
    const owned: string[] = []
    for (const e of entries) {
      const winner = retryWinnerId(e.key)
      // Before our first layout effect commits, let a native priority-0 owner render
      // its footer immediately if nobody else claimed it yet; priority-1 mirrors wait
      // for layout effect so they never flash a duplicate button when Turn 1 is alive.
      if (winner === claimId || (winner === undefined && e.priority === 0)) owned.push(e.key)
    }
    return owned.join('\x01')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig, claimId])

  const ownedSig = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return useMemo(
    () => ownedSig === '' ? EMPTY_STRING_SET : new Set(ownedSig.split('\x01')),
    [ownedSig],
  )
}

export function useSend(env: Pick<SendEnv, 't' | 'send'>, newSession = false): [(text: string) => Promise<boolean>, boolean, string | undefined] {
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | undefined>(undefined)
  // A ref, not state: a second click in the same frame must already see the send in flight.
  const inFlight = useRef(false)
  const send = async (text: string) => {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setNote(env.t('bridge.sending'))
    try {
      await env.send(text)
      setNote(env.t(newSession ? 'session.started' : 'bridge.sent'))
      return true
    } catch (err) {
      setNote(env.t('bridge.failed', { reason: err instanceof Error ? err.message : String(err) }))
      return false
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return [send, busy, note]
}

/** New-session forms/choices keep the first confirmed payload across retries and patches. */
export function useSessionSend(env: SendEnv, nodeId: string, target?: SessionTarget, freeze = false, launchNodeId = nodeId) {
  const key = `${nodeId}:launchPrompt`
  const [launchText] = useUiState<string | { text: string; nodeId: string } | undefined>(env.callId, key, undefined)
  const isNew = target === 'new' || (freeze && launchText !== undefined)
  const [send, busy, note] = useSend({
    t: env.t,
    send: async text => {
      const frozen = freeze ? getUiState<string | { text: string; nodeId: string }>(env.callId ?? '', key) : undefined
      if (target !== 'new' && frozen === undefined) return env.send(text)
      if (!env.sendNewSession) throw new Error(env.t('session.unavailable'))
      // Validate before freezing; the surface still applies its own admission/rate guard.
      const payload = new BridgeGuard({ policy: env.policy, armDelayMs: 0, minIntervalMs: 0 }).admitPrompt((typeof frozen === 'string' ? frozen : frozen?.text) ?? text)
      const actionId = typeof frozen === 'string' ? nodeId : frozen?.nodeId ?? launchNodeId
      if (freeze && !setPersistentUiState(env.callId ?? '', key, { text: payload, nodeId: actionId })) {
        throw new Error(env.t('session.recoveryUnavailable'))
      }
      await env.sendNewSession(payload, actionId)
    },
  }, isNew)
  return { send, busy, note, isNew, frozen: freeze && launchText !== undefined }
}

export function targetLabel(label: string, env: Pick<SendEnv, 't'>, isNew: boolean): string {
  return `${label} · ${env.t(isNew ? 'session.targetNew' : 'session.targetCurrent')}`
}

export function choiceMemberKey(callId: string | undefined, nodeId: string): string {
  return `${callId ?? ''}\0${nodeId}`
}

function splitMemberKey(memberKey: string): [string, string] | undefined {
  const at = memberKey.indexOf('\0')
  if (at < 0) return undefined
  return [memberKey.slice(0, at), memberKey.slice(at + 1)]
}

/** True when a Choice already completed (individually or in an earlier group). */
export function isChoiceDone(item: Pick<ChoiceItem, 'callId' | 'nodeId'>): boolean {
  const done = getUiState<SessionTarget | null>(item.callId, `${item.nodeId}:done`)
  return done !== undefined && done !== null
}

/** True when a standalone Choice has a pending frozen new-session launch awaiting retry. */
export function isChoiceSoloFrozen(item: Pick<ChoiceItem, 'callId' | 'nodeId'>): boolean {
  return !isChoiceDone(item) && getUiState(item.callId, `${item.nodeId}:launchPrompt`) !== undefined
}

/** Read a member's durable `:frozenBatch` pointer, if any. */
export function readMemberFrozenBatchRef(item: Pick<ChoiceItem, 'callId' | 'nodeId'>): MemberFrozenBatchRef | undefined {
  const raw = getUiState<unknown>(item.callId, `${item.nodeId}:frozenBatch`)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const { storageCallId, groupNodeId, batchId } = raw as Partial<MemberFrozenBatchRef>
  if (typeof storageCallId !== 'string' || typeof groupNodeId !== 'string' || typeof batchId !== 'string') return undefined
  return { storageCallId, groupNodeId, batchId }
}

/**
 * Look up an active frozen group batch (`done === null` and `launch !== undefined`)
 * that owns `item`, even when `item` is currently rendered inside a different turn
 * or scope (e.g. a later `PatchView` or a new `TurnTail`).
 */
export function readMemberFrozenBatch(item: Pick<ChoiceItem, 'callId' | 'nodeId'>): ResolvedFrozenBatch | undefined {
  if (isChoiceDone(item)) return undefined
  const ref = readMemberFrozenBatchRef(item)
  if (!ref) return undefined
  const batch = readStoredBatches(ref.storageCallId, ref.groupNodeId).find(b => b.id === ref.batchId)
  if (!batch || batch.done !== null || !batch.launch) return undefined
  const memberKey = choiceMemberKey(item.callId, item.nodeId)
  if (!batch.legacy && !batch.members.includes(memberKey)) return undefined
  return {
    key: batchGlobalKey(ref.storageCallId, ref.groupNodeId, batch.id),
    storageCallId: ref.storageCallId,
    groupNodeId: ref.groupNodeId,
    batch,
    priority: 1,
  }
}

/** True when a Choice is fresh (neither completed, solo-frozen, nor owned by any frozen group batch). */
export function isChoiceFreshCandidate(item: Pick<ChoiceItem, 'callId' | 'nodeId'>): boolean {
  return !isChoiceDone(item) && !isChoiceSoloFrozen(item) && readMemberFrozenBatch(item) === undefined
}

/** Compute selection validity, prompts, and recovery suffix for one Choice node. */
export function resolveChoiceSelection(
  props: ChoiceProps,
  picked: string | number | null,
  pickedMulti: readonly (string | number)[],
): ChoiceSelection {
  const isMulti = props.multiple === true
  const index = props.options.findIndex((option, i) => typeof picked === 'string' ? option.id === picked : i === picked)
  const option = props.options[index]
  const multiKeys = Array.isArray(pickedMulti) ? pickedMulti : []
  const selectedIndices = props.options.flatMap((opt, i) => (
    multiKeys.some(k => typeof k === 'string' ? opt.id === k : i === k) ? [i] : []
  ))
  const selectedOptions = selectedIndices.map(i => props.options[i]!)
  const minReq = props.minSelect ?? 1
  const maxReq = props.maxSelect ?? props.options.length
  const hasValidSelection = isMulti
    ? (selectedOptions.length >= minReq && selectedOptions.length <= maxReq)
    : Boolean(option)
  const promptPayload = isMulti ? selectedOptions.map(o => o.prompt).join('\n\n') : (option?.prompt ?? '')
  const groupPromptPayload = isMulti ? selectedOptions.map(o => o.prompt).join('\n') : (option?.prompt ?? '')
  const launchSuffix = isMulti
    ? selectedOptions.map((o, idx) => o.id ?? selectedIndices[idx]).join('+')
    : String(option?.id ?? index)
  return {
    isMulti,
    index,
    option,
    selectedIndices,
    selectedOptions,
    minReq,
    maxReq,
    hasValidSelection,
    promptPayload,
    groupPromptPayload,
    launchSuffix,
  }
}

/** Read one Choice node's live selection directly from UI state storage. */
export function readChoiceSelection(item: ChoiceItem): ChoiceSelection {
  const picked = getUiState<string | number | null>(item.callId, `${item.nodeId}:picked`) ?? null
  const rawMulti = getUiState<(string | number)[]>(item.callId, `${item.nodeId}:pickedMulti`)
  const pickedMulti = Array.isArray(rawMulti) ? rawMulti : []
  return resolveChoiceSelection(item.props, picked, pickedMulti)
}

/**
 * Walk reachable valid `Choice` nodes from `root` in DFS render order.
 * Stops at `Tabs` boundaries because each tab panel is a mutually exclusive
 * view that coordinates its own choices (even when an outer ChoiceGroup exists).
 */
export function collectChoices(
  nodes: ReadonlyMap<string, ChoiceNodeShape>,
  root: string | undefined,
  callId: string,
  computed?: ComputedContext,
): ChoiceItem[] {
  if (typeof root !== 'string' || root === '') return []
  const out: ChoiceItem[] = []
  const walk = (id: string, depth: number, trail: ReadonlySet<string>) => {
    if (trail.has(id) || depth > 24) return
    const node = nodes.get(id)
    if (!node) return
    const entry = componentEntry(node.type)
    const renderer = extensionRenderer(node.type)
    const validationErrors = [...validateProps(node.type, node.props), ...validateComponentVersion(node.type, node.componentVersion)]
    if (validationErrors.length > 0 || (entry?.propsSchema && !renderer)) return
    if (node.type === 'Choice') {
      const shaped = computed ? resolveComputedProps(node, computed) : node
      out.push({ callId, nodeId: node.id, props: (shaped.props ?? {}) as unknown as ChoiceProps })
      return
    }
    if (node.type === 'Tabs' || !entry?.children || !Array.isArray(node.children)) return
    const nextTrail = new Set(trail).add(id)
    for (const childId of node.children) walk(childId, depth + 1, nextTrail)
  }
  walk(root, 0, new Set())
  return out
}

/**
 * Resolve a common explicit sessionTarget for a set of Choice items, or
 * `'conflict'` when one explicitly requests `'current'` and another `'new'`.
 */
export function resolveGroupSessionTarget(items: readonly ChoiceItem[]): SessionTarget | undefined | 'conflict' {
  const explicit = new Set<SessionTarget>()
  for (const item of items) {
    if (item.props.sessionTarget === 'current' || item.props.sessionTarget === 'new') {
      explicit.add(item.props.sessionTarget)
    }
  }
  if (explicit.size > 1) return 'conflict'
  return explicit.values().next().value
}

export function isGroupableChoices(items: readonly ChoiceItem[]): boolean {
  return items.length >= 2 && resolveGroupSessionTarget(items) !== 'conflict'
}

function readStoredBatches(storageCallId: string, groupNodeId: string): StoredBatch[] {
  const raw = getUiState<unknown>(storageCallId, `${groupNodeId}:batches`)
  if (Array.isArray(raw)) {
    const out: StoredBatch[] = []
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
      const b = entry as Record<string, unknown>
      if (typeof b.id !== 'string' || !Array.isArray(b.members)) continue
      const members = b.members.filter((m): m is string => typeof m === 'string')
      const done = b.done === 'current' || b.done === 'new' ? b.done : null
      const rawLaunch = b.launch
      const launch = rawLaunch && typeof rawLaunch === 'object' && !Array.isArray(rawLaunch)
        && typeof (rawLaunch as { text?: unknown }).text === 'string'
        && typeof (rawLaunch as { nodeId?: unknown }).nodeId === 'string'
        ? { text: (rawLaunch as { text: string }).text, nodeId: (rawLaunch as { nodeId: string }).nodeId }
        : undefined
      out.push({ id: b.id, members, done, ...(launch ? { launch } : {}) })
    }
    return out
  }
  // Backward compatibility for flat pre-batch `:done` / `:launchPrompt` keys.
  const legacyDone = getUiState<SessionTarget | null>(storageCallId, `${groupNodeId}:done`) ?? null
  const legacyLaunch = getUiState<string | { text: string; nodeId: string }>(storageCallId, `${groupNodeId}:launchPrompt`)
  if (legacyDone === null && legacyLaunch === undefined) return []
  const launch = legacyLaunch === undefined ? undefined
    : typeof legacyLaunch === 'string' ? { text: legacyLaunch, nodeId: groupNodeId }
    : legacyLaunch
  return [{ id: groupNodeId, members: [], done: legacyDone, ...(launch ? { launch } : {}), legacy: true }]
}

/** True when any persisted group batch in `(storageCallId, groupNodeId)` owns at least one item in `items`. */
export function hasOwnedStoredBatch(
  items: readonly ChoiceItem[],
  storageCallId: string,
  groupNodeId = '$choiceGroup',
): boolean {
  if (items.length === 0) return false
  const batches = readStoredBatches(storageCallId, groupNodeId)
  if (batches.length === 0) return false
  const keys = new Set(items.map(item => choiceMemberKey(item.callId, item.nodeId)))
  return batches.some(b => b.legacy || b.members.some(m => keys.has(m)))
}

/**
 * True when a surface needs `<ChoiceGroup>` mounted:
 * - 2+ Choices exist (and may coordinate), OR
 * - a previously submitted/frozen local batch still owns at least one item, OR
 * - any item belongs to a cross-scope/cross-turn frozen batch (e.g. a TurnTail
 *   frozen member patched in a later turn).
 * Leaves ordinary single-Choice UIs untouched.
 */
export function shouldMountChoiceGroup(
  items: readonly ChoiceItem[],
  storageCallId: string,
  groupNodeId = '$choiceGroup',
): boolean {
  if (items.length === 0) return false
  if (items.length >= 2) return true
  if (hasOwnedStoredBatch(items, storageCallId, groupNodeId)) return true
  return items.some(item => readMemberFrozenBatch(item) !== undefined)
}

export interface ChoiceGroupMemberState {
  locked: boolean
  frozen: boolean
  hintId?: string
}

export interface ChoiceGroupContextValue {
  members: ReadonlyMap<string, ChoiceGroupMemberState>
  scope: ChoiceGroupScope
}

export const ChoiceGroupContext = createContext<ChoiceGroupContextValue | null>(null)

export function useChoiceGroup(): ChoiceGroupContextValue | null {
  return useContext(ChoiceGroupContext)
}

export interface ChoiceGroupProps {
  items: readonly ChoiceItem[]
  /** Call id where group-level batch & recovery state lives. */
  storageCallId: string
  /** Stable group key within `storageCallId`. */
  groupNodeId?: string
  /** Enclosing scope boundary; `Tabs` always starts its own independent `'tab'` scope. */
  scope?: ChoiceGroupScope
  streaming: boolean
  stopped?: boolean
  t: Translate
  policy: WidgetPolicy
  send: (text: string) => Promise<void>
  sendNewSession?: (text: string, nodeId: string, uiId?: string) => Promise<void>
  children: ReactNode
}

function persistBatches(storageCallId: string, groupNodeId: string, batches: readonly StoredBatch[], durable = false): boolean {
  const serialized = batches.map(b => ({
    id: b.id,
    members: b.members,
    done: b.done,
    ...(b.launch ? { launch: b.launch } : {}),
  }))
  return durable
    ? setPersistentUiState(storageCallId, `${groupNodeId}:batches`, serialized)
    : setUiState(storageCallId, `${groupNodeId}:batches`, serialized)
}

function persistMemberFrozenRefs(memberKeys: readonly string[], ref: MemberFrozenBatchRef): boolean {
  const written: { callId: string; nodeId: string; prev: unknown }[] = []
  for (const memberKey of memberKeys) {
    const parts = splitMemberKey(memberKey)
    if (!parts) continue
    const [callId, nodeId] = parts
    const prev = getUiState(callId, `${nodeId}:frozenBatch`)
    if (!setPersistentUiState(callId, `${nodeId}:frozenBatch`, ref)) {
      for (const entry of written) setUiState(entry.callId, `${entry.nodeId}:frozenBatch`, entry.prev ?? null)
      return false
    }
    written.push({ callId, nodeId, prev })
  }
  return true
}

function clearMemberFrozenRefs(memberKeys: readonly string[]): void {
  for (const memberKey of memberKeys) {
    const parts = splitMemberKey(memberKey)
    if (parts) setUiState(parts[0], `${parts[1]}:frozenBatch`, null)
  }
}

function markMembersDone(memberKeys: readonly string[], target: SessionTarget): void {
  for (const memberKey of memberKeys) {
    const parts = splitMemberKey(memberKey)
    if (parts) {
      setUiState(parts[0], `${parts[1]}:done`, target)
      setUiState(parts[0], `${parts[1]}:frozenBatch`, null)
    }
  }
}

function nextBatchIdOf(groupNodeId: string, batches: readonly StoredBatch[]): string {
  const used = new Set(batches.map(b => b.id))
  if (!used.has(groupNodeId)) return groupNodeId
  let n = 1
  while (used.has(`${groupNodeId}@${n}`)) n++
  return `${groupNodeId}@${n}`
}

/** Retry footer for one frozen new-session multi-Choice batch. */
function FrozenBatchFooter({
  entry,
  streaming,
  stopped,
  t,
  policy,
  sendNewSession,
  hintId,
  externalBusy,
  note,
  onNote,
}: {
  entry: ResolvedFrozenBatch
  streaming: boolean
  stopped?: boolean
  t: Translate
  policy: WidgetPolicy
  sendNewSession?: (text: string, nodeId: string, uiId?: string) => Promise<void>
  hintId: string
  externalBusy: boolean
  note?: string
  onNote: (batchKey: string, message: string) => void
}) {
  const { batch, storageCallId, groupNodeId, key } = entry
  const [localBusy, setLocalBusy] = useState(false)
  const inFlight = useRef(false)
  const busy = localBusy || externalBusy
  const locked = batch.done !== null || busy || streaming || !!stopped
  const retry = async () => {
    if (inFlight.current || locked || !batch.launch) return
    inFlight.current = true
    setLocalBusy(true)
    onNote(key, t('bridge.sending'))
    try {
      if (!sendNewSession) throw new Error(t('session.unavailable'))
      const payload = new BridgeGuard({ policy, armDelayMs: 0, minIntervalMs: 0 }).admitPrompt(batch.launch.text)
      // Always pass the originating storageCallId so createNewSessionSender reuses
      // the exact original durable recovery record and session identity.
      await sendNewSession(payload, batch.launch.nodeId, storageCallId)
      const current = readStoredBatches(storageCallId, groupNodeId)
      const next = current.map(b => b.id === batch.id ? { ...b, done: 'new' as const } : b)
      persistBatches(storageCallId, groupNodeId, next, false)
      markMembersDone(batch.members, 'new')
      if (batch.legacy) setUiState(storageCallId, `${groupNodeId}:done`, 'new')
      onNote(key, t('session.started'))
    } catch (err) {
      onNote(key, t('bridge.failed', { reason: err instanceof Error ? err.message : String(err) }))
    } finally {
      inFlight.current = false
      setLocalBusy(false)
    }
  }
  const label = targetLabel(t('session.retry'), { t }, true)
  return (
    <form className="diui-choice-group-footer" data-batch-state="frozen" onSubmit={event => { event.preventDefault(); void retry() }}>
      <div className="diui-choice-actions">
        <button
          type="submit"
          className="diui-button diui-choice-submit"
          data-variant="primary"
          disabled={locked}
          aria-busy={busy || undefined}
        >
          {label}
        </button>
        <span className="diui-note" role="status" aria-live="polite">{note}</span>
      </div>
      <span className="diui-choice-hint" id={hintId}>{t('session.retryHint')}</span>
    </form>
  )
}

/** Active submission footer for the current batch of fresh, unsubmitted Choices. */
function FreshGroupFooter({
  items,
  selections,
  explicitTarget,
  storageCallId,
  groupNodeId,
  streaming,
  stopped,
  t,
  policy,
  send,
  sendNewSession,
  hintId,
  onBusyChange,
  onBatchBusy,
  onBatchNote,
}: {
  items: readonly ChoiceItem[]
  selections: readonly ChoiceSelection[]
  explicitTarget?: SessionTarget
  storageCallId: string
  groupNodeId: string
  streaming: boolean
  stopped?: boolean
  t: Translate
  policy: WidgetPolicy
  send: (text: string) => Promise<void>
  sendNewSession?: (text: string, nodeId: string, uiId?: string) => Promise<void>
  hintId: string
  onBusyChange: (busy: boolean) => void
  onBatchBusy: (batchKey: string, busy: boolean) => void
  onBatchNote: (batchKey: string, message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [busyNew, setBusyNew] = useState(false)
  const [note, setNote] = useState<string | undefined>(undefined)
  const inFlight = useRef(false)

  const answeredCount = selections.reduce((n, sel) => n + (sel.hasValidSelection ? 1 : 0), 0)
  const allValid = items.length > 0 && answeredCount === items.length
  const locked = busy || streaming || !!stopped
  const primaryTarget: SessionTarget = explicitTarget === 'new' ? 'new' : 'current'

  const go = async (target: SessionTarget) => {
    if (inFlight.current || locked || !allValid) return
    const payload = formatChoiceGroupSubmission(items.map((item, idx) => ({
      question: item.props.question,
      prompt: selections[idx]!.groupPromptPayload,
    })))
    const memberKeys = items.map(item => choiceMemberKey(item.callId, item.nodeId))
    const launchSuffix = items.map((item, idx) => `${item.nodeId}=${selections[idx]!.launchSuffix}`).join('&')

    inFlight.current = true
    setBusy(true)
    onBusyChange(true)
    if (target === 'new') setBusyNew(true)
    setNote(t('bridge.sending'))

    let frozenBatchKey: string | undefined
    try {
      if (target === 'new') {
        if (!sendNewSession) throw new Error(t('session.unavailable'))
        const admitted = new BridgeGuard({ policy, armDelayMs: 0, minIntervalMs: 0 }).admitPrompt(payload)
        const existing = readStoredBatches(storageCallId, groupNodeId)
        const batchId = nextBatchIdOf(groupNodeId, existing)
        const actionId = `${batchId}#${launchSuffix}`
        const key = batchGlobalKey(storageCallId, groupNodeId, batchId)
        const frozenBatch: StoredBatch = {
          id: batchId,
          members: memberKeys,
          done: null,
          launch: { text: admitted, nodeId: actionId },
        }
        // Mark in-flight BEFORE persisting so the immediately mounted FrozenBatchFooter
        // stays disabled and shows "Sending…" until sendNewSession settles.
        onBatchBusy(key, true)
        onBatchNote(key, t('bridge.sending'))
        // Persist per-member refs first, then the batch record; roll back refs on failure
        // so partial writes never leave a member stranded or frozen without a batch.
        if (!persistMemberFrozenRefs(memberKeys, { storageCallId, groupNodeId, batchId })) {
          onBatchBusy(key, false)
          throw new Error(t('session.recoveryUnavailable'))
        }
        if (!persistBatches(storageCallId, groupNodeId, [...existing, frozenBatch], true)) {
          clearMemberFrozenRefs(memberKeys)
          onBatchBusy(key, false)
          throw new Error(t('session.recoveryUnavailable'))
        }
        frozenBatchKey = key
        await sendNewSession(admitted, actionId, storageCallId)
        const after = readStoredBatches(storageCallId, groupNodeId)
        persistBatches(
          storageCallId,
          groupNodeId,
          after.map(b => b.id === batchId ? { ...b, done: 'new' as const } : b),
          false,
        )
        markMembersDone(memberKeys, 'new')
        onBatchNote(key, t('session.started'))
      } else {
        await send(payload)
        const existing = readStoredBatches(storageCallId, groupNodeId)
        const batchId = nextBatchIdOf(groupNodeId, existing)
        const completedBatch: StoredBatch = { id: batchId, members: memberKeys, done: 'current' }
        persistBatches(storageCallId, groupNodeId, [...existing, completedBatch], false)
        markMembersDone(memberKeys, 'current')
        setNote(t('choice.sent'))
      }
    } catch (err) {
      const msg = t('bridge.failed', { reason: err instanceof Error ? err.message : String(err) })
      if (frozenBatchKey) onBatchNote(frozenBatchKey, msg)
      else setNote(msg)
    } finally {
      inFlight.current = false
      if (frozenBatchKey) {
        onBatchBusy(frozenBatchKey, false)
      } else {
        setBusy(false)
        setBusyNew(false)
      }
      onBusyChange(false)
    }
  }

  const customLabels = [...new Set(items.map(i => i.props.submitLabel?.trim()).filter((s): s is string => Boolean(s)))]
  const submitLabel = customLabels.length === 1 ? customLabels[0] : undefined
  const label = explicitTarget ? targetLabel(submitLabel ?? t('choice.continue'), { t }, primaryTarget === 'new')
    : submitLabel ? targetLabel(submitLabel, { t }, false) : t('choice.continue')
  const hint = t('choice.groupHint', { total: items.length })

  return (
    <form className="diui-choice-group-footer" data-batch-state="active" onSubmit={event => { event.preventDefault(); void go(primaryTarget) }}>
      <span className="diui-choice-group-progress">
        {t('choice.groupProgress', { answered: answeredCount, total: items.length })}
      </span>
      <div className="diui-choice-actions">
        <button
          type="submit"
          className="diui-button diui-choice-submit"
          data-variant="primary"
          disabled={locked || !allValid}
          aria-busy={busy || undefined}
        >
          {label}
        </button>
        {!explicitTarget && sendNewSession && (
          <button
            type="button"
            className="diui-button"
            data-variant="secondary"
            disabled={locked || !allValid}
            aria-busy={busyNew || undefined}
            onClick={() => { void go('new') }}
          >
            {t('choice.newSession')}
          </button>
        )}
        <span className="diui-note" role="status" aria-live="polite">{note}</span>
      </div>
      <span className="diui-choice-hint" id={hintId}>{hint}</span>
    </form>
  )
}

/**
 * Coordinates 2+ fresh Choice components into a single combined submission while
 * keeping completed batches, local & cross-scope frozen group batches,
 * solo-frozen Choices, and newly patched Choices accurately isolated.
 */
export function ChoiceGroup({
  items,
  storageCallId,
  groupNodeId = '$choiceGroup',
  scope = 'surface',
  streaming,
  stopped,
  t,
  policy,
  send,
  sendNewSession,
  children,
}: ChoiceGroupProps) {
  const uid = useId()
  const [freshBusy, setFreshBusy] = useState(false)
  const [busyBatches, setBusyBatches] = useState<ReadonlySet<string>>(() => new Set())
  const [batchNotes, setBatchNotes] = useState<Record<string, string>>({})
  const onBatchBusy = (batchKey: string, isBusy: boolean) => {
    setBusyBatches(prev => {
      if (isBusy === prev.has(batchKey)) return prev
      const next = new Set(prev)
      if (isBusy) next.add(batchKey)
      else next.delete(batchKey)
      return next
    })
  }
  const onBatchNote = (batchKey: string, message: string) => {
    setBatchNotes(prev => (prev[batchKey] === message ? prev : { ...prev, [batchKey]: message }))
  }

  // Subscribe to this group's storage, every member's callId, AND the originating
  // storageCallId of any cross-scope frozen batch referenced by a member.
  // Computed per render (useUiStatesRevision deduplicates internally by joined key)
  // so a newly written `:frozenBatch` pointer immediately subscribes to its host.
  const callIds: string[] = [storageCallId]
  for (const item of items) {
    callIds.push(item.callId)
    const ref = readMemberFrozenBatchRef(item)
    if (ref) callIds.push(ref.storageCallId)
  }
  const stateRev = useUiStatesRevision(callIds, items.length > 0)

  const plan = useMemo(() => {
    void stateRev
    const itemKeys = new Set(items.map(item => choiceMemberKey(item.callId, item.nodeId)))
    const stored = readStoredBatches(storageCallId, groupNodeId)

    // Partition persisted batches belonging to THIS container into frozen & completed.
    const ownedKeys = new Set<string>()
    const frozenEntries: ResolvedFrozenBatch[] = []
    const frozenByKey = new Set<string>()
    const doneBatches: StoredBatch[] = []
    for (const batch of stored) {
      if (batch.legacy) {
        const legacyMembers = items
          .filter(item => !isChoiceSoloFrozen(item))
          .map(item => choiceMemberKey(item.callId, item.nodeId))
        if (legacyMembers.length === 0) continue
        const resolved: StoredBatch = { ...batch, members: legacyMembers }
        for (const k of legacyMembers) ownedKeys.add(k)
        if (resolved.done !== null) doneBatches.push(resolved)
        else if (resolved.launch) {
          const key = batchGlobalKey(storageCallId, groupNodeId, resolved.id)
          frozenByKey.add(key)
          frozenEntries.push({ key, storageCallId, groupNodeId, batch: resolved, priority: 0 })
        }
        continue
      }
      const presentMembers = batch.members.filter(k => itemKeys.has(k))
      if (presentMembers.length === 0) continue
      for (const k of presentMembers) ownedKeys.add(k)
      if (batch.done !== null) doneBatches.push(batch)
      else if (batch.launch) {
        const key = batchGlobalKey(storageCallId, groupNodeId, batch.id)
        frozenByKey.add(key)
        frozenEntries.push({ key, storageCallId, groupNodeId, batch, priority: 0 })
      }
    }

    // Discover cross-scope / cross-turn frozen batches referenced by any member
    // (e.g. a TurnTail-frozen Choice patched in a later turn, or a surface-frozen
    // batch appearing inside a later TurnTail).
    for (const item of items) {
      const k = choiceMemberKey(item.callId, item.nodeId)
      if (ownedKeys.has(k)) continue
      const external = readMemberFrozenBatch(item)
      if (!external) continue
      ownedKeys.add(k)
      if (!frozenByKey.has(external.key)) {
        frozenByKey.add(external.key)
        frozenEntries.push(external)
      }
    }

    // Fresh items exclude:
    // 1. members of any local or external stored (completed or frozen) batch,
    // 2. items already marked `:done`,
    // 3. items holding their own standalone `:launchPrompt` (solo-frozen).
    const freshItems = items.filter(item => {
      const k = choiceMemberKey(item.callId, item.nodeId)
      if (ownedKeys.has(k)) return false
      return isChoiceFreshCandidate(item)
    })

    const freshTarget = resolveGroupSessionTarget(freshItems)
    const freshGroupActive = freshItems.length >= 2 && freshTarget !== 'conflict'
    const freshSelections = freshGroupActive ? freshItems.map(readChoiceSelection) : []
    const freshExplicitTarget = freshTarget === 'conflict' ? undefined : freshTarget

    const freshKeySet = freshGroupActive
      ? new Set(freshItems.map(item => choiceMemberKey(item.callId, item.nodeId)))
      : new Set<string>()
    const hasStandaloneItems = items.some(item => {
      const k = choiceMemberKey(item.callId, item.nodeId)
      return !ownedKeys.has(k) && !freshKeySet.has(k)
    })

    const showCompletedFooter = doneBatches.length > 0
      && frozenEntries.length === 0
      && !freshGroupActive
      && !hasStandaloneItems
    const lastDoneBatch = showCompletedFooter ? doneBatches[doneBatches.length - 1]! : undefined

    const active = frozenEntries.length > 0 || doneBatches.length > 0 || freshGroupActive
    return {
      active,
      frozenEntries,
      doneBatches,
      freshItems,
      freshGroupActive,
      freshSelections,
      freshExplicitTarget,
      lastDoneBatch,
    }
  }, [items, storageCallId, groupNodeId, stateRev])

  const ownedRetryKeys = useOwnedFrozenBatchKeys(plan.frozenEntries)
  const freshHintId = `${uid}-choice-group-hint`
  const doneHintId = `${uid}-choice-group-done-hint`

  const ctxValue = useMemo<ChoiceGroupContextValue | null>(() => {
    if (!plan.active) return null
    const map = new Map<string, ChoiceGroupMemberState>()
    for (const batch of plan.doneBatches) {
      const hintId = plan.lastDoneBatch?.id === batch.id ? doneHintId : undefined
      for (const k of batch.members) {
        map.set(k, { locked: true, frozen: false, ...(hintId ? { hintId } : {}) })
      }
    }
    plan.frozenEntries.forEach((entry, idx) => {
      const hintId = ownedRetryKeys.has(entry.key) ? `${uid}-frozen-${idx}` : undefined
      for (const k of entry.batch.members) {
        map.set(k, { locked: true, frozen: true, ...(hintId ? { hintId } : {}) })
      }
    })
    if (plan.freshGroupActive) {
      const locked = freshBusy || streaming || !!stopped
      for (const item of plan.freshItems) {
        map.set(choiceMemberKey(item.callId, item.nodeId), {
          locked,
          frozen: false,
          hintId: freshHintId,
        })
      }
    }
    return { members: map, scope }
  }, [plan, ownedRetryKeys, freshBusy, streaming, stopped, uid, freshHintId, doneHintId, scope])

  if (!ctxValue) return <>{children}</>

  const lastDoneTarget = plan.lastDoneBatch?.done
  const completedCount = plan.lastDoneBatch
    ? items.filter(i => plan.lastDoneBatch!.members.includes(choiceMemberKey(i.callId, i.nodeId))).length
    : items.length

  return (
    <ChoiceGroupContext.Provider value={ctxValue}>
      {children}
      {plan.frozenEntries.map((entry, idx) => ownedRetryKeys.has(entry.key) ? (
        <FrozenBatchFooter
          key={entry.key}
          entry={entry}
          streaming={streaming}
          stopped={stopped}
          t={t}
          policy={policy}
          sendNewSession={sendNewSession}
          hintId={`${uid}-frozen-${idx}`}
          externalBusy={busyBatches.has(entry.key)}
          note={batchNotes[entry.key]}
          onNote={onBatchNote}
        />
      ) : null)}
      {plan.freshGroupActive && (
        <FreshGroupFooter
          items={plan.freshItems}
          selections={plan.freshSelections}
          explicitTarget={plan.freshExplicitTarget}
          storageCallId={storageCallId}
          groupNodeId={groupNodeId}
          streaming={streaming}
          stopped={stopped}
          t={t}
          policy={policy}
          send={send}
          sendNewSession={sendNewSession}
          hintId={freshHintId}
          onBusyChange={setFreshBusy}
          onBatchBusy={onBatchBusy}
          onBatchNote={onBatchNote}
        />
      )}
      {lastDoneTarget && (
        <div className="diui-choice-group-footer" data-batch-state="done">
          <div className="diui-choice-actions">
            <button
              type="button"
              className="diui-button diui-choice-submit"
              data-variant="primary"
              disabled
            >
              {t(lastDoneTarget === 'new' ? 'session.started' : 'choice.sent')}
            </button>
            <span className="diui-note" role="status" aria-live="polite">
              {t(lastDoneTarget === 'new' ? 'session.started' : 'choice.sent')}
            </span>
          </div>
          <span className="diui-choice-hint" id={doneHintId}>
            {t('choice.groupHint', { total: completedCount })}
          </span>
        </div>
      )}
    </ChoiceGroupContext.Provider>
  )
}
