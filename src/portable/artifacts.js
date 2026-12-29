/**
 * Host-neutral native DSH event projection. Never infer UI data from text.
 * Only successful tool result metadata can authorize a render or atomic patch.
 */
import { validateTree } from '../catalog/catalog.js';
import { splitComposeUiId, validateComposition, compositionFieldKeys } from '../compose/compose.js';
import { COMPOSE_TOOL } from '../compose/constants.js';
import { validateWidget } from '../tools/widget.js';

const MAX_ARGUMENT_CHARS = 480_000;
const TOOLS = new Set(['ui_render', 'ui_patch', 'ui_render_widget', COMPOSE_TOOL]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0;
const clone = value => JSON.parse(JSON.stringify(value));

/**
 * Parse and size-bound raw tool arguments (string JSON or pre-parsed object).
 * @param {unknown} input
 * @returns {Record<string, any> | undefined}
 */
function argumentsOf(input) {
  if (typeof input === 'string' && input.length <= MAX_ARGUMENT_CHARS) {
    try { const parsed = JSON.parse(input); return object(parsed) ? parsed : undefined; }
    catch { return undefined; }
  }
  if (object(input)) {
    try {
      return JSON.stringify(input).length <= MAX_ARGUMENT_CHARS ? clone(input) : undefined;
    } catch { return undefined; }
  }
  return undefined;
}
/**
 * Validate a projected definition. `fields` names the values its formulas may
 * read from outside the tree (a composition's shared field pool): a patched
 * catalog block keeps reading the fields its sibling blocks publish.
 * @param {unknown} input
 * @param {ReadonlySet<string> | readonly string[]} [fields]
 */
function validTree(input, fields) {
  try {
    const extra = fields && [...fields].length ? { fields } : undefined;
    return object(input) && validateTree(clone(input), extra).ok;
  }
  catch { return false; }
}

/**
 * Check whether a native event row matches the requested session scope.
 * Events omitting `sessionId` remain accepted for legacy fixture compatibility.
 * @param {unknown} row
 * @param {Record<string, any>} event
 * @param {string} sessionId
 */
function matchesSession(row, event, sessionId) {
  if (object(row) && row.sessionId !== undefined && row.sessionId !== null && row.sessionId !== sessionId) return false;
  if (event.sessionId !== undefined && event.sessionId !== null && event.sessionId !== sessionId) return false;
  if (object(event.data) && event.data.sessionId !== undefined && event.data.sessionId !== null && event.data.sessionId !== sessionId) return false;
  return true;
}

/**
 * Project one session's native history and/or mux event records.
 * Events may be SessionEvent[] or session.history rows with an event field.
 * Correctness does not depend on input order; correlation follows callId.
 *
 * @param {readonly any[]} events
 * @param {{hostId:string,sessionId:string}} scope
 */
export function projectNativeUiEvents(events, { hostId, sessionId }) {
  if (!text(hostId) || !text(sessionId)) return [];
  const calls = new Map();
  const rootTurns = new Map();
  const settled = [];
  const sorted = [];
  for (const row of events) {
    const event = object(row) && object(row.event) ? row.event : row;
    if (!object(event) || typeof event.seq !== 'number') continue;
    if (!matchesSession(row, event, sessionId)) continue;
    sorted.push(event);
  }
  sorted.sort((a, b) => a.seq - b.seq);
  for (const event of sorted) {
    const data = object(event.data) ? event.data : {};
    if (event.type === 'tool/call' && text(data.callId)) {
      if (data.turn !== undefined) rootTurns.set(data.callId, data.turn);
      if (TOOLS.has(data.name)) {
        const args = argumentsOf(data.arguments);
        if (args) calls.set(data.callId, { kind: data.name, args, turn: data.turn });
      }
      continue;
    }
    if (event.type === 'tool/ptc-dispatch' && TOOLS.has(data.name) && text(data.subCallId)) {
      if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') continue;
      const meta = data.meta;
      if (!object(meta) || meta.ok !== true || data.isError === true || object(data.error)) continue;
      const args = argumentsOf(data.arguments);
      if (!args) continue;
      const rootId = text(data.rootCallId) ? data.rootCallId : (text(data.parentCallId) ? data.parentCallId : undefined);
      const turn = data.turn !== undefined ? data.turn : (rootId ? rootTurns.get(rootId) : undefined);
      if (turn !== undefined) rootTurns.set(data.subCallId, turn);
      settled.push({ id: data.subCallId, call: { kind: data.name, args, turn }, meta, seq: event.seq });
      continue;
    }
    if (event.type !== 'tool/result') continue;
    if (event.surfaceOp !== undefined && event.surfaceOp !== 'append') continue;
    const message = object(data.message) ? data.message : {};
    const id = object(message.source) ? message.source.callId : data.callId;
    if (!text(id)) continue;
    const call = calls.get(id);
    if (!call) continue;
    const meta = data.meta;
    if (!object(meta) || meta.ok !== true || message.isError === true || data.isError === true || object(data.error)) continue;
    settled.push({ id, call, meta, seq: event.seq });
  }
  const latest = new Map();
  const blockVersions = new Map();
  for (const { id, call, meta, seq } of settled.sort((a, b) => a.seq - b.seq)) {
    const args = call.args;
    const policy = object(meta.policy) ? meta.policy : undefined;
    const turn = call.turn === undefined ? undefined : String(call.turn);
    if (call.kind === 'ui_render') {
      if (latest.has(id)) continue;
      const normalized = object(meta.normalized) ? argumentsOf(meta.normalized) : undefined;
      const def = normalized && validTree(normalized) ? normalized : (validTree(args) ? args : undefined);
      if (!def) continue;
      latest.set(id, { kind: 'declarative', hostId, sessionId, uiId: id, version: 1,
        title: typeof def.title === 'string' ? def.title : undefined,
        definition: def, policy, turn, seq });
      continue;
    }
    if (call.kind === 'ui_render_widget') {
      if (latest.has(id)) continue;
      if (validateWidget(args, { maxWidgetBytes: MAX_ARGUMENT_CHARS }).length > 0) continue;
      latest.set(id, { kind: 'widget', hostId, sessionId, uiId: id, version: 1,
        title: typeof args.title === 'string' ? args.title : undefined,
        definition: args, policy, turn, seq });
      continue;
    }
    if (call.kind === COMPOSE_TOOL) {
      // The whole answer is one artifact; catalog blocks inside it stay patchable
      // through their derived `<callId>#<blockId>` identity in the latest snapshot.
      if (latest.has(id)) continue;
      const normalized = object(meta.normalized) ? argumentsOf(meta.normalized) : undefined;
      let def = normalized ?? args;
      let result = validateComposition(def, { maxWidgetBytes: MAX_ARGUMENT_CHARS }, {});
      if (!result.ok && normalized) {
        def = args;
        result = validateComposition(def, { maxWidgetBytes: MAX_ARGUMENT_CHARS }, {});
      }
      if (!result.ok) continue;
      latest.set(id, { kind: 'composition', hostId, sessionId, uiId: id, version: 1,
        title: typeof def.title === 'string' ? def.title : undefined,
        definition: def, policy, turn, seq });
      for (const block of result.blocks) {
        if (block.type === 'catalog') blockVersions.set(`${id}#${block.id}`, 1);
      }
      continue;
    }
    if (call.kind !== 'ui_patch' || !text(args.uiId) || !Number.isSafeInteger(args.baseVersion)) continue;
    // A catalog block lives inside its composition artifact; its uiId addresses the block.
    const owner = splitComposeUiId(args.uiId)?.[0] ?? args.uiId;
    const prior = latest.get(owner);
    const next = meta.ui;
    const version = prior?.kind === 'composition' ? blockVersions.get(args.uiId) : prior?.version;
    if (!prior || version !== args.baseVersion
      || !object(next) || next.uiId !== args.uiId || next.version !== version + 1) continue;
    // A catalog block of a composition is validated against the answer-wide
    // field scope: its formulas legitimately read values a sibling block
    // publishes (`qty * 2` where the Form lives elsewhere), exactly as the Host
    // validated the patch and the block validated at compose time.
    const blockFields = prior.kind === 'composition'
      ? new Set([...(Array.isArray(next.scope) ? next.scope : []), ...compositionFieldKeys(prior.definition.blocks)])
      : undefined;
    if (!validTree(next, blockFields)) continue;
    const block = compositionBlockOf(prior, args.uiId);
    if (prior.kind === 'declarative') {
      latest.set(prior.uiId, { ...prior, version: next.version, definition: next,
        title: typeof next.title === 'string' ? next.title : prior.title,
        policy: policy ?? prior.policy, turn: prior.turn, updatedTurn: turn ?? prior.updatedTurn, seq });
      continue;
    }
    if (prior.kind !== 'composition' || !block) continue;
    // A catalog block's patch replaces just that block inside the composition.
    const definition = {
      ...prior.definition,
      blocks: prior.definition.blocks.map(b => b !== block ? b : {
        ...b,
        ...(typeof next.title === 'string' ? { title: next.title } : {}),
        root: next.root,
        components: next.components,
        ...(Array.isArray(next.computed) ? { computed: next.computed } : {}),
      }),
    };
    blockVersions.set(args.uiId, next.version);
    latest.set(prior.uiId, { ...prior, version: prior.version + 1, definition,
      policy: policy ?? prior.policy, turn: prior.turn, updatedTurn: turn ?? prior.updatedTurn, seq });
  }
  return [...latest.values()].sort((a, b) => a.seq - b.seq);
}

/** The catalog block of a composition artifact that `<callId>#<blockId>` addresses. */
function compositionBlockOf(artifact, uiId) {
  const parts = splitComposeUiId(uiId);
  if (artifact.kind !== 'composition' || !parts || parts[0] !== artifact.uiId) return undefined;
  return Array.isArray(artifact.definition?.blocks)
    ? artifact.definition.blocks.find(b => object(b) && b.type === 'catalog' && b.id === parts[1])
    : undefined;
}
