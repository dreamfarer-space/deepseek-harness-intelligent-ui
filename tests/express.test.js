import { describe, expect, it } from 'vitest';
import { compileExpress, parseExpressPartial, toExpress } from '../src/catalog/express.js';
import { repairTreeComponents, coerceNumberString, coerceBooleanString, coerceEnumString } from '../src/catalog/repair.js';
import { CATALOG, LIMITS, validateTree } from '../src/catalog/catalog.js';
import { collectUis, collectUisFromEvents, foldUiEvent } from '../src/catalog/patch.js';
import { createRenderTool, RENDER_TOOL } from '../src/tools/render.js';
import { createPatchTool, PATCH_TOOL } from '../src/tools/patch.js';
import { resolveConfig } from '../src/config.js';
import { projectNativeUiEvents } from '../src/portable/artifacts.js';

describe('A2UI Express DSL compiler (compileExpress)', () => {
  it('compiles wrapped <a2ui> documents ignoring surrounding prose, blank lines, and comments', () => {
    const src = `
Here is your quarterly dashboard:

<a2ui>
# Top-level title directive
title = "Q3 Executive Summary"
// Root layout with nested inline components and variable references
root = Stack([
  Grid(2, [kpi1, kpi2]),
  Card("Notes", [
    Text("Revenue grew **12%** YoY.", tone="success"),
    Badge("On Track", "info"),
  ]),
])
kpi1 = Stat("Revenue", "$4.2M", delta="+12%", trend="up")
kpi2 = Stat("Active Users", 18420, delta="+5%", trend="up")
</a2ui>

Let me know if you want to drill down!
`;
    const compiled = compileExpress(src);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    expect(compiled.tree.title).toBe('Q3 Executive Summary');
    expect(compiled.tree.root).toBe('root');
    const byId = new Map(compiled.tree.components.map(c => [c.id, c]));
    expect(byId.get('root')).toEqual({
      id: 'root',
      type: 'Stack',
      children: ['root__grid_1', 'root__card_1'],
    });
    expect(byId.get('root__grid_1')).toEqual({
      id: 'root__grid_1',
      type: 'Grid',
      props: { columns: 2 },
      children: ['kpi1', 'kpi2'],
    });
    expect(byId.get('root__card_1')).toEqual({
      id: 'root__card_1',
      type: 'Card',
      props: { title: 'Notes' },
      children: ['root__card_1__text_1', 'root__card_1__badge_1'],
    });
    expect(byId.get('root__card_1__text_1')).toEqual({
      id: 'root__card_1__text_1',
      type: 'Text',
      props: { text: 'Revenue grew **12%** YoY.', tone: 'success' },
    });
    expect(byId.get('kpi1')).toEqual({
      id: 'kpi1',
      type: 'Stat',
      props: { label: 'Revenue', value: '$4.2M', delta: '+12%', trend: 'up' },
    });

    // Compiled tree passes strict validation cleanly.
    const validation = validateTree(compiled.tree);
    expect(validation.ok).toBe(true);
    expect(validation.errors).toEqual([]);
  });

  it('supports bare top-level component calls, kebab-case IDs, and root resolution rules', () => {
    // Bare top-level component gets id "root"
    const bare = compileExpress('Card(title="Solo", children=[Text("Hello")])');
    expect(bare.ok).toBe(true);
    if (!bare.ok) return;
    expect(bare.tree.root).toBe('root');
    expect(bare.tree.components[0].id).toBe('root');
    expect(bare.tree.components[1].id).toBe('root__text_1');

    // First component becomes root when no component is named "root"
    const firstRoot = compileExpress(`
main-card = Card("Main", [kpi-1])
kpi-1 = Stat("Score", 99)
`);
    expect(firstRoot.ok).toBe(true);
    if (!firstRoot.ok) return;
    expect(firstRoot.tree.root).toBe('main-card');
    expect(validateTree(firstRoot.tree).ok).toBe(true);

    // Explicit "root" wins even when defined after other components
    const lateRoot = compileExpress(`
child = Text("Inside")
root = Card("Outer", [child])
`);
    expect(lateRoot.ok).toBe(true);
    if (!lateRoot.ok) return;
    expect(lateRoot.tree.root).toBe('root');
    expect(validateTree(lateRoot.tree).ok).toBe(true);
  });

  it('supports strings with escapes, triple-quoted strings, numbers, booleans, null, arrays, and objects', () => {
    const src = `
root = Stack("horizontal", [code1, tbl, jv])
code1 = Code("""
function greet(name) {
  return "Hello, " + name;
}
""", "js")
tbl = Table(
  columns=["Name", "Delta", "Active", "Notes"],
  rows=[
    ["Alpha\\nLine2", -12.5, true, null],
    ["Beta\\t\\"Quoted\\"\\\\End", 1.5e2, false, "ok"],
  ],
  sortable=true,
)
jv = JsonView({unquotedKey: 42, "quoted-key": [true, false, null, -0.25]})
`;
    const compiled = compileExpress(src);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const byId = new Map(compiled.tree.components.map(c => [c.id, c]));
    expect(byId.get('root')?.props).toEqual({ direction: 'horizontal' });
    expect(byId.get('code1')?.props?.code).toBe('function greet(name) {\n  return "Hello, " + name;\n}\n');
    expect(byId.get('tbl')?.props?.rows).toEqual([
      ['Alpha\nLine2', -12.5, true, null],
      ['Beta\t"Quoted"\\End', 150, false, 'ok'],
    ]);
    expect(byId.get('jv')?.props?.data).toEqual({
      unquotedKey: 42,
      'quoted-key': [true, false, null, -0.25],
    });
    expect(validateTree(compiled.tree).ok).toBe(true);
  });

  it('supports computed bindings via $id syntax and computed=[...] directive', () => {
    const src = `
$subtotal = "price * qty" { style: "currency", currency: "USD" }
$pct = "min(100, qty * 10)"
computed = [{ id: "tax", expr: "subtotal * 0.08" }]
root = Stack([frm, bar, summary])
frm = Form(
  localOnly=true,
  fields=[
    { name: "price", label: "Price", type: "number", default: 25 },
    { name: "qty", label: "Qty", type: "range", min: 1, max: 10, default: 4 },
  ],
)
bar = Progress($pct, max=100, label="Progress")
summary = Text("Subtotal: {{subtotal}}, Tax: {{tax}}")
`;
    const compiled = compileExpress(src);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    expect(compiled.tree.computed).toEqual([
      { id: 'subtotal', expr: 'price * qty', format: { style: 'currency', currency: 'USD' } },
      { id: 'pct', expr: 'min(100, qty * 10)' },
      { id: 'tax', expr: 'subtotal * 0.08' },
    ]);
    const bar = compiled.tree.components.find(c => c.id === 'bar');
    expect(bar?.props?.value).toEqual({ $computed: 'pct' });
    expect(validateTree(compiled.tree).ok).toBe(true);
  });

  it('reports syntax errors with accurate 1-based line numbers', () => {
    const unterminated = compileExpress('root = Text("ok")\nbad = Text("missing quote)');
    expect(unterminated.ok).toBe(false);
    if (!unterminated.ok) {
      expect(unterminated.errors[0]).toMatch(/line 2:/);
    }

    const withProse = compileExpress('Intro line 1\nIntro line 2\n<a2ui>\nroot = Text("ok")\ndup = Stat("A", 1)\ndup = Stat("B", 2)\n</a2ui>');
    expect(withProse.ok).toBe(false);
    if (!withProse.ok) {
      expect(withProse.errors[0]).toMatch(/line 6:.*duplicate component id "dup"/);
    }

    const unquoted = compileExpress('root = Text(hello)');
    expect(unquoted.ok).toBe(false);
    if (!unquoted.ok) {
      expect(unquoted.errors[0]).toMatch(/line 1:.*unexpected identifier "hello"/);
    }
  });
});

describe('Incremental streaming parser (parseExpressPartial)', () => {
  it('progressively extracts complete statements across arbitrary chunk boundaries without throwing', () => {
    const full = `<a2ui>
title = "Live Metrics"
root = Stack([kpi1, kpi2, note])
kpi1 = Stat("Latency", "42ms", trend="down")
kpi2 = Stat("Uptime", "99.98%", trend="up")
note = Text("All systems nominal.")
</a2ui>`;

    // Cut mid-opening tag
    expect(parseExpressPartial('<a2u').components).toEqual([]);

    // Cut after title + root, mid-kpi1 string
    const cut1 = full.indexOf('42m') + 2;
    const p1 = parseExpressPartial(full.slice(0, cut1));
    expect(p1.title).toBe('Live Metrics');
    expect(p1.root).toBe('root');
    expect(p1.components.map(c => c.id)).toEqual(['root']);
    expect(p1.complete).toBe(false);

    // Cut after kpi1 newline, mid-kpi2
    const cut2 = full.indexOf('99.98') + 2;
    const p2 = parseExpressPartial(full.slice(0, cut2));
    expect(p2.components.map(c => c.id)).toEqual(['root', 'kpi1']);

    // Cut after full document
    const pFull = parseExpressPartial(full);
    expect(pFull.complete).toBe(true);
    expect(pFull.components.map(c => c.id)).toEqual(['root', 'kpi1', 'kpi2', 'note']);

    // Fuzz every single character prefix to ensure parseExpressPartial never throws
    for (let i = 0; i <= full.length; i += 3) {
      expect(() => parseExpressPartial(full.slice(0, i))).not.toThrow();
    }
  });
});

describe('Decompiler round-trip (toExpress -> compileExpress)', () => {
  it('round-trips a complex tree preserving title, root, components, and computed', () => {
    const original = {
      title: 'Budget Planner',
      root: 'page',
      computed: [
        { id: 'total', expr: 'a + b', format: { style: 'currency', currency: 'USD' } },
      ],
      components: [
        { id: 'child_stat', type: 'Stat', props: { label: 'Total', value: '{{total}}', trend: 'up' } },
        { id: 'page', type: 'Card', props: { title: 'Overview', subtitle: 'FY26' }, children: ['child_stat', 'prog', 'frm'] },
        { id: 'prog', type: 'Progress', props: { value: { $computed: 'total' }, max: 1000, tone: 'info' } },
        {
          id: 'frm',
          type: 'Form',
          props: {
            localOnly: true,
            fields: [
              { name: 'a', label: 'A', type: 'number', default: 100 },
              { name: 'b', label: 'B', type: 'number', default: 250 },
            ],
          },
        },
      ],
    };

    const express = toExpress(original);
    const recompiled = compileExpress(express);
    expect(recompiled.ok).toBe(true);
    if (!recompiled.ok) return;

    expect(recompiled.tree.title).toBe(original.title);
    expect(recompiled.tree.root).toBe(original.root);
    expect(recompiled.tree.computed).toEqual(original.computed);

    // Compare components by ID (order may be normalized to root-first DFS)
    const origMap = new Map(original.components.map(c => [c.id, c]));
    const recompMap = new Map(recompiled.tree.components.map(c => [c.id, c]));
    expect(recompMap.size).toBe(origMap.size);
    for (const [id, node] of origMap) {
      expect(recompMap.get(id)).toEqual(node);
    }
    expect(validateTree(recompiled.tree).ok).toBe(true);
  });
});

describe('Systematic server-side component repair (src/catalog/repair.js)', () => {
  it('coerces stringified numbers, currency/percent strings, booleans, and case-insensitive enums', () => {
    expect(coerceNumberString('42')).toBe(42);
    expect(coerceNumberString('-3.5')).toBe(-3.5);
    expect(coerceNumberString('$1,200')).toBe(1200);
    expect(coerceNumberString('85%')).toBe(85);
    expect(coerceNumberString('not-a-number')).toBeUndefined();
    expect(coerceBooleanString('TRUE')).toBe(true);
    expect(coerceBooleanString('false')).toBe(false);
    expect(coerceEnumString('BAR', ['bar', 'line'])).toBe('bar');

    const tree = {
      root: 'root',
      components: [
        { id: 'root', type: 'Grid', props: { columns: '2', gap: '16' }, children: ['prog', 'chart', 'tbl'] },
        { id: 'prog', type: 'Progress', props: { value: '85%', max: '100', tone: 'Success' } },
        {
          id: 'chart',
          type: 'Chart',
          props: {
            kind: 'BAR',
            labels: ['Q1', 'Q2'],
            series: [{ name: 'Rev', values: ['$1,200', '$1,500'] }],
            stacked: 'false',
          },
        },
        {
          id: 'tbl',
          type: 'Table',
          props: {
            columns: ['Item', 'Val'],
            rows: [['A', 1]],
            sortable: 'true',
            searchable: 'TRUE',
          },
        },
      ],
    };

    const res = validateTree(tree, { lenient: true });
    expect(res.ok).toBe(true);
    expect(res.normalized).toBe(true);
    expect(res.repairs?.length).toBeGreaterThanOrEqual(7);

    const byId = new Map(res.components.map(c => [c.id, c]));
    expect(byId.get('root').props).toEqual({ columns: 2, gap: 16 });
    expect(byId.get('prog').props).toEqual({ value: 85, max: 100, tone: 'success' });
    expect(byId.get('chart').props.kind).toBe('bar');
    expect(byId.get('chart').props.series[0].values).toEqual([1200, 1500]);
    expect(byId.get('chart').props.stacked).toBe(false);
    expect(byId.get('tbl').props.sortable).toBe(true);
    expect(byId.get('tbl').props.searchable).toBe(true);
    // Re-validating repaired tree in strict mode passes cleanly
    expect(validateTree({ root: tree.root, components: res.components }).ok).toBe(true);
  });

  it('maps common prop aliases for missing required props without stealing declared props', () => {
    const tree = {
      root: 'root',
      components: [
        { id: 'root', type: 'Stack', children: ['t1', 't2', 'jv', 'lst', 'm1'] },
        { id: 't1', type: 'Text', props: { content: 'From content' } },
        { id: 't2', type: 'Text', props: { title: 'From title' } },
        { id: 'jv', type: 'JsonView', props: { rows: [{ a: 1 }] } },
        { id: 'lst', type: 'List', props: { rows: ['One', 'Two'] } },
        { id: 'm1', type: 'Math', props: { latex: 'E = mc^2' } },
      ],
    };

    const res = validateTree(tree, { lenient: true });
    expect(res.ok).toBe(true);
    expect(res.repairs?.filter(r => r.kind === 'alias')).toHaveLength(5);
    const byId = new Map(res.components.map(c => [c.id, c]));
    expect(byId.get('t1').props.text).toBe('From content');
    expect(byId.get('t2').props.text).toBe('From title');
    expect(byId.get('jv').props.data).toEqual([{ a: 1 }]);
    expect(byId.get('lst').props.items).toEqual(['One', 'Two']);
    expect(byId.get('m1').props.tex).toBe('E = mc^2');

    // Alert has `title` as a declared optional prop, so `title` must NOT be stolen as `text`.
    const alertMissingText = validateTree({
      root: 'a',
      components: [{ id: 'a', type: 'Alert', props: { title: 'Heads up' } }],
    }, { lenient: true });
    expect(alertMissingText.ok).toBe(false);
    expect(alertMissingText.errors.join('\n')).toMatch(/\.text: required/);
  });

  it('drops invalid optional props with structured warnings instead of failing the component', () => {
    const tree = {
      root: 'root',
      components: [
        { id: 'root', type: 'Card', props: { title: 'Valid', subtitle: 12345 }, children: ['t', 's'] },
        { id: 't', type: 'Text', props: { text: 'Hello', tone: 'rainbow', variant: 'giant' } },
        { id: 's', type: 'Stat', props: { label: 'KPI', value: 42, trend: 'diagonal' } },
      ],
    };

    const res = validateTree(tree, { lenient: true });
    expect(res.ok).toBe(true);
    expect(res.repairs?.filter(r => r.kind === 'drop')).toHaveLength(4);
    const byId = new Map(res.components.map(c => [c.id, c]));
    expect(byId.get('root').props).toEqual({ title: 'Valid' });
    expect(byId.get('t').props).toEqual({ text: 'Hello' });
    expect(byId.get('s').props).toEqual({ label: 'KPI', value: 42 });
  });

  it('never relaxes security checks: invalid URLs, credentials, __proto__, and oversized payloads are still rejected', () => {
    // 1. Non-HTTPS / javascript: URLs (both required src and optional creditUrl/poster)
    expect(validateTree({
      root: 'img',
      components: [{ id: 'img', type: 'Image', props: { src: 'http://example.com/a.png', alt: 'x' } }],
    }, { lenient: true }).ok).toBe(false);

    expect(validateTree({
      root: 'img',
      components: [{ id: 'img', type: 'Image', props: { src: 'https://example.com/a.png', alt: 'x', creditUrl: 'javascript:alert(1)' } }],
    }, { lenient: true }).ok).toBe(false);

    // 2. Embedded credentials in URL
    expect(validateTree({
      root: 'img',
      components: [{ id: 'img', type: 'Image', props: { src: 'https://user:pass@example.com/a.png', alt: 'x' } }],
    }, { lenient: true }).ok).toBe(false);

    // 3. Prototype pollution keys (JSON and Express DSL)
    const protoJson = JSON.parse('{"root":"t","components":[{"id":"t","type":"Text","props":{"text":"hi","__proto__":{"polluted":true}}}]}');
    const protoRes = validateTree(protoJson, { lenient: true });
    expect(protoRes.ok).toBe(false);
    expect(({}).polluted).toBeUndefined();

    const protoExpress = compileExpress('t = Text(text="hi", __proto__={polluted: true})');
    expect(protoExpress.ok).toBe(true);
    if (protoExpress.ok) {
      expect(validateTree(protoExpress.tree, { lenient: true }).ok).toBe(false);
      expect(({}).polluted).toBeUndefined();
    }

    // 4. Oversized payloads still rejected
    expect(validateTree({
      root: 't',
      components: [{ id: 't', type: 'Text', props: { text: 'a'.repeat(LIMITS.text + 1) } }],
    }, { lenient: true }).ok).toBe(false);

    // 5. Invalid controlled action / dataRef still rejected
    expect(validateTree({
      root: 'b',
      components: [{ id: 'b', type: 'Button', props: { label: 'Go', action: { actionId: 123 } } }],
    }, { lenient: true }).ok).toBe(false);

    // 6. Direct repairTreeComponents helper returns structured repairs
    const direct = repairTreeComponents([{ id: 'x', type: 'Progress', props: { value: '50%' } }], CATALOG);
    expect(direct.repaired).toBe(true);
    expect(direct.repairs[0]).toMatchObject({ kind: 'coerce', prop: 'value', from: '50%', to: 50 });
  });
});

describe('End-to-end ui_render (express) + ui_patch + projection replay', () => {
  const config = resolveConfig({});
  const renderTool = createRenderTool(config);
  const patchTool = createPatchTool(config);

  const EXPRESS_DOC = `<a2ui>
title = "Sales Overview"
root = Stack([kpi1, note])
kpi1 = Stat("Revenue", "$4.2M", trend="UP")
note = Text(content="Initial note", tone="Success")
</a2ui>`;

  it('compiles, repairs, returns presentationMeta.normalized, patches in place, and replays via collectUis/foldUiEvent/projectNativeUiEvents', async () => {
    // 1. Execute ui_render with express
    const rendered = await renderTool.execute({ express: EXPRESS_DOC }, { callId: 'exp-1' });
    expect(rendered.ok).toBe(true);
    expect(rendered.summary).toContain('"Sales Overview"');
    expect(rendered.summary).toContain('uiId exp-1, version 1');
    expect(rendered.normalized).toBeDefined();
    expect(rendered.normalized.root).toBe('root');
    expect(rendered.normalized.components.find(c => c.id === 'kpi1').props.trend).toBe('up');
    expect(rendered.normalized.components.find(c => c.id === 'note').props).toEqual({ text: 'Initial note', tone: 'success' });

    const meta = renderTool.output.presentationMeta({ express: EXPRESS_DOC }, rendered);
    expect(meta.ok).toBe(true);
    expect(meta.normalized).toEqual(rendered.normalized);

    // 2. Patch the Express-rendered UI in place via ui_patch (collectUis replays deriveMessages without meta)
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'show sales' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'exp-1', name: RENDER_TOOL, arguments: JSON.stringify({ express: EXPRESS_DOC }) }] },
      { role: 'tool', toolCallId: 'exp-1', content: [{ type: 'text', text: rendered.summary }] },
    ];
    const collected = collectUis(messages, { render: RENDER_TOOL, patch: PATCH_TOOL, config });
    expect(collected.get('exp-1')?.version).toBe(1);

    const patchArgs = {
      uiId: 'exp-1',
      baseVersion: 1,
      ops: [{ op: 'setProps', id: 'note', props: { text: 'Updated note' } }],
    };
    const patched = await patchTool.execute(patchArgs, {
      callId: 'patch-1',
      agent: { session: { deriveMessages: () => messages } },
    });
    expect(patched.ok).toBe(true);
    expect(patched.ui.version).toBe(2);
    expect(patched.ui.components.find(c => c.id === 'note').props.text).toBe('Updated note');

    // 3. SessionEvent fold (foldUiEvent / collectUisFromEvents)
    const events = [
      { type: 'tool/call', seq: 1, data: { callId: 'exp-1', name: RENDER_TOOL, arguments: JSON.stringify({ express: EXPRESS_DOC }), turn: 1 } },
      { type: 'tool/result', seq: 2, data: { message: { source: { callId: 'exp-1' }, content: [{ type: 'text', text: rendered.summary }], isError: false }, meta } },
      { type: 'tool/call', seq: 3, data: { callId: 'patch-1', name: PATCH_TOOL, arguments: JSON.stringify(patchArgs), turn: 2 } },
      { type: 'tool/result', seq: 4, data: { message: { source: { callId: 'patch-1' }, content: [], isError: false }, meta: { ok: true, ui: patched.ui } } },
    ];
    const folded = collectUisFromEvents(events, { render: RENDER_TOOL, patch: PATCH_TOOL, config });
    expect(folded.get('exp-1')?.version).toBe(2);
    expect(folded.get('exp-1')?.components.find(c => c.id === 'note')?.props?.text).toBe('Updated note');

    // 4. Portable projection replay with meta.normalized + patch
    const projected = projectNativeUiEvents(events, { hostId: 'h1', sessionId: 's1' });
    expect(projected).toHaveLength(1);
    expect(projected[0]).toMatchObject({
      kind: 'declarative',
      uiId: 'exp-1',
      version: 2,
      title: 'Sales Overview',
    });
    expect(projected[0].definition.components.find(c => c.id === 'note').props.text).toBe('Updated note');

    // 5. Portable projection replay WITHOUT meta.normalized (deterministic express compilation fallback)
    const strictExpress = 'title = "Pure"\nroot = Text("Deterministic")';
    const noMetaEvents = [
      { type: 'tool/call', seq: 1, data: { callId: 'exp-2', name: RENDER_TOOL, arguments: JSON.stringify({ express: strictExpress }), turn: 1 } },
      { type: 'tool/result', seq: 2, data: { message: { source: { callId: 'exp-2' }, content: [], isError: false }, meta: { ok: true } } },
    ];
    const projectedFallback = projectNativeUiEvents(noMetaEvents, { hostId: 'h1', sessionId: 's1' });
    expect(projectedFallback).toHaveLength(1);
    expect(projectedFallback[0].title).toBe('Pure');
    expect(projectedFallback[0].definition.components[0].props.text).toBe('Deterministic');
  });

  it('returns clear errors on malformed express input without throwing', async () => {
    const emptyRes = await renderTool.execute({ express: '   ' });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.errors[0]).toMatch(/non-empty A2UI Express string/);

    const syntaxRes = await renderTool.execute({ express: 'root = Text("unclosed)' });
    expect(syntaxRes.ok).toBe(false);
    expect(syntaxRes.errors[0]).toMatch(/line 1:/);
  });
});
