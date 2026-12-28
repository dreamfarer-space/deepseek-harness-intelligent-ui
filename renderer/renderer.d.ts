import type { ControlledRuntime, createControlledRuntime } from '../src/controlled/runtime.js';
import type { CATALOG_API_VERSION, registerComponentExtension } from '../src/catalog/browser.js';

export interface MapTiles {
  url: string;
  attribution: string;
  maxZoom: number;
}

export interface WidgetPolicy {
  cdn: readonly string[];
  allowNetwork: boolean;
  maxHeight: number;
  sendPromptMaxChars: number;
  openLinkOrigins: readonly string[];
  allowOpenLink?: boolean;
  pending?: boolean;
  closed?: boolean;
  mapTiles: MapTiles | null;
  allowMedia: boolean;
  mediaOrigins: readonly string[];
}

export interface PortableUiArtifact {
  kind: 'declarative' | 'widget' | 'composition';
  uiId: string;
  version: number;
  title?: string;
  definition: Record<string, unknown>;
  /**
   * Host-approved capability policy. When omitted, malformed, or partially
   * specified, missing/invalid capabilities fail closed (`CLOSED_POLICY`);
   * embedders should forward Host `meta.policy` or pass a complete `WidgetPolicy`.
   */
  policy?: WidgetPolicy;
  /** Optional streaming indicator for progressive/pending remote rendering. */
  streaming?: boolean;
}

export interface RendererHost {
  controlled?: ControlledRuntime;
  sessionId?: string;
  locale?: string;
  sendPrompt(text: string): Promise<void>;
  onHeight?(height: number): void;
}

export interface MountedRenderer {
  render(artifact: PortableUiArtifact): void;
  setTheme(mode: 'light' | 'dark'): void;
  setLocale?(locale: string): void;
  dispose(): void;
}

export type { ControlledRuntime };
export type {
  CatalogExtension,
  ComponentDefinition,
  ExtensionHandle,
  InferProps,
  ExtensionRenderContext,
  ExtensionRenderers,
  RenderElement,
  RenderNode,
  RenderElementFactory,
} from '../src/catalog/browser.js';

export interface DshIntelligentUiRendererGlobal {
  readonly resourceMode: 'online' | 'offline';
  readonly CATALOG_API_VERSION: typeof CATALOG_API_VERSION;
  mount(element: HTMLElement, host: RendererHost): MountedRenderer;
  createControlledRuntime: typeof createControlledRuntime;
  registerComponentExtension: typeof registerComponentExtension;
}

declare global {
  const DshIntelligentUiRenderer: DshIntelligentUiRendererGlobal | undefined;
  interface Window {
    DshIntelligentUiRenderer?: DshIntelligentUiRendererGlobal;
  }
}
