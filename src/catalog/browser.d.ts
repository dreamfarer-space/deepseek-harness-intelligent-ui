import type { CatalogExtension, ComponentDefinition, ExtensionHandle, InferProps } from './extensions.js';

export type RenderKey = string | number | bigint;

export type RenderComponentType<P = any> =
  | ((props: P) => RenderNode | Promise<RenderNode>)
  | (new (props: P) => { render(): RenderNode });

export interface RenderElement<P = unknown, T = any> {
  type: T;
  props: P;
  key: string | null;
}

export type AwaitedRenderNode =
  | RenderElement<any, any>
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined
  | Iterable<RenderNode>;

export type RenderNode = AwaitedRenderNode | Promise<AwaitedRenderNode>;

export interface RenderElementFactory {
  (type: string, props?: (Record<string, unknown> & { key?: RenderKey | null }) | null, ...children: RenderNode[]): RenderElement;
  <P extends object>(type: RenderComponentType<P>, props?: (P & { key?: RenderKey | null }) | null, ...children: RenderNode[]): RenderElement<P>;
}

export interface ExtensionRenderContext<P = Record<string, unknown>> {
  props: P;
  children: RenderNode[];
  nodeId: string;
  streaming: boolean;
  stopped: boolean;
  h: RenderElementFactory;
  sendPrompt(text: string): Promise<void>;
  invokeAction(actionId: string, args: unknown, event: Event, requestId?: string): Promise<unknown>;
}
type ComponentPropsForName<C extends ComponentDefinition, K extends string> =
  C extends unknown ? (K extends C['name'] ? InferProps<C['propsSchema']> : never) : never;

export type ExtensionRenderers<M extends CatalogExtension> =
  [M['components'][number]['name']] extends [never]
    ? Record<string, never>
    : string extends M['components'][number]['name']
      ? Record<string, (context: ExtensionRenderContext) => RenderNode>
      : {
          [K in M['components'][number]['name']]: (
            context: ExtensionRenderContext<ComponentPropsForName<M['components'][number], K>>
          ) => RenderNode
        };
export function registerComponentExtension<const M extends CatalogExtension>(manifest: M, renderers: ExtensionRenderers<NoInfer<M>>): ExtensionHandle;
export type { CatalogExtension, ComponentDefinition, ExtensionHandle, InferProps } from './extensions.js';
export { CATALOG_API_VERSION } from './extensions.js';
