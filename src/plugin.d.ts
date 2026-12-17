export interface VolatileConfigValue<T> {
  get(): T;
}

export interface PluginConfig {
  enableCatalog?: boolean;
  enableWidget?: boolean;
  enableCompose?: boolean;
  injectGuidance?: boolean;
  lenientValidation?: boolean;
  cdnAllowlist?: readonly string[] | VolatileConfigValue<readonly string[]>;
  allowNetwork?: boolean | VolatileConfigValue<boolean>;
  maxWidgetHeight?: number | VolatileConfigValue<number>;
  maxWidgetBytes?: number | VolatileConfigValue<number>;
  sendPromptMaxChars?: number | VolatileConfigValue<number>;
  openLinkAllowedOrigins?: readonly string[] | VolatileConfigValue<readonly string[]>;
  mapTileUrl?: string | VolatileConfigValue<string>;
  mapTileAttribution?: string | VolatileConfigValue<string>;
  mapTileMaxZoom?: number | VolatileConfigValue<number>;
  mediaAllowedOrigins?: readonly string[] | VolatileConfigValue<readonly string[]>;
}

export interface PluginConfigSchema {
  (value?: unknown): PluginConfig;
  toJSON(): Record<string, unknown>;
}

export interface PluginRegistryService {
  register(definition: Record<string, unknown>): unknown;
}

export interface PluginSessionProjectionHandle {
  stateOf?(sessionId: string): unknown;
}

export interface PluginSessionProjectionsService {
  register?(unit: Record<string, unknown>): PluginSessionProjectionHandle | Promise<PluginSessionProjectionHandle | undefined> | undefined;
}

export interface PluginSystemPromptService {
  section(definition: { name: string; order: number; text: string }): unknown;
}

export interface PluginLogger {
  warn?(...args: unknown[]): void;
}

export interface PluginContext {
  tools: PluginRegistryService;
  commands: PluginRegistryService;
  sessionProjections?: PluginSessionProjectionsService;
  systemPrompt?: PluginSystemPromptService;
  logger?: PluginLogger;
  effect?(callback: () => (() => void) | void, label?: string): unknown;
  inject(deps: readonly string[], callback: (ctx: PluginContext) => void): unknown;
  [key: string]: unknown;
}

export const name: 'deepseek-harness-intelligent-ui';
export const inject: readonly ['tools', 'commands'];
export const Config: PluginConfigSchema;
export function apply(ctx: PluginContext, rawConfig?: PluginConfig): void;
