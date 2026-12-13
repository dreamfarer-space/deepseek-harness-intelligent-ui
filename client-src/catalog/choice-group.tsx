/**
 * Coordinated multi-Choice submission (Issue #109).
 *
 * When a UI tree, composition, tab panel, or assistant turn renders two or more
 * Choice cards with compatible session targets, users can answer them in any
 * order and confirm once: every chosen answer is combined into a single message
 * (so none are dropped) and every participating Choice locks together.
 *
 * A single Choice card is never wrapped and keeps its exact existing behavior.
 */
import { createContext, useContext, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { componentEntry, validateComponentVersion, validateProps } from '../../src/catalog/catalog.js'
import { resolveComputedProps } from '../../src/catalog/computed.js'
import { BridgeGuard, formatChoiceGroupSubmission } from '../bridge.ts'
import type { WidgetPolicy } from '../policy.ts'
import { getUiState, setPersistentUiState, setUiState, useUiState, useUiStatesRevision } from '../state.ts'
import type { Translate } from '../types/dsh.ts'
import type { ComputedContext } from './computed-context.ts'
import { extensionRenderer } from './extensions.tsx'

export type SessionTarget = 'current' | 'new'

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
  /** Storage callId where `${nodeId}:picked`, `${nodeId}:pickedMulti`, and `${nodeId}:done` live. */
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
  sendNewSession?: (text: string, nodeId: string) => Promise<void>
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
 * view that coordinates its own choices (if that panel itself has 2+).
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

/**
 * True when a surface needs `<ChoiceGroup>` mounted: either 2+ Choices exist
 * (and may coordinate), or a previously submitted/frozen group still owns the
 * remaining Choice(s) after a patch. Leaves single-Choice UIs untouched.
 */
export function shouldMountChoiceGroup(
  items: readonly ChoiceItem[],
  storageCallId: string,
  groupNodeId = '$choiceGroup',
): boolean {
  if (items.length >= 2) return true
  if (items.length === 0) return false
  return getUiState(storageCallId, `${groupNodeId}:done`) !== undefined
    || getUiState(storageCallId, `${groupNodeId}:launchPrompt`) !== undefined
}

export interface ChoiceGroupContextValue {
  members: ReadonlySet<string>
  locked: boolean
  frozen: boolean
  hintId: string
}

const ChoiceGroupContext = createContext<ChoiceGroupContextValue | null>(null)

export function useChoiceGroup(): ChoiceGroupContextValue | null {
  return useContext(ChoiceGroupContext)
}

export interface ChoiceGroupProps {
  items: readonly ChoiceItem[]
  /** Call id where group-level done/launchPrompt recovery state lives. */
  storageCallId: string
  /** Stable group key within `storageCallId`. */
  groupNodeId?: string
  streaming: boolean
  stopped?: boolean
  t: Translate
  policy: WidgetPolicy
  send: (text: string) => Promise<void>
  sendNewSession?: (text: string, nodeId: string) => Promise<void>
  children: ReactNode
}

/**
 * Coordinates 2+ Choice components into a single combined submission while
 * keeping selection order completely free and preserving every durable
 * new-session recovery invariant.
 */
export function ChoiceGroup({
  items,
  storageCallId,
  groupNodeId = '$choiceGroup',
  streaming,
  stopped,
  t,
  policy,
  send,
  sendNewSession,
  children,
}: ChoiceGroupProps) {
  const uid = useId()
  const hintId = `${uid}-choice-group-hint`
  const callIds = useMemo(
    () => [storageCallId, ...items.map(item => item.callId)],
    [storageCallId, items],
  )
  // Re-evaluate whenever any member's selection, done, or launchPrompt changes.
  const stateRev = useUiStatesRevision(callIds, items.length > 0)
  const [groupDone, setGroupDone] = useUiState<SessionTarget | null>(storageCallId, `${groupNodeId}:done`, null)
  const groupLaunch = getUiState<string | { text: string; nodeId: string }>(storageCallId, `${groupNodeId}:launchPrompt`)
  const hasFrozenLaunch = groupLaunch !== undefined

  // Exclude choices that were already submitted individually before a later
  // ui_patch added a fresh Choice; once the group itself is submitted or frozen,
  // every participating Choice stays owned by the group.
  const activeItems = useMemo(() => {
    void stateRev
    if (groupDone !== null || hasFrozenLaunch) return items
    return items.filter(item => {
      const done = getUiState<SessionTarget | null>(item.callId, `${item.nodeId}:done`)
      return done === undefined || done === null
    })
  }, [items, groupDone, hasFrozenLaunch, stateRev])

  const groupTarget = useMemo(() => resolveGroupSessionTarget(activeItems), [activeItems])
  const active = (activeItems.length >= 2 && groupTarget !== 'conflict')
    || (activeItems.length >= 1 && (groupDone !== null || hasFrozenLaunch))

  const selections = useMemo(() => {
    void stateRev
    return active ? activeItems.map(readChoiceSelection) : []
  }, [active, activeItems, stateRev])

  const answeredCount = selections.reduce((n, sel) => n + (sel.hasValidSelection ? 1 : 0), 0)
  const allValid = active && activeItems.length > 0 && answeredCount === activeItems.length
  const launchSuffix = active
    ? activeItems.map((item, idx) => `${item.nodeId}=${selections[idx]!.launchSuffix}`).join('&')
    : ''
  const groupEnv: SendEnv = { callId: storageCallId, t, policy, send, sendNewSession }
  const [sendHere, busyHere, noteHere] = useSend(groupEnv)
  const { send: sendNew, busy: busyNew, note: noteNew, frozen } =
    useSessionSend(groupEnv, groupNodeId, 'new', true, `${groupNodeId}#${launchSuffix}`)
  const [last, setLast] = useState<SessionTarget | null>(null)
  const inFlight = useRef(false)

  const locked = groupDone !== null || busyHere || busyNew || streaming || !!stopped
  const explicitTarget = groupTarget === 'conflict' ? undefined : groupTarget
  const primaryTarget: SessionTarget = frozen || explicitTarget === 'new' ? 'new' : 'current'

  const members = useMemo(
    () => active ? new Set(activeItems.map(item => choiceMemberKey(item.callId, item.nodeId))) : new Set<string>(),
    [active, activeItems],
  )
  const ctxValue = useMemo<ChoiceGroupContextValue | null>(
    () => active ? { members, locked, frozen, hintId } : null,
    [active, members, locked, frozen, hintId],
  )

  if (!active) return <>{children}</>

  const go = async (target: SessionTarget) => {
    if (inFlight.current || locked || (!allValid && !frozen)) return
    if (target === 'current' && getUiState(storageCallId, `${groupNodeId}:launchPrompt`) !== undefined) return
    const payload = frozen
      ? ''
      : formatChoiceGroupSubmission(activeItems.map((item, idx) => ({
          question: item.props.question,
          prompt: selections[idx]!.groupPromptPayload,
        })))
    inFlight.current = true
    setLast(target)
    try {
      if (await (target === 'new' ? sendNew : sendHere)(payload)) {
        setGroupDone(target)
        for (const item of activeItems) setUiState(item.callId, `${item.nodeId}:done`, target)
      }
    } finally { inFlight.current = false }
  }

  const customLabels = [...new Set(activeItems.map(i => i.props.submitLabel?.trim()).filter((s): s is string => Boolean(s)))]
  const submitLabel = customLabels.length === 1 ? customLabels[0] : undefined
  const label = groupDone ? t(groupDone === 'new' ? 'session.started' : 'choice.sent')
    : frozen ? targetLabel(t('session.retry'), groupEnv, true)
    : explicitTarget ? targetLabel(submitLabel ?? t('choice.continue'), groupEnv, primaryTarget === 'new')
    : submitLabel ? targetLabel(submitLabel, groupEnv, false) : t('choice.continue')
  const note = groupDone ? t(groupDone === 'new' ? 'session.started' : 'choice.sent')
    : last === 'new' ? noteNew : noteHere
  const hint = frozen ? t('session.retryHint') : t('choice.groupHint', { total: activeItems.length })

  return (
    <ChoiceGroupContext.Provider value={ctxValue}>
      {children}
      <form className="diui-choice-group-footer" onSubmit={event => { event.preventDefault(); void go(primaryTarget) }}>
        {!frozen && activeItems.length >= 2 && (
          <span className="diui-choice-group-progress">
            {t('choice.groupProgress', { answered: answeredCount, total: activeItems.length })}
          </span>
        )}
        <div className="diui-choice-actions">
          <button
            type="submit"
            className="diui-button diui-choice-submit"
            data-variant="primary"
            disabled={locked || (!allValid && !frozen)}
            aria-busy={busyHere || busyNew || undefined}
          >
            {label}
          </button>
          {!explicitTarget && !frozen && sendNewSession && (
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
    </ChoiceGroupContext.Provider>
  )
}
