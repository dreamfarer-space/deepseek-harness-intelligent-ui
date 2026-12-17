import type { ControlledRuntime } from '../src/controlled/runtime.js';
import { createControlledRuntime } from '../src/controlled/runtime.js';
import { CATALOG_API_VERSION, registerComponentExtension } from '../src/catalog/browser.js';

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
  policy?: WidgetPolicy;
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

export const resourceMode: 'online' | 'offline';
export function mount(element: HTMLElement, host: RendererHost): MountedRenderer;

export { createControlledRuntime };
export type { ControlledRuntime };
export { registerComponentExtension, CATALOG_API_VERSION };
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
  readonly CATALOG_API_VERSION: 1;
  mount: typeof mount;
  createControlledRuntime: typeof createControlledRuntime;
  registerComponentExtension: typeof registerComponentExtension;
}

declare global {
  const DshIntelligentUiRenderer: DshIntelligentUiRendererGlobal | undefined;
  interface Window {
    DshIntelligentUiRenderer?: DshIntelligentUiRendererGlobal;
  }
}
