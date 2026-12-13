import { useLayoutEffect, useMemo, type ReactElement } from 'react'
import { evaluateComputed } from '../src/catalog/computed.js'
import { BridgeGuard } from './bridge.ts'
import { ChoiceGroup, collectChoices, hasOwnedStoredBatch, isChoiceFreshCandidate, readMemberFrozenBatchRef, type ChoiceItem } from './catalog/choice-group.tsx'
import { collectBindings, mergeComputed, type ComputedContext } from './catalog/computed-context.ts'
import { PatchView } from './catalog/PatchView.tsx'
import { indexNodes, RenderView } from './catalog/RenderView.tsx'
import { blockUiId, ComposeView } from './compose/ComposeView.tsx'
import { readComposeBlocks, type ComposeBlock } from './compose/blocks.ts'
import { inTurn, useInterrupted } from './interrupted.ts'
import { DEFAULT_POLICY, policyFromMeta, type WidgetPolicy } from './policy.ts'
import { Shell } from './shell.tsx'
import { getUiState, useUiStatesRevision } from './state.ts'
import { parseArgs } from './stream/partial-json.ts'
import { patchedUiOf, presented, selectTurnResults, usePresentedBelow, type TurnTailOwner } from './turn.ts'
import { interrupted, refused, type IntelligentUiInjected, type ToolResultNode, type ToolViewProps, type Translate } from './types/dsh.ts'
import { isSuperseded, latestUiVersion, useUiVersionsRevision } from './versions.ts'
import { WidgetView } from './widget/WidgetView.tsx'
import { WIDGET_TOOL } from '../src/tools/widget.js'
import { PATCH_TOOL } from '../src/tools/patch.js'
import { COMPOSE_TOOL } from '../src/compose/constants.js'
import { RENDER_TOOL } from '../src/tools/render.js'

type TailProps = TurnTailOwner & IntelligentUiInjected & { t: Translate }

function formatLiveValue(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return String(raw)
  if (Array.isArray(raw)) return raw.map(x => String(x)).join(', ')
  if (typeof raw === 'object') {
    const r = raw as { start?: unknown; end?: unknown }
    if (typeof r.start === 'string' || typeof r.end === 'string') {
      const s = typeof r.start === 'string' ? r.start : ''
      const e = typeof r.end === 'string' ? r.end : ''
      return s && e ? `${s} ~ ${e}` : s || e
    }
  }
  return undefined
}

function liveComputedFor(callId: string, bindings: ReadonlyMap<string, unknown>, specs: readonly (readonly unknown[])[]): ComputedContext | undefined {
  const spec = mergeComputed(specs)
  if (spec.length === 0 && bindings.size === 0) return undefined
  const fields = Object.create(null) as Record<string, unknown>
  for (const [key, initial] of bindings) {
    const stored = getUiState(callId, key)
    Object.defineProperty(fields, key, { value: stored === undefined ? initial : stored, enumerable: true, writable: true, configurable: true })
  }
  const result = evaluateComputed(spec, fields)
  for (const [key, raw] of Object.entries(fields)) {
    if (Object.hasOwn(result.values, key) || Object.hasOwn(result.errors, key)) continue
    const text = formatLiveValue(raw)
    if (text !== undefined) Object.defineProperty(result.formatted, key, { value: text, enumerable: true, writable: true, configurable: true })
  }
  return { values: result.values, formatted: result.formatted, errors: result.errors, liveKeys: new Set() }
}

/** Extract live Choice nodes owned by one settled tool result in a turn. */
function choicesOfResult(block: ToolResultNode): ChoiceItem[] {
  if (interrupted(block) || block.isError || refused(block)) return []
  const toolName = block.call?.name ?? ''
  if (toolName === RENDER_TOOL) {
    if (isSuperseded(block.callId)) return []
    const meta = block.meta && typeof block.meta === 'object'
      ? (block.meta as { normalized?: { root?: unknown; components?: unknown; computed?: unknown } }).normalized
      : undefined
    const parsed = meta && typeof meta.root === 'string' && Array.isArray(meta.components)
      ? meta
      : parseArgs(block.call?.argsRaw ?? '')
    if (!parsed || typeof parsed.root !== 'string') return []
    const nodes = indexNodes(parsed.components)
    const computed = liveComputedFor(block.callId, collectBindings(nodes.values(), parsed.root), [Array.isArray(parsed.computed) ? parsed.computed : []])
    return collectChoices(nodes, parsed.root, block.callId, computed)
  }
  if (toolName === PATCH_TOOL) {
    const ui = patchedUiOf(block.meta)
    if (!ui) return []
    const latest = latestUiVersion(ui.uiId)
    if (latest && latest.version > ui.version) return []
    const nodes = indexNodes(ui.components)
    const computed = liveComputedFor(ui.uiId, collectBindings(nodes.values(), ui.root), [Array.isArray(ui.computed) ? ui.computed : []])
    return collectChoices(nodes, ui.root, ui.uiId, computed)
  }
  if (toolName === COMPOSE_TOOL) {
    const meta = block.meta && typeof block.meta === 'object'
      ? (block.meta as { normalized?: { blocks?: ComposeBlock[] } }).normalized
      : undefined
    const blocks = meta && Array.isArray(meta.blocks)
      ? meta.blocks.filter(b => b && typeof b.id === 'string' && typeof b.type === 'string')
      : readComposeBlocks(block.call?.argsRaw ?? '', false, false)
    const allBindings = new Map<string, unknown>()
    const specs: unknown[][] = []
    const nodesByBlock = new Map<string, ReturnType<typeof indexNodes>>()
    for (const b of blocks) {
      if (b.type !== 'catalog') continue
      const uiId = blockUiId(block.callId, b.id)
      if (isSuperseded(uiId)) continue
      const nodes = indexNodes(b.components)
      nodesByBlock.set(b.id, nodes)
      for (const [k, v] of collectBindings(nodes.values(), b.root)) if (!allBindings.has(k)) allBindings.set(k, v)
      if (Array.isArray(b.computed)) specs.push(b.computed)
    }
    const computed = liveComputedFor(block.callId, allBindings, specs)
    const out: ChoiceItem[] = []
    for (const b of blocks) {
      if (b.type !== 'catalog' || typeof b.root !== 'string') continue
      const uiId = blockUiId(block.callId, b.id)
      if (isSuperseded(uiId)) continue
      const nodes = nodesByBlock.get(b.id)
      if (nodes) out.push(...collectChoices(nodes, b.root, uiId, computed))
    }
    return out
  }
  return []
}

function strictestPolicy(blocks: readonly ToolResultNode[]): WidgetPolicy {
  let policy: WidgetPolicy = DEFAULT_POLICY
  for (const block of blocks) {
    if (block.meta === undefined) continue
    const next = policyFromMeta(block.meta)
    policy = {
      ...policy,
      sendPromptMaxChars: Math.min(policy.sendPromptMaxChars, next.sendPromptMaxChars),
    }
  }
  return policy
}

/** Collect originating frozen-batch storageCallIds referenced by any Choice node in a settled tool result. */
function collectFrozenRefStorageIds(block: ToolResultNode, out: string[]): void {
  if (interrupted(block) || block.isError || refused(block)) return
  const scanNodes = (callId: string, components: unknown) => {
    for (const node of indexNodes(components).values()) {
      if (node.type !== 'Choice') continue
      const ref = readMemberFrozenBatchRef({ callId, nodeId: node.id })
      if (ref) out.push(ref.storageCallId)
    }
  }
  const toolName = block.call?.name ?? ''
  if (toolName === RENDER_TOOL) {
    if (isSuperseded(block.callId)) return
    const meta = block.meta && typeof block.meta === 'object'
      ? (block.meta as { normalized?: { root?: unknown; components?: unknown } }).normalized
      : undefined
    const parsed = meta && typeof meta.root === 'string' && Array.isArray(meta.components)
      ? meta
      : parseArgs(block.call?.argsRaw ?? '')
    if (parsed) scanNodes(block.callId, parsed.components)
  } else if (toolName === PATCH_TOOL) {
    const ui = patchedUiOf(block.meta)
    if (!ui) return
    const latest = latestUiVersion(ui.uiId)
    if (latest && latest.version > ui.version) return
    scanNodes(ui.uiId, ui.components)
  } else if (toolName === COMPOSE_TOOL) {
    const meta = block.meta && typeof block.meta === 'object'
      ? (block.meta as { normalized?: { blocks?: ComposeBlock[] } }).normalized
      : undefined
    const blocks = meta && Array.isArray(meta.blocks)
      ? meta.blocks.filter(b => b && typeof b.id === 'string' && typeof b.type === 'string')
      : readComposeBlocks(block.call?.argsRaw ?? '', false, false)
    for (const b of blocks) {
      if (b.type !== 'catalog') continue
      const uiId = blockUiId(block.callId, b.id)
      if (!isSuperseded(uiId)) scanNodes(uiId, b.components)
    }
  }
}

const TURN_GROUP_ID = '$turnChoiceGroup'

/** `conversation.chat.turnTail` entry: the Turn's generated UIs beneath its reply. */
export function TurnTail(props: TailProps) {
  const results = selectTurnResults(props)
  const stashed = useInterrupted(props.sessionId)
  const start = props.turn.start?.time
  const end = props.turn.end?.time
  const versions = useUiVersionsRevision()
  // Stable storage owner for this turn's group batches (does not shift if a later patch supersedes one result).
  const turnStorageCallId = results[0]?.callId ?? ''
  const baseObservedCallIds = useMemo(() => {
    void versions
    if (results.length < 2) return [] as string[]
    const ids: string[] = [turnStorageCallId]
    for (const block of results) {
      ids.push(block.callId)
      const toolName = block.call?.name ?? ''
      if (toolName === PATCH_TOOL) {
        const ui = patchedUiOf(block.meta)
        if (ui) ids.push(ui.uiId)
      } else if (toolName === COMPOSE_TOOL) {
        const meta = block.meta && typeof block.meta === 'object'
          ? (block.meta as { normalized?: { blocks?: ComposeBlock[] } }).normalized
          : undefined
        const blocks = meta && Array.isArray(meta.blocks)
          ? meta.blocks.filter(b => b && typeof b.id === 'string' && typeof b.type === 'string')
          : readComposeBlocks(block.call?.argsRaw ?? '', false, false)
        for (const b of blocks) if (b.type === 'catalog') ids.push(blockUiId(block.callId, b.id))
      }
    }
    return ids
  }, [results, versions, turnStorageCallId])
  // Include any originating storageCallId referenced by cross-turn frozen Choice members
  // so TurnTail reacts immediately if that batch settles in another turn.
  const observedCallIds = results.length < 2 ? baseObservedCallIds : (() => {
    const ids = [...baseObservedCallIds]
    for (const block of results) collectFrozenRefStorageIds(block, ids)
    return ids
  })()
  // Only watch state revisions when a turn actually has 2+ settled tool results.
  const stateRev = useUiStatesRevision(observedCallIds, results.length >= 2)
  const turnGroup = useMemo(() => {
    void versions
    void stateRev
    if (results.length < 2) return null
    const items: ChoiceItem[] = []
    const owners: ToolResultNode[] = []
    let freshSources = 0
    for (const block of results) {
      const found = choicesOfResult(block)
      if (found.length === 0) continue
      if (found.some(isChoiceFreshCandidate)) freshSources++
      owners.push(block)
      items.push(...found)
    }
    if (items.length === 0) return null
    const hasStored = hasOwnedStoredBatch(items, turnStorageCallId, TURN_GROUP_ID)
    if (freshSources < 2 && !hasStored) return null
    return { items, storageCallId: turnStorageCallId, policy: strictestPolicy(owners) }
  }, [results, versions, stateRev, turnStorageCallId])
  const maxPromptChars = turnGroup?.policy.sendPromptMaxChars
  const turnPolicy = useMemo<WidgetPolicy>(
    () => maxPromptChars === undefined ? DEFAULT_POLICY : { ...DEFAULT_POLICY, sendPromptMaxChars: maxPromptChars },
    [maxPromptChars],
  )
  const guard = useMemo(
    () => maxPromptChars === undefined ? null : new BridgeGuard({ policy: turnPolicy, armDelayMs: 0, minIntervalMs: 1000 }),
    [maxPromptChars, turnPolicy],
  )
  // UI calls the user stopped mid-stream: DSH dropped them, so they only exist in the stash.
  const dropped = useMemo<ToolResultNode[]>(() => stashed
    .filter(s => inTurn(s, start, end) && !results.some(r => r.callId === s.callId))
    .map(s => ({
      kind: 'tool-result',
      callId: s.callId,
      call: { name: s.toolName, argsRaw: s.argsRaw },
      content: [],
      isError: true,
      error: { name: 'Interrupted', code: 'interrupted' },
    })), [stashed, start, end, results])
  if (results.length === 0 && dropped.length === 0) return null
  const renderedResults = results.map(block => <TailItem key={block.callId} block={block} t={props.t} sendPrompt={props.sendPrompt} sendNewSessionPrompt={props.sendNewSessionPrompt} sessionId={props.sessionId} controlled={props.controlled} />)
  return (
    <div className="diui-tail">
      {turnGroup && guard ? (
        <ChoiceGroup
          scope="turn"
          items={turnGroup.items}
          storageCallId={turnGroup.storageCallId}
          groupNodeId={TURN_GROUP_ID}
          streaming={false}
          stopped={false}
          t={props.t}
          policy={turnPolicy}
          send={async text => { await props.sendPrompt(guard.admitPrompt(text)) }}
          sendNewSession={props.sendNewSessionPrompt
            ? async (text, nodeId, uiId) => { await props.sendNewSessionPrompt!(guard.admitPrompt(text), uiId ?? turnGroup.storageCallId, nodeId) }
            : undefined}
        >
          {renderedResults}
        </ChoiceGroup>
      ) : renderedResults}
      {dropped.map(block => <TailItem key={block.callId} block={block} t={props.t} sendPrompt={props.sendPrompt} sendNewSessionPrompt={props.sendNewSessionPrompt} sessionId={props.sessionId} controlled={props.controlled} />)}
    </div>
  )
}

function TailItem(props: { block: ToolResultNode; t: Translate } & IntelligentUiInjected) {
  const { block } = props
  // Claim the call before paint so the inline copy collapses in the same frame.
  useLayoutEffect(() => presented.add(block.callId), [block.callId])
  const toolName = block.call?.name ?? ''
  const View = toolName === WIDGET_TOOL ? WidgetView
    : toolName === PATCH_TOOL ? PatchView
    : toolName === COMPOSE_TOOL ? ComposeView
    : RenderView
  return <View phase="result" block={block} callId={block.callId} toolName={toolName} t={props.t} sendPrompt={props.sendPrompt} sendNewSessionPrompt={props.sendNewSessionPrompt} sessionId={props.sessionId} controlled={props.controlled} />
}

/**
 * Wrap a tool view: while the Turn runs it renders inline (streaming);
 * once the Turn tail shows the call, the inline copy becomes a pointer.
 */
export function inlineView(View: (p: ToolViewProps) => ReactElement) {
  return function InlineToolView(props: ToolViewProps) {
    const below = usePresentedBelow(props.callId)
    if (below && props.phase === 'result') {
      return <Shell kind={props.toolName === WIDGET_TOOL ? 'widget' : 'render'} title={props.t('turn.shownBelow')} state="ready" />
    }
    return <View {...props} />
  }
}
