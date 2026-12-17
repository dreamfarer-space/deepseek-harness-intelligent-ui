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
  surfaceOp?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

export type NativeUiEventInput =
  | NativeUiEventRecord
  | { event?: NativeUiEventRecord | null; [key: string]: unknown };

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
  policy?: PortableWidgetPolicy;
  turn?: string;
  updatedTurn?: string;
  seq: number;
}

export function projectNativeUiEvents(
  events: readonly NativeUiEventInput[],
  scope: NativeUiProjectionScope,
): PortableUiArtifact[];
