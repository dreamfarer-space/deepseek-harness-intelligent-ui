import { describe, expect, it } from 'vitest';
import { projectNativeUiEvents } from '../src/portable/artifacts.js';

const tree = { root: 'root', components: [{ id: 'root', type: 'Text', props: { text: 'Hello' } }] };
function call(seq, id, name, args, turn = 1) {
  return { type: 'tool/call', seq, data: { callId: id, name, arguments: JSON.stringify(args), turn } };
}
function result(seq, id, meta, isError = false) {
  return { type: 'tool/result', seq, data: { message: { source: { callId: id }, content: [], isError }, meta } };
}
describe('native portable artifact contract', () => {
  it('rebuilds v1 + two full snapshots even with unsorted history', () => {
    const patch = baseVersion => ({ uiId: 'base', baseVersion, ops: [{ op: 'setProps', id: 'root', props: { text: String(baseVersion) } }] });
    const v2 = { ...tree, uiId: 'base', version: 2 };
    const v3 = { ...tree, uiId: 'base', version: 3 };
    const list = [
      call(1, 'base', 'ui_render', tree), result(2, 'base', { ok: true }),
      call(3, 'patch2', 'ui_patch', patch(1), 2), result(4, 'patch2', { ok: true, ui: v2 }),
      call(5, 'patch3', 'ui_patch', patch(2), 3), result(6, 'patch3', { ok: true, ui: v3 }),
    ];
    const snapshot = projectNativeUiEvents(list.reverse(), { hostId: 'h1', sessionId: 's1' });
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({ uiId: 'base', version: 3, definition: v3, turn: '1', updatedTurn: '3' });
  });

  it('projects a composition and applies a patch to one of its catalog blocks', () => {
    const composed = { blocks: [
      { id: 'intro', type: 'markdown', text: 'Before.' },
      { id: 'chart', type: 'catalog', title: 'Chart', root: 'root', components: [{ id: 'root', type: 'Text', props: { text: 'Hello' } }] },
      { id: 'other', type: 'catalog', ...tree },
      { id: 'sim', type: 'widget', html: '<div id="x"></div>' },
    ] }
    const patch = { uiId: 'comp#chart', baseVersion: 1, ops: [{ op: 'setProps', id: 'root', props: { text: 'Patched' } }] }
    const snapshot = { root: 'root', components: [{ id: 'root', type: 'Text', props: { text: 'Patched' } }], uiId: 'comp#chart', version: 2 }
    const list = [
      call(1, 'comp', 'ui_compose', composed), result(2, 'comp', { ok: true }),
      call(3, 'p1', 'ui_patch', patch, 2), result(4, 'p1', { ok: true, ui: snapshot }),
      call(5, 'p2', 'ui_patch', { ...patch, uiId: 'comp#other' }, 3),
      result(6, 'p2', { ok: true, ui: { ...snapshot, uiId: 'comp#other' } }),
      call(7, 'stale', 'ui_patch', patch, 4), result(8, 'stale', { ok: true, ui: snapshot }),
      call(9, 'p3', 'ui_patch', { ...patch, baseVersion: 2 }, 5),
      result(10, 'p3', { ok: true, ui: { ...snapshot, version: 3 } }),
    ]
    const [artifact] = projectNativeUiEvents(list, { hostId: 'h1', sessionId: 's1' })
    expect(artifact).toMatchObject({ kind: 'composition', uiId: 'comp', version: 4, updatedTurn: '5' })
    expect(artifact.definition.blocks[0]).toEqual(composed.blocks[0])
    expect(artifact.definition.blocks[1].components[0].props.text).toBe('Patched')
    expect(artifact.definition.blocks[2].components[0].props.text).toBe('Patched')
    expect(artifact.definition.blocks[3]).toEqual(composed.blocks[3])
    // A refused composition is never projected.
    const bad = [{ ...call(1, 'bad', 'ui_compose', { blocks: [{ id: 'x', type: 'catalog', root: 'r', components: [] }] }), data: { ...call(1, 'bad', 'ui_compose', { blocks: [] }).data } }, result(2, 'bad', { ok: true })]
    expect(projectNativeUiEvents(bad, { hostId: 'h1', sessionId: 's1' })).toEqual([])
    // A patch for an unknown block of a composition is ignored.
    const stranger = [call(1, 'comp', 'ui_compose', composed), result(2, 'comp', { ok: true }),
      call(3, 'p2', 'ui_patch', { ...patch, uiId: 'comp#nope' }, 2), result(4, 'p2', { ok: true, ui: { ...snapshot, uiId: 'comp#nope' } })]
    expect(projectNativeUiEvents(stranger, { hostId: 'h1', sessionId: 's1' })[0].version).toBe(1)
  });

  it('ignores failed/stale/metadata-less calls and scopes to Host and Session', () => {
    const list = [
      call(1, 'base', 'ui_render', tree), result(2, 'base', { ok: true }),
      call(3, 'bad', 'ui_patch', { uiId: 'base', baseVersion: 1, ops: [] }),
      result(4, 'bad', { ok: true, ui: { ...tree, uiId: 'base', version: 9 } }),
      call(5, 'stopped', 'ui_patch', { uiId: 'base', baseVersion: 1, ops: [] }),
      result(6, 'stopped', { ok: true, ui: { ...tree, uiId: 'base', version: 2 } }, true),
      call(7, 'no-meta', 'ui_render', tree), result(8, 'no-meta', {}),
    ];
    expect(projectNativeUiEvents(list, { hostId: 'h1', sessionId: 's1' }).map(x => x.version)).toEqual([1]);
    expect(projectNativeUiEvents(list, { hostId: '', sessionId: 's1' })).toEqual([]);
  });

  it('projects PTC tool/ptc-dispatch renders and patches correlated to their root run_code turn', () => {
    const v2 = { ...tree, uiId: 'rc1:ptc:1', version: 2, components: [{ id: 'root', type: 'Text', props: { text: 'PTC v2' } }] };
    const list = [
      call(1, 'rc1', 'run_code', { code: 'await tools.ui_render(...)' }, 1),
      {
        type: 'tool/ptc-dispatch',
        seq: 2,
        data: {
          rootCallId: 'rc1',
          parentCallId: 'rc1',
          subCallId: 'rc1:ptc:1',
          name: 'ui_render',
          arguments: tree,
          isError: false,
          meta: { ok: true },
        },
      },
      call(3, 'rc2', 'run_code', { code: 'await tools.ui_patch(...)' }, 2),
      {
        type: 'tool/ptc-dispatch',
        seq: 4,
        data: {
          rootCallId: 'rc2',
          parentCallId: 'rc2',
          subCallId: 'rc2:ptc:1',
          name: 'ui_patch',
          arguments: { uiId: 'rc1:ptc:1', baseVersion: 1, ops: [{ op: 'setProps', id: 'root', props: { text: 'PTC v2' } }] },
          isError: false,
          meta: { ok: true, ui: v2 },
        },
      },
    ];
    const snapshot = projectNativeUiEvents(list, { hostId: 'h1', sessionId: 's1' });
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({ uiId: 'rc1:ptc:1', version: 2, turn: '1', updatedTurn: '2' });
    expect(snapshot[0].definition.components[0].props.text).toBe('PTC v2');
  });

  it('projects lenientValidation-normalized ui_render and ui_compose via meta.normalized', () => {
    const rawRender = { root: 'r', components: [{ id: 'r', type: 'Text', text: 'Lifted text' }] };
    const normRender = { root: 'r', components: [{ id: 'r', type: 'Text', props: { text: 'Lifted text' } }] };
    const rawCompose = {
      blocks: [
        { id: 'intro', type: 'markdown', text: 'Lead.' },
        { id: 'box', type: 'catalog', root: 't', components: [{ id: 't', type: 'Text', text: 'Normalized block' }] },
      ],
    };
    const normCompose = {
      blocks: [
        { id: 'intro', type: 'markdown', text: 'Lead.' },
        { id: 'box', type: 'catalog', root: 't', components: [{ id: 't', type: 'Text', props: { text: 'Normalized block' } }] },
      ],
    };
    const list = [
      call(1, 'r1', 'ui_render', rawRender),
      result(2, 'r1', { ok: true, normalized: normRender }),
      call(3, 'c1', 'ui_compose', rawCompose),
      result(4, 'c1', { ok: true, normalized: normCompose }),
      // Forged invalid meta.normalized must fall back cleanly to valid args or be rejected.
      call(5, 'r2', 'ui_render', tree),
      result(6, 'r2', { ok: true, normalized: { root: 'missing', components: [] } }),
    ];
    const snapshot = projectNativeUiEvents(list, { hostId: 'h1', sessionId: 's1' });
    expect(snapshot.map(a => a.uiId)).toEqual(['r1', 'c1', 'r2']);
    expect(snapshot[0].definition).toEqual(normRender);
    expect(snapshot[1].definition).toEqual(normCompose);
    expect(snapshot[2].definition).toEqual(tree);
  });

  it('validates ui_render_widget events and drops invalid or tampered widget payloads', () => {
    const validWidget = { title: 'Valid', initialHeight: 240, html: '<div id="ok">hi</div>', css: '#ok{}', jsExpressions: ['1'] };
    const list = [
      call(1, 'w-ok', 'ui_render_widget', validWidget),
      result(2, 'w-ok', { ok: true }),
      call(3, 'w-script', 'ui_render_widget', { html: '<script>alert(1)</script>' }),
      result(4, 'w-script', { ok: true }),
      call(5, 'w-slash-script', 'ui_render_widget', { html: '<script/src="https://example.com/a.js"></script>' }),
      result(6, 'w-slash-script', { ok: true }),
      call(7, 'w-bad-js', 'ui_render_widget', { html: '<div>ok</div>', jsExpressions: [123] }),
      result(8, 'w-bad-js', { ok: true }),
      call(9, 'w-bad-height', 'ui_render_widget', { html: '<div>ok</div>', initialHeight: 0 }),
      result(10, 'w-bad-height', { ok: true }),
      call(11, 'w-neg-height', 'ui_render_widget', { html: '<div>ok</div>', initialHeight: -50 }),
      result(12, 'w-neg-height', { ok: true }),
      call(13, 'w-blank-html', 'ui_render_widget', { html: '   ' }),
      result(14, 'w-blank-html', { ok: true }),
    ];
    const snapshot = projectNativeUiEvents(list, { hostId: 'h1', sessionId: 's1' });
    expect(snapshot).toHaveLength(1);
    expect(snapshot[0]).toMatchObject({ kind: 'widget', uiId: 'w-ok', title: 'Valid', definition: validWidget });
  });

  it('drops events tagged for another session while keeping matching and untagged events', () => {
    const treeA = { root: 't', components: [{ id: 't', type: 'Text', props: { text: 'From session A' } }] };
    const treeB = { root: 't', components: [{ id: 't', type: 'Text', props: { text: 'From session B' } }] };
    const treeLegacy = { root: 't', components: [{ id: 't', type: 'Text', props: { text: 'Legacy untagged' } }] };

    const list = [
      // Mismatched row.sessionId
      { ...call(1, 'from-row-a', 'ui_render', treeA), sessionId: 'session-A' },
      { ...result(2, 'from-row-a', { ok: true }), sessionId: 'session-A' },
      // Mismatched event.sessionId (wrapped row with event.sessionId)
      { event: { ...call(3, 'from-ev-a', 'ui_render', treeA), sessionId: 'session-A' } },
      { event: { ...result(4, 'from-ev-a', { ok: true }), sessionId: 'session-A' } },
      // Mismatched event.data.sessionId (wrapped row with event.data.sessionId)
      { event: { ...call(5, 'from-data-a', 'ui_render', treeA), data: { ...call(5, 'from-data-a', 'ui_render', treeA).data, sessionId: 'session-A' } } },
      { event: { ...result(6, 'from-data-a', { ok: true }), data: { ...result(6, 'from-data-a', { ok: true }).data, sessionId: 'session-A' } } },
      // Matching session-B event
      { ...call(7, 'from-b', 'ui_render', treeB), sessionId: 'session-B' },
      { ...result(8, 'from-b', { ok: true }), sessionId: 'session-B' },
      // Untagged legacy fixture event (kept for backward compatibility)
      call(9, 'legacy-ok', 'ui_render', treeLegacy),
      result(10, 'legacy-ok', { ok: true }),
    ];

    const snapshotB = projectNativeUiEvents(list, { hostId: 'h1', sessionId: 'session-B' });
    expect(snapshotB.map(a => a.uiId)).toEqual(['from-b', 'legacy-ok']);
    expect(snapshotB[0].definition).toEqual(treeB);
    expect(snapshotB[1].definition).toEqual(treeLegacy);

    // Verify all three session-A event shapes are valid projectable events when queried for session-A.
    const snapshotA = projectNativeUiEvents(list, { hostId: 'h1', sessionId: 'session-A' });
    expect(snapshotA.map(a => a.uiId)).toEqual(['from-row-a', 'from-ev-a', 'from-data-a', 'legacy-ok']);
    expect(snapshotA[0].definition).toEqual(treeA);
    expect(snapshotA[1].definition).toEqual(treeA);
    expect(snapshotA[2].definition).toEqual(treeA);
    expect(snapshotA[3].definition).toEqual(treeLegacy);
  });
});
