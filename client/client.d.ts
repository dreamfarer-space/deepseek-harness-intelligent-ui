export * from '../src/catalog/browser.js';
export { createControlledRuntime, type ControlledRuntime } from '../src/controlled/runtime.js';

export interface SessionFace {
  beginSubmission?: (input: { mode: 'queue' | 'steer'; text: string; attachments: readonly unknown[] }) => { requestId: string; abandon: () => void };
  prompt: (content: { type: 'text'; text: string }[], mode: 'queue' | 'steer', signal?: AbortSignal, requestId?: string) => Promise<{ ok: boolean; error?: { message?: string } }>;
}

export interface SessionsFace {
  binding: (id: string) => { session: SessionFace } | undefined;
  list?: { getSnapshot: () => { byId: Record<string, { cwd?: string }> } };
  create?: (options: { sessionId: string; workspaceId?: string; cwd?: string }) => Promise<string>;
  using?: <T>(id: string, options: { source: 'controllerOperation' }, operation: (reference: { binding: { session: SessionFace } }) => T | Promise<T>) => Promise<T>;
}

export interface ClientLocaleFace {
  register: (ns: string, dicts: Record<string, Record<string, string>>) => () => void;
}

export interface ClientSlotsFace {
  inject: (name: string, fn: () => unknown) => void;
  register: (entry: Record<string, unknown>, component: unknown) => unknown;
}

export interface ClientUiConversationFace {
  events: {
    register: (definition: unknown) => unknown;
  };
}

export interface ClientContext {
  get?: (name: string) => unknown;
  effect: (fn: () => (() => void) | void, label?: string) => void;
  locale: ClientLocaleFace;
  slots: ClientSlotsFace;
  sessions: SessionsFace;
  uiConversation: ClientUiConversationFace;
}

export const inject: readonly string[];
export function apply(ctx: ClientContext): void;
export function promptSession(sessions: SessionsFace, sessionId: string, text: string): Promise<void>;
