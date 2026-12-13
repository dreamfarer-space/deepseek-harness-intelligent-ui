import { useMemo, useState } from 'react'
import { BridgeGuard } from '../bridge.ts'
import { useStashOnDrop } from '../interrupted.ts'
import { DEFAULT_POLICY, policyFromMeta } from '../policy.ts'
import { HeadButton, Problem, Shell } from '../shell.tsx'
import { usePartialArguments } from '../stream/args.ts'
import { parseArgs, scanPartialObject } from '../stream/partial-json.ts'
import { patchedUiOf } from '../turn.ts'
import { argsRawOf, interrupted, refused, resultText, type ToolViewProps } from '../types/dsh.ts'
import { useLatestUiVersion } from '../versions.ts'
import { renderNode, type RenderEnv } from './components.tsx'
import { ChoiceGroup, collectChoices, shouldMountChoiceGroup, useChoiceGroup } from './choice-group.tsx'
import { collectBindings, useComputedContext } from './computed-context.ts'
import { useLiveScope } from './live-scope.ts'
import { indexNodes } from './RenderView.tsx'

/** Stable empty list: a fresh array each render would re-register the surface. */
const EMPTY_KEYS: readonly string[] = Object.freeze([])

/** The uiId the call targets, from complete or partial arguments. */
function targetOf(raw: string, partial: boolean): string | undefined {
  if (!partial) {
    const args = parseArgs(raw)
    if (args) return typeof args.uiId === 'string' ? args.uiId : undefined
  }
  const f = scanPartialObject(raw)
  return f.uiId?.complete && typeof f.uiId.value === 'string' ? f.uiId.value : undefined
}

/**
 * `ui_patch` tool card. While the patch streams or runs, it is a one-line
 * status: the previous version stays live and nothing half-applied is ever
 * drawn. A successful result renders the complete next version (from the
 * result meta) under the UI's own id, so every component the patch did not
 * replace keeps its interaction state. A refused, failed or stopped patch
 * leaves the previous version untouched.
 */
export function PatchView(props: ToolViewProps) {
  const partial = usePartialArguments(props, 100)
  useStashOnDrop(props, partial)
  const block = props.phase === 'result' ? props.block : undefined
  const ui = block && !block.isError ? patchedUiOf(block.meta) : undefined
  const target = ui?.uiId ?? targetOf(props.phase === 'preparing' ? partial : argsRawOf(props), props.phase === 'preparing')
  const latest = useLatestUiVersion(target)
  const meta = block?.meta
  const policy = useMemo(() => meta === undefined ? DEFAULT_POLICY : policyFromMeta(meta), [meta])
  const guard = useMemo(() => new BridgeGuard({ policy, armDelayMs: 0, minIntervalMs: 1000 }), [policy])
  // A patch replaces the whole tree, `computed` included: the new formulas are
  // evaluated against the same shared state pool as the version they replace.
  // The snapshot's `scope` names the fields sibling blocks publish, so a
  // formula that reads one keeps working after the patch — except a key no live
  // input backs any more. This version's `staleFields` says which keys it
  // stopped producing, but a sibling block may still publish the same key (and
  // another block's patch may have retired it): only the surfaces actually on
  // the page can answer that, see `live-scope.ts`. A key no input produces must
  // never be read back as the removed input's last value.
  const nodes = useMemo(() => indexNodes(ui?.components), [ui])
  const ownBindings = useMemo(() => collectBindings(nodes.values(), ui?.root), [nodes, ui])
  const ownKeys = useMemo(() => [...ownBindings.keys()], [ownBindings])
  const retiredKeys = useMemo(() => ui?.staleFields ?? EMPTY_KEYS, [ui])
  // A card older than the UI's latest version renders a pointer, not a tree:
  // its inputs are not on the page, so it must not claim to produce their keys
  // (the newer card registers the keys its own version kept).
  const superseded = ui !== undefined && latest !== undefined && latest.version > ui.version
  const live = useLiveScope(
    ui?.uiId,
    superseded ? EMPTY_KEYS : ownKeys,
    superseded ? EMPTY_KEYS : retiredKeys,
  )
  const sharedScope = useMemo(
    () => (ui?.scope ?? []).filter(key => live.published.has(key) || !live.retired.has(key)),
    [ui, live],
  )
  const bindings = useMemo(() => {
    const out = new Map(ownBindings)
    for (const key of sharedScope) if (!out.has(key)) out.set(key, undefined)
    return out
  }, [ownBindings, sharedScope])
  const computedSpecs = useMemo(() => [Array.isArray(ui?.computed) ? ui!.computed as unknown[] : []], [ui])
  // A block's forms keep publishing into the answer-wide pool even when this
  // block's own formulas read none of their fields: the sibling blocks still do.
  const computed = useComputedContext(ui?.uiId, bindings, computedSpecs, sharedScope)
  const [sending, setSending] = useState(false)
  const { t } = props
  const title = ui?.title || latest?.title || t('render.title')
  const env = useMemo<RenderEnv>(() => ({
    controlled: props.controlled, sessionId: props.sessionId,
    nodes,
    streaming: false,
    t,
    // The UI's identity, not this call's: state persists across versions.
    callId: ui?.uiId,
    computed,
    policy,
    sendNewSession: props.sendNewSessionPrompt && ui
      ? async (text, nodeId, uiId) => { await props.sendNewSessionPrompt!(guard.admitPrompt(text), uiId ?? ui.uiId, nodeId) }
      : undefined,
    send: async (text) => { await props.sendPrompt(guard.admitPrompt(text)) },
  }), [props.controlled, props.sessionId, nodes, t, ui, computed, policy, props.sendNewSessionPrompt, props.sendPrompt, guard])

  const ownedByTurn = useChoiceGroup()?.scope === 'turn'
  const choices = useMemo(
    () => ownedByTurn || !ui ? [] : collectChoices(nodes, ui.root, ui.uiId, computed),
    [ownedByTurn, ui, nodes, computed],
  )

  if (!block) return <Shell kind="render" title={title} state="generating" status={t('patch.updating')} />
  if (refused(block)) {
    return (
      <Shell kind="render" title={title} state="error">
        <Problem t={t} message={t('patch.invalid')} detail={resultText(block)} />
      </Shell>
    )
  }
  if (!ui) {
    const retry = async () => {
      setSending(true)
      try { await props.sendPrompt(t('prompt.regeneratePatch', { title })) } catch { /* the composer shows failures */ } finally { setSending(false) }
    }
    return (
      <Shell
        kind="render"
        title={title}
        state="stopped"
        notice={interrupted(block) ? t('patch.stopped') : t('patch.failed')}
        actions={<HeadButton label={t('action.regenerate')} disabled={sending} onClick={() => { void retry() }} />}
      />
    )
  }
  if (latest && latest.version > ui.version) {
    return <Shell kind="render" title={title} state="ready" status={t('patch.superseded', { version: latest.version })} />
  }
  const rendered = <div className="diui-render">{renderNode(ui.root, env)}</div>
  return (
    <Shell kind="render" title={title} state="ready" status={t('patch.version', { version: ui.version })}>
      {!ownedByTurn && shouldMountChoiceGroup(choices, ui.uiId) ? (
        <ChoiceGroup
          scope="surface"
          items={choices}
          storageCallId={ui.uiId}
          streaming={false}
          t={t}
          policy={policy}
          send={env.send}
          sendNewSession={env.sendNewSession}
        >
          {rendered}
        </ChoiceGroup>
      ) : rendered}
    </Shell>
  )
}
