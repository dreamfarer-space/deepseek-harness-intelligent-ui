/**
 * Coordinated multi-Choice submission (Issue #109).
 *
 * When a UI tree, composition, tab panel, or assistant turn mounts two or more
 * Choice cards with compatible session targets, users can answer them in any
 * order and confirm once: every chosen answer is combined into a single message
 * (so none are dropped) and every participating Choice locks together.
 *
 * Membership is driven by actually mounted `<Choice>` components registering
 * their live resolved props & surface policy into their enclosing `<ChoiceGroup>`,
 * so:
 * - Unmounted / omitted / failing / disabled extension children never block
 *   submission or leak hidden answers.
 * - Cross-turn TurnTail coordination uses the exact rendered props (including
 *   PatchView `ui.scope`, live shared fields, and computed interpolation) and
 *   computes the strictest effective policy across participating members without
 *   clamping configured limits down to `DEFAULT_POLICY`.
 * - In-flight submissions are tracked by stable group/batch and member identity
 *   outside React instance state, surviving Tabs switches, remounts, and patches.
 * - Already-submitted groups and frozen new-session batches stay accurately
 *   isolated across turns, patches, and scope boundaries, with at most one live
 *   Retry launch entry per frozen batch on the page.
 * - Nested Tabs form independent ChoiceGroup scopes keyed by stable panel ID.
 */
import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { componentEntry, validateComponentVersion, validateProps } from '../../src/catalog/catalog.js'
import { resolveComputedProps } from '../../src/catalog/computed.js'
import { BridgeGuard, formatChoiceGroupSubmission } from '../bridge.ts'
import { DEFAULT_POLICY, type WidgetPolicy } from '../policy.ts'
import { getUiState, onResetUiStateMemory, setPersistentUiState, setUiState, useUiState, useUiStatesRevision } from '../state.ts'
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
  /** Effective policy of the surface rendering this Choice. */
  policy?: WidgetPolicy
  /** Tool-result source identifier inside a TurnTail. */
  sourceId?: string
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
  /** Durably frozen new-session payload & recovery action id (discarded once `done` is set). */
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

export function groupScopeKey(storageCallId: string, groupNodeId: string): string {
  return `${storageCallId}\0${groupNodeId}`
}

export function batchGlobalKey(storageCallId: string, groupNodeId: string, batchId: string): string {
  return `${storageCallId}\0${groupNodeId}\0${batchId}`
}

/**
 * Compute the strictest effective policy across participating members.
 * Never clamps custom limits (e.g. 8000) down to `DEFAULT_POLICY` (4000);
 * falls back to `DEFAULT_POLICY` only when no policy contributes.
 */
export function strictestPolicyOf(policies: readonly (WidgetPolicy | undefined)[]): WidgetPolicy {
  let first: WidgetPolicy | undefined
  let minMaxChars = Infinity
  for (const p of policies) {
    if (!p) continue
    if (!first) first = p
    if (p.sendPromptMaxChars < minMaxChars) minMaxChars = p.sendPromptMaxChars
  }
  if (!first || !Number.isFinite(minMaxChars)) return DEFAULT_POLICY
  return first.sendPromptMaxChars === minMaxChars ? first : { ...first, sendPromptMaxChars: minMaxChars }
}

// ---------------------------------------------------------------------------
// Module-level in-flight submission store (survives unmount, Tabs switch, patch).
// Keyed by stable group scope / frozen batch key AND tracks participating member
// keys so switching tabs or patching while a request is pending can never send
// the same submission twice.
// ---------------------------------------------------------------------------

interface InFlightSubmission {
  key: string
  target: SessionTarget
  members: ReadonlySet<string>
}

const inFlightByKey = new Map<string, InFlightSubmission>()
const statusNotes = new Map<string, string>()
const inFlightListeners = new Set<() => void>()
let inFlightRevision = 0

function notifyInFlight(): void {
  inFlightRevision++
  for (const listener of [...inFlightListeners]) listener()
}

function subscribeInFlight(listener: () => void): () => void {
  inFlightListeners.add(listener)
  return () => { inFlightListeners.delete(listener) }
}

function getInFlightRevision(): number {
  return inFlightRevision
}

function useInFlightRevision(): number {
  return useSyncExternalStore(subscribeInFlight, getInFlightRevision, getInFlightRevision)
}

function getActiveInFlight(key: string, memberKeys?: readonly string[]): InFlightSubmission | undefined {
  const direct = inFlightByKey.get(key)
  if (direct) return direct
  if (memberKeys && memberKeys.length > 0) {
    for (const entry of inFlightByKey.values()) {
      for (const m of memberKeys) {
        if (entry.members.has(m)) return entry
      }
    }
  }
  return undefined
}

export function soloInFlightKey(memberKey: string): string {
  return `solo\0${memberKey}`
}

export function isChoiceSoloInFlight(item: Pick<ChoiceItem, 'callId' | 'nodeId'>): boolean {
  return inFlightByKey.has(soloInFlightKey(choiceMemberKey(item.callId, item.nodeId)))
}

export function isMemberInFlight(memberKey: string): boolean {
  for (const entry of inFlightByKey.values()) {
    if (entry.members.has(memberKey)) return true
  }
  return false
}

export function useMemberInFlight(memberKey: string): boolean {
  const rev = useInFlightRevision()
  return useMemo(() => {
    void rev
    return isMemberInFlight(memberKey)
  }, [rev, memberKey])
}

export interface MemberInFlightState {
  inFlight: boolean
  target?: SessionTarget
  note?: string
}

export function useMemberInFlightState(memberKey: string): MemberInFlightState {
  const rev = useInFlightRevision()
  return useMemo(() => {
    void rev
    let target: SessionTarget | undefined
    for (const entry of inFlightByKey.values()) {
      if (entry.members.has(memberKey)) {
        target = entry.target
        break
      }
    }
    return {
      inFlight: target !== undefined,
      target,
      note: statusNotes.get(soloInFlightKey(memberKey)),
    }
  }, [rev, memberKey])
}

export function beginSoloInFlight(memberKey: string, target: SessionTarget, note: string): boolean {
  return beginInFlight(soloInFlightKey(memberKey), target, [memberKey], note)
}

export function endSoloInFlight(memberKey: string, finalNote?: string): void {
  endInFlight(soloInFlightKey(memberKey), finalNote)
}

function beginInFlight(key: string, target: SessionTarget, memberKeys: readonly string[], note: string): boolean {
  if (getActiveInFlight(key, memberKeys)) return false
  inFlightByKey.set(key, { key, target, members: new Set(memberKeys) })
  statusNotes.set(key, note)
  notifyInFlight()
  return true
}

function setStatusNote(key: string, note: string | undefined): void {
  const prev = statusNotes.get(key)
  if (prev === note) return
  if (note === undefined) statusNotes.delete(key)
  else statusNotes.set(key, note)
  notifyInFlight()
}

function endInFlight(key: string, finalNote?: string): void {
  const removed = inFlightByKey.delete(key)
  const noteChanged = finalNote !== undefined && statusNotes.get(key) !== finalNote
  if (finalNote !== undefined) statusNotes.set(key, finalNote)
  if (removed || noteChanged) notifyInFlight()
}

function getStatusNote(key: string): string | undefined {
  return statusNotes.get(key)
}

// Clear in-memory in-flight & transient status notes when tests/reload reset UI state memory.
onResetUiStateMemory(() => {
  if (inFlightByKey.size === 0 && statusNotes.size === 0) return
  inFlightByKey.clear()
  statusNotes.clear()
  notifyInFlight()
})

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
const EMPTY_FROZEN: readonly ResolvedFrozenBatch[] = Object.freeze([])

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

// ---------------------------------------------------------------------------
// Mounted `<Choice>` live registration & TurnTail delegation bridge.
// ---------------------------------------------------------------------------

interface RegisteredChoice extends ChoiceItem {
  key: string
  element: Element | null
  seq: number
}

function choiceItemContentEqual(a: ChoiceItem, b: ChoiceItem): boolean {
  if (a.callId !== b.callId || a.nodeId !== b.nodeId || a.sourceId !== b.sourceId) return false
  if ((a.policy?.sendPromptMaxChars ?? DEFAULT_POLICY.sendPromptMaxChars)
    !== (b.policy?.sendPromptMaxChars ?? DEFAULT_POLICY.sendPromptMaxChars)) return false
  const pa = a.props
  const pb = b.props
  if (pa.question !== pb.question
    || pa.submitLabel !== pb.submitLabel
    || pa.sessionTarget !== pb.sessionTarget
    || pa.multiple !== pb.multiple
    || pa.minSelect !== pb.minSelect
    || pa.maxSelect !== pb.maxSelect
    || pa.options.length !== pb.options.length) return false
  for (let i = 0; i < pa.options.length; i++) {
    const oa = pa.options[i]!
    const ob = pb.options[i]!
    if (oa.id !== ob.id || oa.label !== ob.label || oa.prompt !== ob.prompt) return false
  }
  return true
}

class ChoiceRegistry {
  private readonly entries = new Map<string, RegisteredChoice>()
  private readonly listeners = new Set<() => void>()
  private seq = 0
  private cached: ChoiceItem[] = []
  private dirty = true

  private notify(): void {
    this.dirty = true
    for (const listener of [...this.listeners]) listener()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private sortEntries(): RegisteredChoice[] {
    return [...this.entries.values()].sort((a, b) => {
      if (a.element && b.element && a.element !== b.element && a.element.isConnected && b.element.isConnected) {
        const pos = a.element.compareDocumentPosition(b.element)
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1
        if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1
      }
      return a.seq - b.seq
    })
  }

  register(entry: Omit<RegisteredChoice, 'seq'>): void {
    const prev = this.entries.get(entry.key)
    const next: RegisteredChoice = { ...entry, seq: prev ? prev.seq : ++this.seq }
    this.entries.set(entry.key, next)
    if (prev && choiceItemContentEqual(prev, next)) {
      const sorted = this.sortEntries()
      const current = this.snapshot()
      if (current.length === sorted.length && sorted.every((s, i) => choiceMemberKey(current[i]!.callId, current[i]!.nodeId) === s.key)) {
        return
      }
    }
    this.notify()
  }

  unregister(key: string): void {
    if (this.entries.delete(key)) this.notify()
  }

  unregisterSource(sourceId: string): void {
    let changed = false
    for (const [k, v] of this.entries) {
      if (v.sourceId === sourceId) {
        this.entries.delete(k)
        changed = true
      }
    }
    if (changed) this.notify()
  }

  rawEntries(): RegisteredChoice[] {
    return [...this.entries.values()]
  }

  snapshot = (): ChoiceItem[] => {
    if (this.dirty) {
      this.cached = this.sortEntries().map(
        ({ callId, nodeId, props, policy, sourceId }) => ({ callId, nodeId, props, policy, sourceId }),
      )
      this.dirty = false
    }
    return this.cached
  }
}

export interface ChoiceRegistrar {
  register: (item: ChoiceItem, element: Element | null) => void
  unregister: (memberKey: string) => void
}

interface TurnRegistrar {
  register: (sourceId: string, item: ChoiceItem, element: Element | null) => void
  unregister: (sourceId: string, memberKey: string) => void
  unregisterSource: (sourceId: string) => void
}

interface TurnBridge {
  active: boolean
  turnContext: ChoiceGroupContextValue | null
  registrar: TurnRegistrar
}

const ChoiceRegistrationContext = createContext<ChoiceRegistrar | null>(null)
const TurnBridgeContext = createContext<TurnBridge | null>(null)
const ChoiceSourceContext = createContext<string | undefined>(undefined)

export function useChoiceRegistrar(): ChoiceRegistrar | null {
  return useContext(ChoiceRegistrationContext)
}

/** Tags mounted surfaces inside one TurnTail tool result so TurnTail can count distinct sources. */
export function ChoiceSourceProvider({ sourceId, children }: { sourceId: string; children: ReactNode }) {
  return <ChoiceSourceContext.Provider value={sourceId}>{children}</ChoiceSourceContext.Provider>
}

// ---------------------------------------------------------------------------
// Shared Choice send helpers & selection / storage utilities.
// ---------------------------------------------------------------------------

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
 * or scope (e.g. a later `PatchView`, a moved `Tabs` panel, or a new `TurnTail`).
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

/** True when a Choice is fresh (neither completed, solo-frozen, solo-in-flight, nor owned by any frozen group batch). */
export function isChoiceFreshCandidate(item: Pick<ChoiceItem, 'callId' | 'nodeId'>): boolean {
  return !isChoiceDone(item)
    && !isChoiceSoloFrozen(item)
    && !isChoiceSoloInFlight(item)
    && readMemberFrozenBatch(item) === undefined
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
 * Stops at `Tabs` and extension boundaries (runtime grouping uses mounted
 * `<Choice>` registration so extension children participate only when mounted).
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
    if (node.type === 'Tabs' || entry?.propsSchema || !entry?.children || !Array.isArray(node.children)) return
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

/** True when a set of items warrants active group tracking. */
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
  /** Optional static items override; when omitted, mounted `<Choice>` descendants register dynamically. */
  items?: readonly ChoiceItem[]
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
  send: (text: string, effectivePolicy?: WidgetPolicy) => Promise<void>
  sendNewSession?: (text: string, nodeId: string, uiId?: string, effectivePolicy?: WidgetPolicy) => Promise<void>
  children: ReactNode
}

function persistBatches(storageCallId: string, groupNodeId: string, batches: readonly StoredBatch[], durable = false): boolean {
  const serialized = batches.map(b => ({
    id: b.id,
    members: b.members,
    done: b.done,
    ...(b.done === null && b.launch ? { launch: b.launch } : {}),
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
  effectivePolicy,
  streaming,
  stopped,
  t,
  sendNewSession,
  hintId,
  busy,
  note,
}: {
  entry: ResolvedFrozenBatch
  effectivePolicy: WidgetPolicy
  streaming: boolean
  stopped?: boolean
  t: Translate
  sendNewSession?: (text: string, nodeId: string, uiId?: string, effectivePolicy?: WidgetPolicy) => Promise<void>
  hintId: string
  busy: boolean
  note?: string
}) {
  const { batch, storageCallId, groupNodeId, key } = entry
  const locked = batch.done !== null || busy || streaming || !!stopped
  const retry = async () => {
    if (locked || !batch.launch) return
    if (!beginInFlight(key, 'new', batch.members, t('bridge.sending'))) return
    try {
      if (!sendNewSession) throw new Error(t('session.unavailable'))
      const payload = new BridgeGuard({ policy: effectivePolicy, armDelayMs: 0, minIntervalMs: 0 }).admitPrompt(batch.launch.text)
      // Always pass the originating storageCallId so createNewSessionSender reuses
      // the exact original durable recovery record and session identity.
      await sendNewSession(payload, batch.launch.nodeId, storageCallId, effectivePolicy)
      const current = readStoredBatches(storageCallId, groupNodeId)
      // Drop launch payload once completed; keep only membership and completion target.
      const next = current.map(b => b.id === batch.id ? { id: b.id, members: b.members, done: 'new' as const } : b)
      persistBatches(storageCallId, groupNodeId, next, false)
      markMembersDone(batch.members, 'new')
      if (batch.legacy) setUiState(storageCallId, `${groupNodeId}:done`, 'new')
      endInFlight(key, t('session.started'))
    } catch (err) {
      endInFlight(key, t('bridge.failed', { reason: err instanceof Error ? err.message : String(err) }))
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
  effectivePolicy,
  streaming,
  stopped,
  t,
  send,
  sendNewSession,
  hintId,
  busy,
  busyNew,
  note,
  onSplit,
}: {
  items: readonly ChoiceItem[]
  selections: readonly ChoiceSelection[]
  explicitTarget?: SessionTarget
  storageCallId: string
  groupNodeId: string
  effectivePolicy: WidgetPolicy
  streaming: boolean
  stopped?: boolean
  t: Translate
  send: (text: string, effectivePolicy?: WidgetPolicy) => Promise<void>
  sendNewSession?: (text: string, nodeId: string, uiId?: string, effectivePolicy?: WidgetPolicy) => Promise<void>
  hintId: string
  busy: boolean
  busyNew: boolean
  note?: string
  onSplit: () => void
}) {
  const scopeKey = groupScopeKey(storageCallId, groupNodeId)
  const answeredCount = selections.reduce((n, sel) => n + (sel.hasValidSelection ? 1 : 0), 0)
  const allValid = items.length > 0 && answeredCount === items.length
  const combinedPayload = allValid
    ? formatChoiceGroupSubmission(items.map((item, idx) => ({
        question: item.props.question,
        prompt: selections[idx]!.groupPromptPayload,
      })))
    : ''
  const maxChars = effectivePolicy.sendPromptMaxChars
  const combinedTooLong = allValid && combinedPayload.length > maxChars
  const locked = busy || streaming || !!stopped
  const primaryTarget: SessionTarget = explicitTarget === 'new' ? 'new' : 'current'

  const go = async (target: SessionTarget) => {
    if (locked || !allValid || combinedTooLong) return
    const payload = combinedPayload
    const memberKeys = items.map(item => choiceMemberKey(item.callId, item.nodeId))
    const launchSuffix = items.map((item, idx) => `${item.nodeId}=${selections[idx]!.launchSuffix}`).join('&')

    if (target === 'new') {
      if (!sendNewSession) {
        setStatusNote(scopeKey, t('bridge.failed', { reason: t('session.unavailable') }))
        return
      }
      let admitted: string
      try {
        admitted = new BridgeGuard({ policy: effectivePolicy, armDelayMs: 0, minIntervalMs: 0 }).admitPrompt(payload)
      } catch (err) {
        setStatusNote(scopeKey, t('bridge.failed', { reason: err instanceof Error ? err.message : String(err) }))
        return
      }
      const existing = readStoredBatches(storageCallId, groupNodeId)
      const batchId = nextBatchIdOf(groupNodeId, existing)
      const actionId = `${batchId}#${launchSuffix}`
      const frozenKey = batchGlobalKey(storageCallId, groupNodeId, batchId)
      const frozenBatch: StoredBatch = {
        id: batchId,
        members: memberKeys,
        done: null,
        launch: { text: admitted, nodeId: actionId },
      }
      // Register in-flight BEFORE persisting so the immediately mounted FrozenBatchFooter
      // stays disabled and shows "Sending…" even across Tabs switches or remounts.
      if (!beginInFlight(frozenKey, 'new', memberKeys, t('bridge.sending'))) return
      try {
        // Persist per-member refs first, then the batch record; roll back refs on failure
        // so partial writes never leave a member stranded or frozen without a batch.
        if (!persistMemberFrozenRefs(memberKeys, { storageCallId, groupNodeId, batchId })) {
          endInFlight(frozenKey)
          setStatusNote(scopeKey, t('bridge.failed', { reason: t('session.recoveryUnavailable') }))
          return
        }
        if (!persistBatches(storageCallId, groupNodeId, [...existing, frozenBatch], true)) {
          clearMemberFrozenRefs(memberKeys)
          endInFlight(frozenKey)
          setStatusNote(scopeKey, t('bridge.failed', { reason: t('session.recoveryUnavailable') }))
          return
        }
        setStatusNote(scopeKey, undefined)
        await sendNewSession(admitted, actionId, storageCallId, effectivePolicy)
        const after = readStoredBatches(storageCallId, groupNodeId)
        // Drop launch payload once completed; keep only membership and completion target.
        persistBatches(
          storageCallId,
          groupNodeId,
          after.map(b => b.id === batchId ? { id: b.id, members: b.members, done: 'new' as const } : b),
          false,
        )
        markMembersDone(memberKeys, 'new')
        endInFlight(frozenKey, t('session.started'))
      } catch (err) {
        endInFlight(frozenKey, t('bridge.failed', { reason: err instanceof Error ? err.message : String(err) }))
      }
      return
    }

    if (!beginInFlight(scopeKey, 'current', memberKeys, t('bridge.sending'))) return
    try {
      const admitted = new BridgeGuard({ policy: effectivePolicy, armDelayMs: 0, minIntervalMs: 0 }).admitPrompt(payload)
      await send(admitted, effectivePolicy)
      const existing = readStoredBatches(storageCallId, groupNodeId)
      const batchId = nextBatchIdOf(groupNodeId, existing)
      const completedBatch: StoredBatch = { id: batchId, members: memberKeys, done: 'current' }
      persistBatches(storageCallId, groupNodeId, [...existing, completedBatch], false)
      markMembersDone(memberKeys, 'current')
      endInFlight(scopeKey, t('choice.sent'))
    } catch (err) {
      endInFlight(scopeKey, t('bridge.failed', { reason: err instanceof Error ? err.message : String(err) }))
    }
  }

  const customLabels = [...new Set(items.map(i => i.props.submitLabel?.trim()).filter((s): s is string => Boolean(s)))]
  const submitLabel = customLabels.length === 1 ? customLabels[0] : undefined
  const label = explicitTarget ? targetLabel(submitLabel ?? t('choice.continue'), { t }, primaryTarget === 'new')
    : submitLabel ? targetLabel(submitLabel, { t }, false) : t('choice.continue')
  const hint = t('choice.groupHint', { total: items.length })
  const displayNote = combinedTooLong
    ? t('choice.groupTooLong', { length: combinedPayload.length, max: maxChars })
    : note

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
          disabled={locked || !allValid || combinedTooLong}
          aria-busy={busy || undefined}
        >
          {label}
        </button>
        {!explicitTarget && sendNewSession && (
          <button
            type="button"
            className="diui-button"
            data-variant="secondary"
            disabled={locked || !allValid || combinedTooLong}
            aria-busy={busyNew || undefined}
            onClick={() => { void go('new') }}
          >
            {t('choice.newSession')}
          </button>
        )}
        {combinedTooLong && (
          <button
            type="button"
            className="diui-button"
            data-variant="secondary"
            data-action="split-choices"
            disabled={locked}
            onClick={onSplit}
          >
            {t('choice.submitSeparately')}
          </button>
        )}
        <span className="diui-note" role="status" aria-live="polite">{displayNote}</span>
      </div>
      <span className="diui-choice-hint" id={hintId}>{hint}</span>
    </form>
  )
}

/**
 * Coordinates 2+ mounted fresh Choice components into a single combined
 * submission while keeping completed batches, local & cross-scope frozen group
 * batches, solo-frozen Choices, extension children, and newly patched Choices
 * accurately isolated.
 */
export function ChoiceGroup({
  items: staticItems,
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
  const parentTurnBridge = useContext(TurnBridgeContext)
  const sourceId = useContext(ChoiceSourceContext)
  const forwardBridge = scope === 'surface' ? parentTurnBridge : null
  const turnRegistrar = forwardBridge?.registrar ?? null
  const effectiveSourceId = sourceId ?? storageCallId
  const registry = useMemo(() => new ChoiceRegistry(), [])

  const registrar = useMemo<ChoiceRegistrar>(() => ({
    register(item, element) {
      const key = choiceMemberKey(item.callId, item.nodeId)
      const enriched = { ...item, key, element, sourceId: effectiveSourceId }
      registry.register(enriched)
      turnRegistrar?.register(effectiveSourceId, item, element)
    },
    unregister(memberKey) {
      registry.unregister(memberKey)
      turnRegistrar?.unregister(effectiveSourceId, memberKey)
    },
  }), [registry, turnRegistrar, effectiveSourceId])

  // Keep TurnTail synchronized only when this surface attaches to or detaches from a TurnTail.
  useLayoutEffect(() => {
    if (!turnRegistrar) return
    for (const entry of registry.rawEntries()) {
      turnRegistrar.register(effectiveSourceId, entry, entry.element)
    }
    return () => {
      turnRegistrar.unregisterSource(effectiveSourceId)
    }
  }, [turnRegistrar, effectiveSourceId, registry])

  const mountedItems = useSyncExternalStore(registry.subscribe, registry.snapshot, registry.snapshot)
  const items = staticItems ?? mountedItems
  const delegatedToTurn = forwardBridge?.active === true
  const inFlightRev = useInFlightRevision()
  const [splitMembersSig, setSplitMembersSig] = useState<string | null>(null)

  const scopeKey = groupScopeKey(storageCallId, groupNodeId)

  // Only watch UI state revisions when this group actually has 2+ Choices, an
  // owned stored batch, or an external frozen-batch member (leaves ordinary
  // single-Choice UIs completely quiet).
  const watchStorage = !delegatedToTurn && items.length > 0 && (
    items.length >= 2
    || hasOwnedStoredBatch(items, storageCallId, groupNodeId)
    || items.some(item => readMemberFrozenBatch(item) !== undefined)
  )
  const callIds: string[] = [storageCallId]
  if (watchStorage) {
    for (const item of items) {
      callIds.push(item.callId)
      const ref = readMemberFrozenBatchRef(item)
      if (ref) callIds.push(ref.storageCallId)
    }
  }
  const stateRev = useUiStatesRevision(callIds, watchStorage)

  const plan = useMemo(() => {
    void stateRev
    void inFlightRev
    if (delegatedToTurn || items.length === 0) {
      return {
        turnActive: false,
        active: false,
        frozenEntries: [] as ResolvedFrozenBatch[],
        doneBatches: [] as StoredBatch[],
        freshItems: [] as ChoiceItem[],
        freshSig: '',
        freshGroupable: false,
        freshGroupActive: false,
        isSplit: false,
        freshSelections: [] as ChoiceSelection[],
        freshExplicitTarget: undefined as SessionTarget | undefined,
        freshEffectivePolicy: policy,
        freshInFlight: undefined as InFlightSubmission | undefined,
        lastDoneBatch: undefined as StoredBatch | undefined,
      }
    }

    // For TurnTail scope, activate only when 2+ distinct tool-result sources
    // hold compatible fresh Choices, OR TurnTail owns a persisted/in-flight batch.
    if (scope === 'turn') {
      const freshSourceIds = new Set<string>()
      const allFresh: ChoiceItem[] = []
      for (const item of items) {
        if (isChoiceFreshCandidate(item)) {
          freshSourceIds.add(item.sourceId ?? item.callId)
          allFresh.push(item)
        }
      }
      const turnFreshGroupable = freshSourceIds.size >= 2 && resolveGroupSessionTarget(allFresh) !== 'conflict'
      const hasOwnStored = hasOwnedStoredBatch(items, storageCallId, groupNodeId)
      const turnInFlight = getActiveInFlight(scopeKey) !== undefined
      if (!turnFreshGroupable && !hasOwnStored && !turnInFlight) {
        return {
          turnActive: false,
          active: false,
          frozenEntries: [] as ResolvedFrozenBatch[],
          doneBatches: [] as StoredBatch[],
          freshItems: [] as ChoiceItem[],
          freshSig: '',
          freshGroupable: false,
          freshGroupActive: false,
          isSplit: false,
          freshSelections: [] as ChoiceSelection[],
          freshExplicitTarget: undefined as SessionTarget | undefined,
          freshEffectivePolicy: policy,
          freshInFlight: undefined as InFlightSubmission | undefined,
          lastDoneBatch: undefined as StoredBatch | undefined,
        }
      }
    }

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

    // Discover cross-scope / cross-turn frozen batches referenced by any member.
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
    const freshGroupable = freshItems.length >= 2 && freshTarget !== 'conflict'
    const freshSig = freshItems.map(item => choiceMemberKey(item.callId, item.nodeId)).join('\x01')
    const freshMemberKeys = freshItems.map(item => choiceMemberKey(item.callId, item.nodeId))
    const freshInFlight = freshGroupable ? getActiveInFlight(scopeKey, freshMemberKeys) : undefined
    const isSplit = freshGroupable && !freshInFlight && splitMembersSig !== null && splitMembersSig === freshSig
    const freshGroupActive = freshGroupable && !isSplit
    const freshSelections = freshGroupActive ? freshItems.map(readChoiceSelection) : []
    const freshExplicitTarget = freshTarget === 'conflict' ? undefined : freshTarget
    const freshEffectivePolicy = freshItems.length > 0
      ? strictestPolicyOf(freshItems.map(item => item.policy ?? policy))
      : policy

    const freshKeySet = freshGroupActive ? new Set(freshMemberKeys) : new Set<string>()
    const hasStandaloneItems = items.some(item => {
      const k = choiceMemberKey(item.callId, item.nodeId)
      return !ownedKeys.has(k) && !freshKeySet.has(k)
    })

    const showCompletedFooter = doneBatches.length > 0
      && frozenEntries.length === 0
      && !freshGroupActive
      && !hasStandaloneItems
    const lastDoneBatch = showCompletedFooter ? doneBatches[doneBatches.length - 1]! : undefined

    const active = frozenEntries.length > 0 || doneBatches.length > 0 || freshGroupActive || isSplit
    return {
      turnActive: scope === 'turn',
      active,
      frozenEntries,
      doneBatches,
      freshItems,
      freshSig,
      freshGroupable,
      freshGroupActive,
      isSplit,
      freshSelections,
      freshExplicitTarget,
      freshEffectivePolicy,
      freshInFlight,
      lastDoneBatch,
    }
  }, [delegatedToTurn, items, scope, storageCallId, groupNodeId, scopeKey, policy, stateRev, inFlightRev, splitMembersSig])

  const ownedRetryKeys = useOwnedFrozenBatchKeys(delegatedToTurn ? EMPTY_FROZEN : plan.frozenEntries)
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
      const locked = Boolean(plan.freshInFlight) || streaming || !!stopped
      for (const item of plan.freshItems) {
        map.set(choiceMemberKey(item.callId, item.nodeId), {
          locked,
          frozen: false,
          hintId: freshHintId,
        })
      }
    }
    return map.size > 0 ? { members: map, scope } : null
  }, [plan, ownedRetryKeys, streaming, stopped, uid, freshHintId, doneHintId, scope])

  const ownTurnRegistrar = useMemo<TurnRegistrar | null>(() => {
    if (scope !== 'turn') return null
    return {
      register(src, item, element) {
        const key = choiceMemberKey(item.callId, item.nodeId)
        registry.register({ ...item, key, element, sourceId: src })
      },
      unregister(_src, memberKey) {
        registry.unregister(memberKey)
      },
      unregisterSource(src) {
        registry.unregisterSource(src)
      },
    }
  }, [scope, registry])

  const turnBridgeValue = useMemo<TurnBridge | null>(() => {
    if (scope !== 'turn' || !ownTurnRegistrar) return null
    return {
      active: plan.turnActive,
      turnContext: ctxValue,
      registrar: ownTurnRegistrar,
    }
  }, [scope, ownTurnRegistrar, plan.turnActive, ctxValue])

  const itemPolicyByKey = useMemo(() => {
    const map = new Map<string, WidgetPolicy>()
    for (const item of items) {
      if (item.policy) map.set(choiceMemberKey(item.callId, item.nodeId), item.policy)
    }
    return map
  }, [items])

  // Delegated surface: keep forwarding mount/unmount events up to TurnTail,
  // and pass TurnTail's ChoiceGroupContext straight down without surface footers.
  if (delegatedToTurn) {
    return (
      <ChoiceRegistrationContext.Provider value={registrar}>
        <ChoiceGroupContext.Provider value={forwardBridge.turnContext}>
          {children}
        </ChoiceGroupContext.Provider>
      </ChoiceRegistrationContext.Provider>
    )
  }

  const lastDoneTarget = plan.lastDoneBatch?.done
  const completedCount = plan.lastDoneBatch
    ? items.filter(i => plan.lastDoneBatch!.members.includes(choiceMemberKey(i.callId, i.nodeId))).length
    : items.length

  const body = (
    <>
      {children}
      {plan.frozenEntries.map((entry, idx) => {
        if (!ownedRetryKeys.has(entry.key)) return null
        const batchPolicies = entry.batch.members.map(k => itemPolicyByKey.get(k)).filter((p): p is WidgetPolicy => Boolean(p))
        const effectiveBatchPolicy = batchPolicies.length > 0 ? strictestPolicyOf(batchPolicies) : policy
        const busy = getActiveInFlight(entry.key, entry.batch.members) !== undefined
        return (
          <FrozenBatchFooter
            key={entry.key}
            entry={entry}
            effectivePolicy={effectiveBatchPolicy}
            streaming={streaming}
            stopped={stopped}
            t={t}
            sendNewSession={sendNewSession}
            hintId={`${uid}-frozen-${idx}`}
            busy={busy}
            note={getStatusNote(entry.key)}
          />
        )
      })}
      {plan.freshGroupActive && (
        <FreshGroupFooter
          items={plan.freshItems}
          selections={plan.freshSelections}
          explicitTarget={plan.freshExplicitTarget}
          storageCallId={storageCallId}
          groupNodeId={groupNodeId}
          effectivePolicy={plan.freshEffectivePolicy}
          streaming={streaming}
          stopped={stopped}
          t={t}
          send={send}
          sendNewSession={sendNewSession}
          hintId={freshHintId}
          busy={Boolean(plan.freshInFlight)}
          busyNew={plan.freshInFlight?.target === 'new'}
          note={getStatusNote(scopeKey)}
          onSplit={() => setSplitMembersSig(plan.freshSig)}
        />
      )}
      {plan.isSplit && (
        <div className="diui-choice-group-footer" data-batch-state="split">
          <div className="diui-choice-actions">
            <button
              type="button"
              className="diui-button"
              data-variant="secondary"
              data-action="combine-choices"
              disabled={streaming || !!stopped}
              onClick={() => setSplitMembersSig(null)}
            >
              {t('choice.combineAgain')}
            </button>
          </div>
        </div>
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
            {t('choice.groupDoneHint', { total: completedCount })}
          </span>
        </div>
      )}
    </>
  )

  if (scope === 'turn') {
    return (
      <TurnBridgeContext.Provider value={turnBridgeValue}>
        <ChoiceGroupContext.Provider value={plan.turnActive ? ctxValue : null}>
          {body}
        </ChoiceGroupContext.Provider>
      </TurnBridgeContext.Provider>
    )
  }

  if (scope === 'tab') {
    return (
      <TurnBridgeContext.Provider value={null}>
        <ChoiceRegistrationContext.Provider value={registrar}>
          <ChoiceGroupContext.Provider value={ctxValue}>
            {body}
          </ChoiceGroupContext.Provider>
        </ChoiceRegistrationContext.Provider>
      </TurnBridgeContext.Provider>
    )
  }

  return (
    <ChoiceRegistrationContext.Provider value={registrar}>
      <ChoiceGroupContext.Provider value={ctxValue}>
        {body}
      </ChoiceGroupContext.Provider>
    </ChoiceRegistrationContext.Provider>
  )
}
