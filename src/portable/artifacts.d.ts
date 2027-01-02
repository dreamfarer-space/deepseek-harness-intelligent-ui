export interface PortableMapTiles {
  url: string;
  attribution: string;
  maxZoom: number;
}

export interface PortableWidgetPolicy {
  cdn: readonly string[];
  allowNetwork: boolean;
  maxHeight: number;
  sendPromptMaxChars: number;
  openLinkOrigins: readonly string[];
  allowOpenLink?: boolean;
  pending?: boolean;
  closed?: boolean;
  mapTiles: PortableMapTiles | null;
  allowMedia: boolean;
  mediaOrigins: readonly string[];
}

export interface NativeUiEventRecord {
  seq: number;
  type: string;
  sessionId?: string;
  surfaceOp?: string;
  data?: unknown;
}

export type NativeUiEventInput =
  | NativeUiEventRecord
  | { sessionId?: string; event?: NativeUiEventRecord | null };

export interface NativeUiProjectionScope {
  hostId: string;
  sessionId: string;
}

export type PortableUiArtifactKind = 'declarative' | 'widget' | 'composition';

export interface PortableUiArtifact {
  kind: PortableUiArtifactKind;
  hostId: string;
  sessionId: string;
  uiId: string;
  version: number;
  title?: string;
  definition: Record<string, unknown>;
  /**
   * Host-approved capability policy copied from `meta.policy`. When omitted,
   * malformed, or partially specified, the portable renderer fails closed
   * (`CLOSED_POLICY`) for missing/invalid capabilities; pass Host `meta.policy`
   * or a complete `PortableWidgetPolicy` to enable them.
   */
  policy?: PortableWidgetPolicy;
  turn?: string;
  updatedTurn?: string;
  seq: number;
}

export function projectNativeUiEvents(
  events: readonly NativeUiEventInput[],
  scope: NativeUiProjectionScope,
): PortableUiArtifact[];
