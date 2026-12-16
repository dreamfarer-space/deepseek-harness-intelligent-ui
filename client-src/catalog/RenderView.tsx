import { useMemo, useState } from 'react'
import { BridgeGuard } from '../bridge.ts'
import { CLOSED_POLICY, PENDING_POLICY, policyFromMeta } from '../policy.ts'
import { HeadButton, Placeholder, Problem, Shell, useThrottled } from '../shell.tsx'
import { parseArgs, scanPartialObject } from '../stream/partial-json.ts'
import { compileExpress, parseExpressPartial } from '../../src/catalog/express.js'
import { useStashOnDrop } from '../interrupted.ts'
import { argsRawOf, interrupted, refused, resultText, type ToolViewProps } from '../types/dsh.ts'
import { renderNode, type RenderEnv, type UiNode } from './components.tsx'
import { ChoiceGroup } from './choice-group.tsx'
import { collectBindings, useComputedContext } from './computed-context.ts'
import { usePartialArguments } from '../stream/args.ts'
import { useLatestUiVersion } from '../versions.ts'

function isNode(v: unknown): v is UiNode {
  return !!v && typeof v === 'object' && typeof (v as UiNode).id === 'string' && typeof (v as UiNode).type === 'string'
}

export function indexNodes(list: unknown): Map<string, UiNode> {
  const map = new Map<string, UiNode>()
  if (Array.isArray(list)) for (const n of list) if (isNode(n) && !map.has(n.id)) map.set(n.id, n)
  return map
}

const EMPTY_NODES: ReadonlyMap<string, UiNode> = new Map()

interface Tree { title?: string; root?: string; nodes: Map<string, UiNode>; computed: readonly unknown[]; complete: boolean }

/** Parse complete arguments, or salvage the finished components of a prefix. */
function readTree(raw: string, partial: boolean): Tree | undefined {
  if (!partial) {
    const args = parseArgs(raw)
    if (args) {
      if (typeof args.express === 'string') {
        const compiled = compileExpress(args.express)
        if (compiled.ok) {
          const title = typeof args.title === 'string' && args.title ? args.title : compiled.tree.title
          return {
            title,
            root: compiled.tree.root,
            nodes: indexNodes(compiled.tree.components),
            computed: Array.isArray(compiled.tree.computed)
              ? compiled.tree.computed
              : (Array.isArray(args.computed) ? args.computed : []),
            complete: true,
          }
        }
        return undefined
      }
      return {
        title: typeof args.title === 'string' ? args.title : undefined,
        root: typeof args.root === 'string' ? args.root : undefined,
        nodes: indexNodes(args.components),
        computed: Array.isArray(args.computed) ? args.computed : [],
        complete: true,
      }
    }
  }
  const f = scanPartialObject(raw)
  if (Object.keys(f).length === 0) return undefined
  if (f.express && typeof f.express.value === 'string') {
    const parsed = parseExpressPartial(f.express.value)
    const nodes = indexNodes(parsed.components)
    const title = typeof f.title?.value === 'string' && f.title.value ? f.title.value : parsed.title
    return {
      title,
      root: parsed.root,
      nodes,
      computed: parsed.computed,
      complete: false,
    }
  }
  const nodes = indexNodes(f.components?.value)
  // The root id may stream after the components; fall back to the first node.
  const root = f.root?.complete && typeof f.root.value === 'string' ? f.root.value : nodes.keys().next().value
  // A `computed` array that has not finished streaming is ignored until it closes:
  // half a formula must never publish a number.
  const computed = f.computed?.complete === true && Array.isArray(f.computed.value) ? f.computed.value : []
  return { title: typeof f.title?.value === 'string' ? f.title.value : undefined, root, nodes, computed, complete: false }
}

/**
 * `ui_render` tool card: progressive native rendering of the component tree.
 * One component across all phases so interaction state and layout carry over
 * from the streaming preview to the settled UI without a remount.
 */
export function RenderView(props: ToolViewProps) {
  // Bound for every phase; returns '' once the call is dispatched (any supported DSH version).
  const partial = usePartialArguments(props, 100)
  useStashOnDrop(props, partial)
  const streamed = useThrottled(props.phase === 'preparing' ? partial : '', 100)
  const settledRaw = argsRawOf(props)
  const meta = props.phase === 'result' ? props.block.meta : undefined
  const normalizedMeta = meta && typeof meta === 'object'
    ? (meta as { normalized?: { title?: string; root?: string; components?: unknown; computed?: unknown } }).normalized
    : undefined
  const tree = useMemo(() => {
    if (props.phase === 'preparing') return readTree(streamed, true)
    if (normalizedMeta && typeof normalizedMeta.root === 'string' && Array.isArray(normalizedMeta.components)) {
      return {
        title: typeof normalizedMeta.title === 'string' ? normalizedMeta.title : undefined,
        root: normalizedMeta.root,
        nodes: indexNodes(normalizedMeta.components),
        computed: Array.isArray(normalizedMeta.computed) ? normalizedMeta.computed : [],
        complete: true,
      }
    }
    return readTree(settledRaw, false)
  }, [props.phase, streamed, settledRaw, normalizedMeta])
  // Linkage (Issue #84, Phase 2): form values are published to shared state and
  // the tree's `computed` array is re-evaluated on every broadcast, so a slider
  // moves a Progress bar, a chart series and a table filter without a round trip.
  const bindings = useMemo(() => collectBindings(tree?.nodes.values() ?? [], tree?.root), [tree])
  const computedSpecs = useMemo(() => [tree?.computed ?? []], [tree])
  const computed = useComputedContext(props.callId, bindings, computedSpecs)
  const block = props.phase === 'result' ? props.block : undefined
  const stopped = !!block && (interrupted(block) || block.isError)
  const policy = useMemo(
    () => props.phase === 'result' ? (stopped ? CLOSED_POLICY : policyFromMeta(block?.meta)) : PENDING_POLICY,
    [props.phase, stopped, block?.meta],
  )
  const guard = useMemo(() => new BridgeGuard({ policy, armDelayMs: 0, minIntervalMs: 1000 }), [policy])
  const [sending, setSending] = useState(false)
  // A later ui_patch shows this UI's newer version; this copy becomes a pointer.
  const latest = useLatestUiVersion(props.phase === 'result' ? props.callId : undefined)
  const { t } = props
  const title = tree?.title || t('render.title')

  const settled = props.phase === 'result' && !stopped
  const env = useMemo<RenderEnv>(() => ({
    controlled: props.controlled, sessionId: props.sessionId,
    nodes: tree?.nodes ?? EMPTY_NODES,
    streaming: !settled,
    stopped,
    t,
    callId: props.callId,
    computed,
    policy,
    sendNewSession: settled && props.sendNewSessionPrompt
      ? async (text, nodeId, uiId) => { await props.sendNewSessionPrompt!(guard.admitPrompt(text), uiId ?? props.callId, nodeId) }
      : undefined,
    send: settled
      ? async (text) => { await props.sendPrompt(guard.admitPrompt(text)) }
      : () => Promise.reject(new Error(t('render.notReady'))),
  }), [props.controlled, props.sessionId, tree?.nodes, settled, stopped, t, props.callId, computed, policy, props.sendNewSessionPrompt, props.sendPrompt, guard])

  if (block && refused(block)) {
    return (
      <Shell kind="render" title={title} state="error">
        <Problem t={t} message={t('render.invalid')} detail={resultText(block)} />
      </Shell>
    )
  }
  if (props.phase !== 'preparing' && !stopped && (!tree?.complete || tree.root === undefined)) {
    return <Shell kind="render" title={title} state="error"><Problem t={t} message={t('render.malformed')} /></Shell>
  }

  if (settled && latest && latest.version > 1) {
    return <Shell kind="render" title={title} state="ready" status={t('patch.superseded', { version: latest.version })} />
  }
  const regenerate = async () => {
    setSending(true)
    try { await props.sendPrompt(t('prompt.regenerateUi', { title })) } catch { /* the composer shows failures */ } finally { setSending(false) }
  }
  const content = tree?.root !== undefined ? <div className="diui-render">{renderNode(tree.root, env)}</div> : null
  return (
    <Shell
      kind="render"
      title={title}
      state={stopped ? 'stopped' : props.phase === 'result' ? 'ready' : 'generating'}
      notice={stopped ? (interrupted(block!) ? t('render.stopped') : t('render.failed')) : undefined}
      actions={stopped ? <HeadButton label={t('action.regenerate')} disabled={sending} onClick={() => { void regenerate() }} /> : undefined}
    >
      {content
        ? (
            <ChoiceGroup
              scope="surface"
              storageCallId={props.callId ?? ''}
              streaming={env.streaming}
              stopped={stopped}
              t={t}
              policy={policy}
              send={env.send}
              sendNewSession={env.sendNewSession}
            >
              {content}
            </ChoiceGroup>
          )
        : stopped
          ? <Problem t={t} message={t('render.nothingToShow')} detail={block ? resultText(block) : undefined} />
          : <Placeholder messages={[]} fallback={t('render.generating')} />}
    </Shell>
  )
}
