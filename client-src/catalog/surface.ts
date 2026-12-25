/**
 * Shared, host-neutral Surface assembly and tree-node indexing helpers.
 *
 * Used identically by DSH Web client views (`RenderView`, `PatchView`,
 * `ComposeView`) and the standalone Portable Renderer (`renderer-src/index.tsx`)
 * so tree indexing, composition block indexing, binding collection, and
 * `RenderEnv` / `BridgeGuard` assembly share a single source of truth.
 */
import { useMemo } from 'react'
import { BridgeGuard } from '../bridge.ts'
import type { ControlledEnv } from '../controlled.ts'
import type { WidgetPolicy } from '../policy.ts'
import type { Translate } from '../types/dsh.ts'
import { collectBindings, type ComputedContext } from './computed-context.ts'
import type { RenderEnv, UiNode } from './types.ts'

/** Stable empty node map shared across non-catalog blocks and pending surfaces. */
export const EMPTY_NODES: ReadonlyMap<string, UiNode> = new Map()

/** True when `v` has the minimum `{ id, type }` shape of a catalog node. */
export function isUiNode(v: unknown): v is UiNode {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && typeof (v as UiNode).id === 'string' && typeof (v as UiNode).type === 'string'
}

/** Index a catalog tree's components by id (first definition wins). */
export function indexNodes(list: unknown): Map<string, UiNode> {
  const map = new Map<string, UiNode>()
  if (Array.isArray(list)) {
    for (const n of list) {
      if (isUiNode(n) && !map.has(n.id)) map.set(n.id, n)
    }
  }
  return map
}

/**
 * Stable identity of a catalog/widget block within a composition: derived from
 * the composition call/ui id and the block id, matching Host `ui_patch`.
 */
export function blockUiId(callId: string, blockId: string): string {
  return `${callId}#${blockId}`
}

/** Index every `type === 'catalog'` block's component list by block id. */
export function indexCatalogBlockNodes(
  blocks: readonly { type?: unknown; id?: unknown; components?: unknown }[],
): Map<string, Map<string, UiNode>> {
  const out = new Map<string, Map<string, UiNode>>()
  for (const block of blocks) {
    if (block.type === 'catalog' && typeof block.id === 'string') {
      out.set(block.id, indexNodes(block.components))
    }
  }
  return out
}

/** Collect initial shared-state bindings across one or more catalog trees (first binding wins). */
export function collectTreesBindings(
  trees: Iterable<{ nodes: ReadonlyMap<string, UiNode>; root?: unknown }>,
): Map<string, unknown> {
  const all = new Map<string, unknown>()
  for (const tree of trees) {
    const root = typeof tree.root === 'string' ? tree.root : undefined
    for (const [key, value] of collectBindings(tree.nodes.values(), root)) {
      if (!all.has(key)) all.set(key, value)
    }
  }
  return all
}

export interface SurfaceEnvOptions extends ControlledEnv {
  nodes: ReadonlyMap<string, UiNode>
  streaming: boolean
  stopped?: boolean
  t: Translate
  callId?: string
  computed?: ComputedContext
  policy: WidgetPolicy
  guard: BridgeGuard
  sendPrompt: (text: string) => Promise<void>
  sendNewSessionPrompt?: (text: string, uiId: string, nodeId: string) => Promise<void>
  /** Override whether `send` / `sendNewSession` are active (defaults to `!streaming && !stopped`). */
  ready?: boolean
  /** Fallback `uiId` used when `sendNewSession` omits `uiId` (defaults to `callId ?? ''`). */
  newSessionUiId?: string
}

/** Pure factory assembling a `RenderEnv` with consistent bridge-guard admission. */
export function createSurfaceEnv(options: SurfaceEnvOptions): RenderEnv {
  const {
    controlled,
    sessionId,
    nodes,
    streaming,
    stopped,
    t,
    callId,
    computed,
    policy,
    guard,
    sendPrompt,
    sendNewSessionPrompt,
    ready = !streaming && !stopped,
    newSessionUiId = callId,
  } = options
  return {
    controlled,
    sessionId,
    nodes,
    streaming,
    ...(stopped !== undefined ? { stopped } : {}),
    t,
    callId,
    computed,
    policy,
    ...(ready && sendNewSessionPrompt && newSessionUiId !== undefined
      ? {
          sendNewSession: async (text: string, nodeId: string, uiId?: string) => {
            await sendNewSessionPrompt(guard.admitPrompt(text), uiId ?? newSessionUiId, nodeId)
          },
        }
      : {}),
    send: ready
      ? async (text: string) => { await sendPrompt(guard.admitPrompt(text)) }
      : () => Promise.reject(new Error(t('render.notReady'))),
  }
}

/** Derive a block-scoped `RenderEnv` for one catalog block inside a composition. */
export function createBlockEnv(
  baseEnv: RenderEnv,
  blockId: string,
  nodes: ReadonlyMap<string, UiNode>,
  sendNewSession?: RenderEnv['sendNewSession'],
): RenderEnv {
  const callId = blockUiId(baseEnv.callId ?? '', blockId)
  return sendNewSession !== undefined
    ? { ...baseEnv, nodes, callId, sendNewSession }
    : { ...baseEnv, nodes, callId }
}

export interface UseSurfaceEnvOptions extends Omit<SurfaceEnvOptions, 'guard'> {
  armDelayMs?: number
  minIntervalMs?: number
}

/** Hook assembling a memoized `BridgeGuard` and `RenderEnv` for any host surface. */
export function useSurfaceEnv(options: UseSurfaceEnvOptions): { env: RenderEnv; guard: BridgeGuard } {
  const {
    controlled,
    sessionId,
    nodes,
    streaming,
    stopped,
    t,
    callId,
    computed,
    policy,
    sendPrompt,
    sendNewSessionPrompt,
    ready = !streaming && !stopped,
    newSessionUiId = callId,
    armDelayMs = 0,
    minIntervalMs = 1000,
  } = options
  const guard = useMemo(
    () => new BridgeGuard({ policy, armDelayMs, minIntervalMs }),
    [policy, armDelayMs, minIntervalMs],
  )
  const env = useMemo<RenderEnv>(() => createSurfaceEnv({
    controlled,
    sessionId,
    nodes,
    streaming,
    stopped,
    t,
    callId,
    computed,
    policy,
    guard,
    sendPrompt,
    sendNewSessionPrompt,
    ready,
    newSessionUiId,
  }), [
    controlled,
    sessionId,
    nodes,
    streaming,
    stopped,
    t,
    callId,
    computed,
    policy,
    guard,
    sendPrompt,
    sendNewSessionPrompt,
    ready,
    newSessionUiId,
  ])
  return { env, guard }
}
