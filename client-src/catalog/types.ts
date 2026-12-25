import type { ControlledEnv } from '../controlled.ts'
import type { WidgetPolicy } from '../policy.ts'
import type { Translate } from '../types/dsh.ts'
import type { ComputedContext } from './computed-context.ts'

export interface UiNode {
  id: string
  type: string
  componentVersion?: string
  props?: Record<string, unknown>
  children?: string[]
}

export interface RenderEnv extends ControlledEnv {
  nodes: ReadonlyMap<string, UiNode>
  /** Still streaming: unknown children render as shimmer, invalid nodes are skipped quietly. */
  streaming: boolean
  /** Generation stopped: unfinished nodes are left out (no endless shimmer). */
  stopped?: boolean
  t: Translate
  /** Send an interaction; resolves/rejects with the bridge outcome. */
  send: (text: string) => Promise<void>
  sendNewSession?: (text: string, nodeId: string, uiId?: string) => Promise<void>
  /** Tool call id: interaction state (tabs, sort, form values, sliders) persists under it. */
  callId?: string
  /**
   * Resolved `computed` values of this surface, recomputed on every shared-state
   * broadcast. Absent when the tree declares no `computed` array.
   */
  computed?: ComputedContext
  /** CDN/network policy for library-backed components (Math, Mermaid). */
  policy: WidgetPolicy
}
