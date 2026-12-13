import { useLayoutEffect, useMemo, type ReactElement } from 'react'
import { BridgeGuard } from './bridge.ts'
import { ChoiceGroup, ChoiceSourceProvider } from './catalog/choice-group.tsx'
import { PatchView } from './catalog/PatchView.tsx'
import { RenderView } from './catalog/RenderView.tsx'
import { ComposeView } from './compose/ComposeView.tsx'
import { inTurn, useInterrupted } from './interrupted.ts'
import { DEFAULT_POLICY, type WidgetPolicy } from './policy.ts'
import { Shell } from './shell.tsx'
import { presented, selectTurnResults, usePresentedBelow, type TurnTailOwner } from './turn.ts'
import { type IntelligentUiInjected, type ToolResultNode, type ToolViewProps, type Translate } from './types/dsh.ts'
import { WidgetView } from './widget/WidgetView.tsx'
import { WIDGET_TOOL } from '../src/tools/widget.js'
import { PATCH_TOOL } from '../src/tools/patch.js'
import { COMPOSE_TOOL } from '../src/compose/constants.js'

type TailProps = TurnTailOwner & IntelligentUiInjected & { t: Translate }

const TURN_GROUP_ID = '$turnChoiceGroup'
/** Rate-limit-only policy for TurnTail; actual length limits come from participating Choices' effective policy. */
const TURN_RATE_POLICY: WidgetPolicy = Object.freeze({ ...DEFAULT_POLICY, sendPromptMaxChars: Number.MAX_SAFE_INTEGER })

/** `conversation.chat.turnTail` entry: the Turn's generated UIs beneath its reply. */
export function TurnTail(props: TailProps) {
  const results = selectTurnResults(props)
  const stashed = useInterrupted(props.sessionId)
  const start = props.turn.start?.time
  const end = props.turn.end?.time
  // Stable storage owner for this turn's group batches (does not shift if a later patch supersedes one result).
  const turnStorageCallId = results[0]?.callId ?? ''
  // Persistent per-turn rate limiter; length validation uses the strictest effective policy
  // of the actually mounted & participating Choices (never clamped down to DEFAULT_POLICY).
  const rateGuard = useMemo(
    () => new BridgeGuard({ policy: TURN_RATE_POLICY, armDelayMs: 0, minIntervalMs: 1000 }),
    [],
  )
  const admitTurnPrompt = (text: string, effectivePolicy?: WidgetPolicy) => {
    const checked = new BridgeGuard({
      policy: effectivePolicy ?? DEFAULT_POLICY,
      armDelayMs: 0,
      minIntervalMs: 0,
    }).admitPrompt(text)
    return rateGuard.admitPrompt(checked)
  }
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
  const renderedResults = results.map(block => (
    <TailItem
      key={block.callId}
      block={block}
      t={props.t}
      sendPrompt={props.sendPrompt}
      sendNewSessionPrompt={props.sendNewSessionPrompt}
      sessionId={props.sessionId}
      controlled={props.controlled}
    />
  ))
  return (
    <div className="diui-tail">
      {results.length >= 2 ? (
        <ChoiceGroup
          scope="turn"
          storageCallId={turnStorageCallId}
          groupNodeId={TURN_GROUP_ID}
          streaming={false}
          stopped={false}
          t={props.t}
          policy={DEFAULT_POLICY}
          send={async (text, effectivePolicy) => { await props.sendPrompt(admitTurnPrompt(text, effectivePolicy)) }}
          sendNewSession={props.sendNewSessionPrompt
            ? async (text, nodeId, uiId, effectivePolicy) => {
                await props.sendNewSessionPrompt!(admitTurnPrompt(text, effectivePolicy), uiId ?? turnStorageCallId, nodeId)
              }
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
  return (
    <ChoiceSourceProvider sourceId={block.callId}>
      <View phase="result" block={block} callId={block.callId} toolName={toolName} t={props.t} sendPrompt={props.sendPrompt} sendNewSessionPrompt={props.sendNewSessionPrompt} sessionId={props.sessionId} controlled={props.controlled} />
    </ChoiceSourceProvider>
  )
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
