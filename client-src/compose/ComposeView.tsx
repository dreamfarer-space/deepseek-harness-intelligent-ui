import { useMemo, useState } from 'react'
import { CLOSED_POLICY, PENDING_POLICY, policyFromMeta } from '../policy.ts'
import { BlueprintFrame } from '../blueprint.tsx'
import { HeadButton, Problem, Shell, useThrottled } from '../shell.tsx'
import { usePartialArguments } from '../stream/args.ts'
import { useStashOnDrop } from '../interrupted.ts'
import { argsRawOf, interrupted, refused, resultText, type ToolViewProps } from '../types/dsh.ts'
import { readComposeBlocks, readComposeTitle, type ComposeBlock } from './blocks.ts'
import { isSuperseded, useLatestUiVersion, useUiVersionsRevision } from '../versions.ts'
import { Markdown } from './Markdown.tsx'
import {
  EMPTY_NODES,
  blockUiId,
  collectTreesBindings,
  createBlockEnv,
  indexCatalogBlockNodes,
  useSurfaceEnv,
} from '../catalog/surface.ts'
import { ChoiceGroup } from '../catalog/choice-group.tsx'
import { renderNode, type RenderEnv, type UiNode } from '../catalog/components.tsx'
import { useComputedContext } from '../catalog/computed-context.ts'
import { useLiveScope } from '../catalog/live-scope.ts'
import { WidgetWithErrors } from '../widget/WidgetWithErrors.tsx'

export { blockUiId } from '../catalog/surface.ts'

/** Copy the answer's prose in order; UI blocks become a one-line pointer. */
export function copyText(blocks: ComposeBlock[]): string {
  return blocks.map(block => {
    if (block.type === 'markdown') return block.text ?? ''
    return block.type === 'catalog' ? `[UI: ${block.title ?? block.id}]` : `[Widget: ${block.title ?? block.id}]`
  }).join('\n\n')
}

/** A widget block: the existing sandboxed frame, keyed by its own identity. */
function WidgetBlock(props: { block: ComposeBlock; env: RenderEnv; settled: boolean; policy: ReturnType<typeof policyFromMeta>; title: string }) {
  const { block, env } = props
  const html = typeof block.html === 'string' ? block.html : ''
  const complete = props.settled && html !== ''
  if (html === '' && typeof block.css !== 'string') {
    return <BlueprintFrame kind="widget" active={!props.settled && !env.stopped} messages={block.placeholderMessages ?? []} fallback={env.t('widget.generating')} height={block.initialHeight} />
  }
  return (
    <div className="diui-compose-widget">
      <div className="diui-compose-widget-head">{props.title}</div>
      <WidgetWithErrors
        t={env.t}
        controlled={env.controlled}
        sessionId={env.sessionId}
        callId={blockUiId(env.callId ?? '', block.id)}
        mode={complete ? 'final' : 'preview'}
        css={typeof block.css === 'string' ? block.css : ''}
        html={html}
        jsFunctions={complete && typeof block.jsFunctions === 'string' ? block.jsFunctions : undefined}
        jsExpressions={complete && Array.isArray(block.jsExpressions) ? block.jsExpressions.filter((s): s is string => typeof s === 'string') : undefined}
        initialHeight={typeof block.initialHeight === 'number' ? block.initialHeight : undefined}
        policy={props.policy}
        title={props.title}
        sendPrompt={env.send}
      />
    </div>
  )
}

/** One catalog block: the existing component renderer, unchanged. */
function CatalogBlock(props: { block: ComposeBlock; env: RenderEnv; nodes: ReadonlyMap<string, UiNode>; sendNewSessionPrompt?: ToolViewProps['sendNewSessionPrompt'] }) {
  const { block, env, nodes, sendNewSessionPrompt } = props
  const callId = blockUiId(env.callId ?? '', block.id)
  const blockEnv = useMemo<RenderEnv>(() => createBlockEnv(
    env,
    block.id,
    nodes,
    sendNewSessionPrompt
      ? (text, nodeId, uiId) => sendNewSessionPrompt(text, uiId ?? callId, nodeId)
      : undefined,
  ), [env, block.id, nodes, callId, sendNewSessionPrompt])
  if (typeof block.root !== 'string' || block.root === '') {
    return <div className="diui-node-error">{env.t('node.missing', { id: String(block.root ?? '') })}</div>
  }
  return <div className="diui-render">{renderNode(block.root, blockEnv)}</div>
}

/**
 * `ui_compose` tool card: the composed answer itself — prose and UI in the
 * model's order, rendered block by block while it streams. Only the shell
 * header names the answer; the prose is not wrapped in a card.
 */
export function ComposeView(props: ToolViewProps) {
  const partial = usePartialArguments(props, 100)
  useStashOnDrop(props, partial)
  const streamed = useThrottled(props.phase === 'preparing' ? partial : '', 100)
  const settledRaw = argsRawOf(props)
  const streaming = props.phase === 'preparing'
  const block = props.phase === 'result' ? props.block : undefined
  const stopped = !!block && (interrupted(block) || block.isError)
  // A stopped generation keeps the finished blocks: salvage them from the argument prefix.
  const salvage = streaming || stopped
  const raw = streaming ? streamed : settledRaw
  const normalizedMeta = block?.meta && typeof block.meta === 'object'
    ? (block.meta as { normalized?: { title?: string; blocks?: ComposeBlock[] } }).normalized
    : undefined
  const blocks = useMemo(() => {
    if (!streaming && !stopped && normalizedMeta && Array.isArray(normalizedMeta.blocks)) {
      return normalizedMeta.blocks.filter(b => b && typeof b.id === 'string' && typeof b.type === 'string')
    }
    return readComposeBlocks(raw, salvage, streaming)
  }, [raw, salvage, streaming, stopped, normalizedMeta])
  const title = useMemo(() => {
    if (!streaming && !stopped && normalizedMeta?.title) return normalizedMeta.title
    return readComposeTitle(raw, salvage)
  }, [raw, salvage, streaming, stopped, normalizedMeta])
  // Blocks whose ui_patch produced a newer version are pointers here, so this
  // answer's live producers change without the arguments changing.
  const versions = useUiVersionsRevision()
  // One shared context for the whole answer (Issue #84, Phase 2): every block's
  // form fields land in one pool and every block's `computed` array is evaluated
  // against it, so a slider in block 1 drives a chart or table in block 2.
  const nodesByBlock = useMemo(() => indexCatalogBlockNodes(blocks), [blocks])
  const bindings = useMemo(() => collectTreesBindings(
    blocks
      .filter(b => b.type === 'catalog' && !isSuperseded(blockUiId(props.callId ?? '', b.id)))
      .map(b => ({ nodes: nodesByBlock.get(b.id) ?? EMPTY_NODES, root: b.root })),
  ), [blocks, nodesByBlock, versions, props.callId])
  const computedSpecs = useMemo(
    () => blocks.filter(b => b.type === 'catalog' && Array.isArray(b.computed)).map(b => b.computed as unknown[]),
    [blocks],
  )
  // Keys the blocks rendered here publish: this answer's live producers.
  const publishedKeys = useMemo(() => [...bindings.keys()], [bindings])
  const live = useLiveScope(props.callId, publishedKeys)
  // A block that was patched renders as a pointer here, but its live copy (the
  // `ui_patch` card) still renders the inputs that version kept: those keys stay
  // readable in this answer, and a formula here keeps following them. A key no
  // live surface publishes any more is never added, so a removed input cannot
  // leave its last value behind as a phantom.
  const shared = useMemo(() => {
    const out = new Map(bindings)
    for (const key of live.published) if (!out.has(key)) out.set(key, undefined)
    return out
  }, [bindings, live])
  const computed = useComputedContext(props.callId, shared, computedSpecs, undefined, props.sessionId)
  const policy = useMemo(
    () => props.phase === 'result' ? (stopped ? CLOSED_POLICY : policyFromMeta(block?.meta)) : PENDING_POLICY,
    [props.phase, stopped, block?.meta],
  )
  const [sending, setSending] = useState(false)
  const [copied, setCopied] = useState(false)
  const { t } = props
  const heading = title || t('compose.title')
  const settled = props.phase === 'result' && !stopped
  const { env, guard } = useSurfaceEnv({
    controlled: props.controlled,
    sessionId: props.sessionId,
    nodes: EMPTY_NODES,
    streaming: !settled,
    stopped,
    t,
    callId: props.callId,
    computed,
    policy,
    sendPrompt: props.sendPrompt,
    ready: settled,
  })
  const sendNewSessionPrompt = useMemo<ToolViewProps['sendNewSessionPrompt']>(
    () => settled && props.sendNewSessionPrompt
      ? async (text, uiId, nodeId) => { await props.sendNewSessionPrompt!(guard.admitPrompt(text), uiId, nodeId) }
      : undefined,
    [settled, props.sendNewSessionPrompt, guard],
  )
  const sendGroupNewSession = useMemo(
    () => sendNewSessionPrompt
      ? (text: string, nodeId: string, uiId?: string) => sendNewSessionPrompt(text, uiId ?? (props.callId ?? ''), nodeId)
      : undefined,
    [sendNewSessionPrompt, props.callId],
  )

  if (block && refused(block)) {
    const salvagedMarkdown = readComposeBlocks(settledRaw, true).filter(
      b => b.type === 'markdown' && typeof b.text === 'string' && b.text.trim().length > 0 && b.text.length <= 60_000,
    )
    return (
      <Shell
        kind="render"
        title={heading}
        state="error"
        status={salvagedMarkdown.length ? t('compose.blocks', { count: salvagedMarkdown.length }) : undefined}
      >
        {salvagedMarkdown.length > 0 && (
          <div className="diui-compose-salvaged">
            {salvagedMarkdown.map((entry, index) => (
              <Markdown key={`${entry.id}:${index}`} text={entry.text ?? ''} />
            ))}
          </div>
        )}
        <Problem t={t} message={t('compose.invalid')} detail={resultText(block)} />
      </Shell>
    )
  }
  if (props.phase !== 'preparing' && !stopped && blocks.length === 0) {
    return <Shell kind="render" title={heading} state="error"><Problem t={t} message={t('compose.malformed')} /></Shell>
  }
  const regenerate = async () => {
    setSending(true)
    try { await props.sendPrompt(t('prompt.regenerateCompose', { title: heading })) } catch { /* the composer shows failures */ } finally { setSending(false) }
  }
  const copy = () => {
    void navigator.clipboard?.writeText(copyText(blocks)).then(() => setCopied(true), () => setCopied(false))
  }
  const actions = stopped
    ? <HeadButton label={t('action.regenerate')} disabled={sending} onClick={() => { void regenerate() }} />
    : settled && blocks.some(b => b.type === 'markdown')
      ? <HeadButton label={copied ? t('compose.copied') : t('compose.copy')} onClick={copy} />
      : undefined
  return (
    <Shell
      kind="render"
      title={heading}
      state={stopped ? 'stopped' : props.phase === 'result' ? 'ready' : 'generating'}
      status={stopped ? undefined : t('compose.blocks', { count: blocks.length })}
      notice={stopped ? (interrupted(block!) ? t('compose.stopped') : t('compose.failed')) : undefined}
      actions={actions}
      plain={settled}
    >
      {blocks.length === 0 && stopped
        ? <Problem t={t} message={t('render.nothingToShow')} detail={block ? resultText(block) : undefined} />
        : (
            <ChoiceGroup
              scope="surface"
              storageCallId={props.callId ?? ''}
              sessionId={props.sessionId}
              streaming={env.streaming}
              stopped={stopped}
              t={t}
              policy={policy}
              send={env.send}
              sendNewSession={sendGroupNewSession}
            >
              <BlueprintFrame
                kind="compose"
                active={!settled && !stopped}
                fallback={t('compose.generating')}
                label={t('blueprint.composing')}
              >
                {blocks.length > 0
                  ? (
                      <div className="diui-compose">
                        {blocks.map((entry, index) => (
                          <BlockItem key={`${entry.id}:${index}`} block={entry} env={env} settled={settled} policy={policy}
                            nodes={nodesByBlock.get(entry.id) ?? EMPTY_NODES}
                            sendNewSessionPrompt={sendNewSessionPrompt} />
                        ))}
                      </div>
                    )
                  : null}
              </BlueprintFrame>
            </ChoiceGroup>
          )}
    </Shell>
  )
}

function BlockItem(props: { block: ComposeBlock; env: RenderEnv; settled: boolean; policy: ReturnType<typeof policyFromMeta>; nodes: ReadonlyMap<string, UiNode>; sendNewSessionPrompt?: ToolViewProps['sendNewSessionPrompt'] }) {
  const { block, env } = props
  // Hooks run for every block; only catalog blocks use their nodes/version.
  const latest = useLatestUiVersion(block.type === 'catalog' ? blockUiId(env.callId ?? '', block.id) : undefined)
  if (block.type === 'markdown') return <Markdown text={block.text ?? ''} />
  if (block.type === 'widget') {
    return <WidgetBlock block={block} env={env} settled={props.settled} policy={props.policy} title={block.title || env.t('widget.title')} />
  }
  if (latest && latest.version > 1) {
    return (
      <div className="diui-compose-pointer" role="status">
        {(block.title ? `${block.title} · ` : '') + env.t('patch.superseded', { version: latest.version })}
      </div>
    )
  }
  return <CatalogBlock block={block} env={env} nodes={props.nodes} sendNewSessionPrompt={props.sendNewSessionPrompt} />
}
