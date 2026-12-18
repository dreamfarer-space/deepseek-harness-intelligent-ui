export interface ControlledLimits {
  readonly dataBytes: number;
  readonly argsBytes: number;
  readonly resultBytes: number;
  readonly resources: number;
  readonly receipts: number;
}

export type ControlledSchema =
  | { type: 'object'; properties: Record<string, ControlledSchema>; required?: readonly string[]; additionalProperties: false }
  | { type: 'array'; items: ControlledSchema; maxItems?: number }
  | { type: 'string'; maxLength?: number; enum?: readonly string[] }
  | { type: 'number' | 'integer'; minimum?: number; maximum?: number; enum?: readonly number[] }
  | { type: 'boolean' | 'null' };

export type ControlledCell = string | number | boolean | null;

export interface ControlledDataset {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly ControlledCell[])[];
}

export interface ControlledDataView {
  readonly search: string;
  readonly filterColumn: number;
  readonly filterValue: string;
  readonly sortColumn: number;
  readonly descending: boolean;
  readonly page: number;
}

export interface ControlledDataEntry {
  readonly value: ControlledDataset;
  readonly view: ControlledDataView;
}

export interface ControlledProjectedData {
  columns: readonly string[];
  rows: (readonly ControlledCell[])[];
}

export interface ControlledScopeContext {
  readonly sessionId?: string;
  readonly uiId?: string;
}

export interface ControlledDataRef {
  readonly scope: string;
  readonly id: string;
}

export interface ControlledActionContext {
  readonly sessionId: string;
  readonly uiId: string;
  readonly requestId: string;
}

export type ControlledActionSpec<TArgs = unknown, TResult = unknown> =
  | {
      effect: 'read';
      schema: ControlledSchema;
      authorize(context: ControlledActionContext, args: TArgs): boolean | Promise<boolean>;
      confirm?(context: ControlledActionContext, args: TArgs): boolean | Promise<boolean>;
      run(args: TArgs, context: ControlledActionContext): TResult | Promise<TResult>;
    }
  | {
      effect: 'write';
      schema: ControlledSchema;
      authorize(context: ControlledActionContext, args: TArgs): boolean | Promise<boolean>;
      confirm(context: ControlledActionContext, args: TArgs): boolean | Promise<boolean>;
      run(args: TArgs, context: ControlledActionContext): TResult | Promise<TResult>;
    };

export interface ControlledActionInput {
  actionId: string;
  args?: unknown;
  requestId?: string;
}

export interface ControlledActionRequest {
  readonly actionId: string;
  readonly args: unknown;
  readonly requestId: string;
}

export interface ControlledActionEvent {
  readonly isTrusted: boolean;
  readonly type: string;
}

export interface ControlledRuntime {
  readonly sessionId: string;
  subscribe(listener: () => void): () => void;
  getRevision(): number;
  registerData(uiId: string, id: string, dataset: ControlledDataset): () => void;
  readData(ctx: ControlledScopeContext, ref: ControlledDataRef | unknown): Readonly<ControlledDataEntry>;
  setView(ctx: ControlledScopeContext, ref: ControlledDataRef, patch: Partial<ControlledDataView> | Record<string, unknown>): void;
  registerAction<TArgs = unknown, TResult = unknown>(uiId: string, id: string, spec: ControlledActionSpec<TArgs, TResult>): () => void;
  prepareAction(ctx: ControlledScopeContext, request: ControlledActionInput | Record<string, unknown>): Readonly<ControlledActionRequest>;
  invokeAction(ctx: ControlledScopeContext, request: ControlledActionRequest, event: ControlledActionEvent): Promise<unknown>;
  releaseScope(uiId: string): void;
  dispose(): void;
}

export const CONTROL_LIMITS: ControlledLimits;
export function newRequestId(): string;
export function validateSchema(schema: ControlledSchema, value?: unknown, definition?: boolean, depth?: number): void;
export function createControlledRuntime(sessionId: string): ControlledRuntime;
export function projectData(entry: ControlledDataEntry): ControlledProjectedData;
