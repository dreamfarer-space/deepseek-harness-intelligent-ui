/**
 * `ui_render`: declarative generative UI. The model sends a flat component
 * list; the Web client renders it natively inside the tool card. execute()
 * only validates and acknowledges — interactions come back later as ordinary
 * user messages, so the agent never blocks on the UI.
 * @module deepseek-harness-intelligent-ui/tools/render
 */
import { catalogReference, componentTypes, validateTree } from '../catalog/catalog.js';
import { compileExpress } from '../catalog/express.js';
import { clientPolicy } from '../config.js';

export const RENDER_TOOL = 'ui_render';

/**
 * JSON schema for a root-level `computed` array, shared by `ui_render` and by
 * `ui_compose`'s catalog blocks so both tools publish one contract. The Host
 * accepts exactly this shape (`src/catalog/catalog.js`); a capability the
 * parameters never mention is one models do not use.
 * @param {string} [description] - tool-specific wording.
 */
export function computedParam(description) {
  return {
    type: 'array',
    description: description ?? 'Optional root-level formulas recomputed in the browser as the user edits: {id, expr, format?}. `id` is an identifier (must not repeat a Form field key); `expr` reads form values (field bindKey or name) and earlier computed ids; reference the result as {{id}} in text or {"$computed":"id"} in a numeric prop.',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Identifier of the value, e.g. "total". Unique within this UI.' },
        expr: { type: 'string', description: 'Arithmetic/boolean expression over form values and other computed ids, e.g. "subtotal * 0.08".' },
        format: {
          type: 'object',
          description: 'Optional display format for {{id}} placeholders.',
          properties: {
            style: { type: 'string', enum: ['decimal', 'currency', 'percent'], description: 'Number style; percent multiplies by 100.' },
            currency: { type: 'string', description: 'ISO 4217 code for the currency style, e.g. "USD".' },
            minimumFractionDigits: { type: 'number', description: '0-20.' },
            maximumFractionDigits: { type: 'number', description: '0-20.' },
            locale: { type: 'string', description: 'BCP 47 locale, e.g. "en-US" (default).' },
          },
        },
      },
      required: ['id', 'expr'],
    },
  };
}

/**
 * @param {ReturnType<import('../config.js').resolveConfig>} config
 */
export function createRenderTool(config) {
  return {
    name: RENDER_TOOL,
    get description() { return [
      'Show the user an interactive UI (cards, tables, charts, KPI stats, tabs, timelines, function plots with live sliders, math formulas, Mermaid diagrams, buttons, forms) rendered natively in the chat.',
      'Use it when structured or visual presentation answers better than prose: comparisons, data, dashboards, processes, formulas, functions to explore, choices, input collection.',
      'Sorting, tabs, chart hover and Plot sliders work locally. Host-registered dataRef shares data and local queries between Table/Chart. Only prompt Buttons and Form submissions send model messages; action Buttons call the host allowlist.',
      'Local linkage: a Form field `bindKey` (or the field name) becomes a shared variable; a root-level `computed` array of {id, expr, format?} derives values from those variables and other computed ids, recomputed in the browser on every edit with no round trip. Reference one as {{id}} inside a text prop (including Table.filterValue) or as {"$computed":"id"} in a numeric/value prop (Progress.value, Chart series values, KeyValue item values).',
      'Only reference dataRef scopes/ids and actionIds explicitly supplied by the host; never invent them. Unsupported hosts show an unavailable state. Send a FLAT list of components; containers reference children by id. The top-level `root` field is REQUIRED with `components` and holds the top component\'s id (e.g. {"root":"page","components":[{"id":"page",…}]}); naming a component "root" does not replace it. Alternatively, pass `express` with compact line-by-line A2UI Express syntax (e.g. `root = Stack([Stat("Revenue", "$4.2M"), Text("Notes")])`).',
      'Button clicks and Form submissions arrive later as the user\'s next message — do not wait for them in this turn.',
      `A dashboard or single-UI answer is mostly the UI: after calling, add at most one short sentence and do not repeat the UI content. If the user asked for a full analysis, lesson or report, write that prose in the reply${config.enableCompose !== false ? ' (or use ui_compose to interleave it)' : ''}; never cut the reasoning short to fit the card.`,
      'Components:',
      catalogReference(),
    ].join('\n'); },
    get parameters() { return {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Optional card title shown above the UI.' },
        express: { type: 'string', description: 'Optional compact line-by-line A2UI Express DSL alternative to root + components (e.g. `root = Card("Summary", [Stat("KPI", 42)])`).' },
        root: { type: 'string', description: 'Id of the top-level component (required when using components; omit when using express).' },
        components: {
          type: 'array',
          description: 'All components, parents before children is recommended (renders progressively while streaming). Omit when using express.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Unique id.' },
              type: { type: 'string', enum: componentTypes() },
              componentVersion: { type: 'string', description: 'Required for extension types: exact version from the catalog. Omit for built-ins.' },
              props: { type: 'object', description: 'Props for this component type (see the component list).' },
              children: { type: 'array', items: { type: 'string' }, description: 'Child component ids (containers only).' },
            },
            required: ['id', 'type'],
          },
        },
        computed: computedParam(),
      },
    }; },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          summary: { type: 'string' },
          errors: { type: 'array', items: { type: 'string' } },
          fixes: { type: 'array', items: { type: 'string' } },
          normalized: { type: 'object' },
        },
        required: ['ok', 'summary'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.ok
          ? value.summary
          : `${value.summary}\n${(value.errors || []).map(e => `- ${e}`).join('\n')}${value.fixes?.length ? `\nSuggested fixes:\n${value.fixes.map(f => `  * ${f}`).join('\n')}` : ''}`,
      }],
      presentationMeta: (_args, value) => ({
        ok: value.ok,
        policy: clientPolicy(config),
        ...(value.normalized ? { normalized: value.normalized } : {}),
      }),
    },
    isConcurrencySafe: () => true,
    async execute(rawArgs, exec) {
      let args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? structuredClone(rawArgs) : rawArgs;
      let compiledFromExpress = false;
      const expressWarnings = [];
      if (args && typeof args === 'object' && !Array.isArray(args) && args.express !== undefined) {
        if (typeof args.express !== 'string' || !args.express.trim()) {
          return {
            ok: false,
            summary: 'UI not rendered: 1 problem(s). Fix them and call ui_render again.',
            errors: ['express: expected a non-empty A2UI Express string'],
          };
        }
        const compiled = compileExpress(args.express);
        if (!compiled.ok) {
          return {
            ok: false,
            summary: `UI not rendered: ${compiled.errors.length} problem(s). Fix them and call ui_render again.`,
            errors: compiled.errors.slice(0, 40),
          };
        }
        compiledFromExpress = true;
        expressWarnings.push(...compiled.warnings);
        const title = typeof args.title === 'string' && args.title ? args.title : compiled.tree.title;
        const computed = compiled.tree.computed ?? (Array.isArray(args.computed) ? args.computed : undefined);
        args = {
          ...(title !== undefined ? { title } : {}),
          root: compiled.tree.root,
          components: compiled.tree.components,
          ...(computed !== undefined ? { computed } : {}),
        };
      }
      const result = validateTree(args, { lenient: Boolean(config?.lenientValidation) });
      if (!result.ok) {
        return {
          ok: false,
          summary: `UI not rendered: ${result.errors.length} problem(s). Fix them and call ui_render again.`,
          errors: result.errors.slice(0, 40),
          ...(result.fixes?.length ? { fixes: result.fixes.slice(0, 20) } : {}),
        };
      }
      const allWarnings = [...expressWarnings, ...result.warnings];
      const kinds = Object.entries(result.types).map(([t, n]) => (n > 1 ? `${n}x ${t}` : t)).join(', ');
      const title = typeof args.title === 'string' && args.title ? ` "${args.title}"` : '';
      const warn = allWarnings.length ? ` Warning: ${allWarnings.join('; ')}.` : '';
      // The call id doubles as the UI's identity for later in-place patches.
      const handle = exec?.callId ? ` uiId ${exec.callId}, version 1 (change it later with ui_patch).` : '';
      const emitNormalized = compiledFromExpress || Boolean(result.normalized);
      return {
        ok: true,
        summary: `UI${title} is now displayed to the user (${result.count} components: ${kinds}).${warn}${handle} User interactions will arrive as new user messages.`,
        ...(emitNormalized ? {
          normalized: JSON.parse(JSON.stringify({
            ...(typeof args.title === 'string' ? { title: args.title } : {}),
            root: args.root,
            components: result.components ?? args.components,
            ...(Array.isArray(args.computed) ? { computed: args.computed } : {}),
          })),
        } : {}),
      };
    },
  };
}
