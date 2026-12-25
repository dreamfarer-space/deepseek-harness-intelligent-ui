/**
 * Static component catalog schema declarations, limits, whitelists, lookup, and
 * human/model-readable reference formatting.
 *
 * Pure schema/metadata layer: independent of React and the runtime validation
 * engine ({@link ./validator.js}). Runtime prop schemas (`CATALOG_SCHEMAS`) are
 * separated from host-only model prompt descriptions (`CATALOG_DESCRIPTIONS`) so
 * browser bundles tree-shake prompt prose while `CATALOG` and `componentEntry`
 * preserve the full combined shape.
 * @module deepseek-harness-intelligent-ui/catalog/schema
 */

import { FUNCTIONS } from './expr.js';
import { COMPUTED_ID } from './computed.js';
import { extensionEntry, extensionTypes } from './extensions.js';

const DATA_REF = { type: 'object', props: { id: { type: 'string', required: true, max: 100 }, scope: { type: 'string', required: true, max: 200 } } };
const ACTION = { type: 'object', props: { actionId: { type: 'string', required: true, max: 100 }, args: { type: 'any', required: true } } };

/** Tone vocabulary shared by text-ish components. */
export const TONES = ['default', 'muted', 'info', 'success', 'warning', 'error'];

/** Field kinds a Form may contain. */
export const FORM_FIELD_TYPES = ['text', 'number', 'range', 'select', 'checkbox', 'switch', 'tags', 'daterange', 'date', 'textarea'];

/** Value kinds a Table column can be sorted and filtered as. */
/** `string` is accepted as an alias of `text`: models often write it. */
export const COLUMN_TYPES = ['text', 'number', 'date', 'boolean', 'string'];

/** Chart kinds the SVG renderer draws. */
export const CHART_KINDS = ['bar', 'hbar', 'line', 'area', 'pie', 'radar'];

/** Upper bounds that keep one card renderable and the tool result small. */
export const LIMITS = /* @__PURE__ */ Object.freeze({
  components: 300,
  depth: 24,
  tableRows: 500,
  tableColumns: 24,
  chartPoints: 500,
  chartSeries: 12,
  formFields: 40,
  text: 20000,
  plotFunctions: 8,
  plotParams: 8,
  timelineItems: 100,
  choiceOptions: 8,
  accordionItems: 24,
  stepsItems: 24,
  keyValueItems: 100,
  followUpItems: 6,
  sourceItems: 20,
  segmentedOptions: 12,
  calendarEvents: 300,
  calendarDays: 31,
  scatterPoints: 2000,
  heatmapAxis: 60,
  diffFiles: 20,
  diffChars: 200_000,
  treeEntries: 2000,
  jsonChars: 100_000,
  jsonDepth: 32,
  mapMarkers: 500,
  mapRoutes: 50,
  mapRoutePoints: 1000,
  mapTotalRoutePoints: 5000,
  galleryImages: 24,
  urlChars: 2048,
  computed: 64,
});

/** Identifier rule for names the model invents (Plot params, `bindKey`, computed ids). */
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const RESERVED = /* @__PURE__ */ new Set(['x', 'pi', 'e', 'tau', ...Object.keys(FUNCTIONS)]);

/** A computed reference in a numeric prop slot: `{"$computed": "total"}`. */
const COMPUTED_REF = {
  type: 'object',
  label: '{"$computed": "id"}',
  props: {
    $computed: {
      type: 'string', required: true, max: 64, pattern: COMPUTED_ID,
      expect: 'expected the id of a computed entry (letters, digits, "_")',
    },
  },
};

/**
 * A slot that takes a literal number or a computed reference. `expect` is the
 * wording used in errors, `label` the wording used by {@link catalogReference}.
 */
const numberOrComputed = (expect) => ({
  type: 'union',
  label: 'number',
  expect,
  anyOf: [{ type: 'number' }, COMPUTED_REF],
});

const scalarOrComputed = (expect) => ({
  type: 'union',
  label: 'scalar',
  expect,
  anyOf: [{ type: 'scalar' }, COMPUTED_REF],
});

const FORM_DEFAULT_SPEC = {
  type: 'union',
  label: 'scalar',
  expect: 'string, number, boolean, null, string[] (for tags) or {start?: string, end?: string} (for daterange)',
  anyOf: [
    { type: 'scalar' },
    { type: 'array', max: 50, items: { type: 'string', max: 100 } },
    { type: 'object', props: { start: { type: 'string', max: 40 }, end: { type: 'string', max: 40 } } },
  ],
};

/** Field key a form value is bound to in the computed scope. */
const BIND_KEY = {
  type: 'string', max: 64, pattern: IDENT,
  expect: 'expected a field key like "qty" (letters, digits, "_")',
};

/** Media sources and credit links: absolute https URLs (no credentials), checked in validator semantics. */
const URL_SPEC = { type: 'string', max: LIMITS.urlChars };
const PHOTO_PROPS = {
  src: { ...URL_SPEC, required: true },
  alt: { type: 'string', required: true, max: 500 },
  caption: { type: 'string', max: 1000 },
  credit: { type: 'string', max: 300 },
  creditUrl: URL_SPEC,
};

/**
 * Harmless decorative layout/style props frequently emitted by models migrating
 * from other UI libraries (e.g. Divider.orientation, Grid.gap, Card.variant,
 * Table.striped/compact/bordered). When not a declared prop of a built-in
 * component, they are ignored and reported as warnings rather than rejecting
 * the entire UI response.
 */
export const DECORATIVE_PROPS = /* @__PURE__ */ new Set([
  'orientation', 'gap', 'rowGap', 'columnGap', 'variant', 'align', 'justify',
  'size', 'compact', 'bordered', 'striped', 'hoverable', 'padding', 'margin',
  'dashed', 'icon',
]);

/** Harmless comment/note fields emitted by models on blocks or component nodes. */
export const HARMLESS_NOTES = /* @__PURE__ */ new Set([
  'blocks_note', 'block_note', 'note', '_note', 'comment', '_comment',
]);

/**
 * Pure runtime component schema table (`{ children, props }`), without host-only
 * LLM prompt descriptions so browser bundles only ship validation metadata.
 */
export const CATALOG_SCHEMAS = /* @__PURE__ */ Object.freeze({
  Card: {
    children: true,
    props: {
      title: { type: 'string' },
      subtitle: { type: 'string' },
      footer: { type: 'string' },
    },
  },
  Stack: {
    children: true,
    props: {
      direction: { type: 'enum', values: ['vertical', 'horizontal'] },
      gap: { type: 'number', min: 0, max: 64 },
      wrap: { type: 'boolean' },
      align: { type: 'enum', values: ['start', 'center', 'end', 'stretch'] },
    },
  },
  Grid: {
    children: true,
    props: {
      columns: { type: 'number', required: true, min: 1, max: 6 },
      gap: { type: 'number', min: 0, max: 64 },
    },
  },
  Tabs: {
    children: true,
    props: { labels: { type: 'array', required: true, items: { type: 'string' }, max: 12 } },
  },
  Text: {
    children: false,
    props: {
      text: { type: 'string', required: true, max: LIMITS.text },
      variant: { type: 'enum', values: ['body', 'title', 'heading', 'caption'] },
      tone: { type: 'enum', values: TONES },
    },
  },
  Code: {
    children: false,
    props: {
      code: { type: 'string', required: true, max: LIMITS.text },
      language: { type: 'string' },
    },
  },
  Alert: {
    children: false,
    props: {
      title: { type: 'string' },
      text: { type: 'string', required: true },
      tone: { type: 'enum', values: TONES },
    },
  },
  Badge: {
    children: false,
    props: { text: { type: 'string', required: true }, tone: { type: 'enum', values: TONES } },
  },
  Divider: { children: false, props: {} },
  Stat: {
    children: false,
    props: {
      label: { type: 'string', required: true },
      value: { type: 'scalar', required: true },
      delta: { type: 'string' },
      trend: { type: 'enum', values: ['up', 'down', 'flat'] },
      hint: { type: 'string' },
    },
  },
  Progress: {
    children: false,
    props: {
      value: { ...numberOrComputed('finite number'), required: true },
      max: { type: 'number', min: 0 },
      label: { type: 'string' },
      tone: { type: 'enum', values: TONES },
    },
  },
  List: {
    children: false,
    props: {
      items: { type: 'array', required: true, items: { type: 'string' }, max: 200 },
      ordered: { type: 'boolean' },
    },
  },
  Table: {
    children: false,
    props: {
      dataRef: DATA_REF,
      pageSize: { type: 'number', min: 1, max: 100 },
      columnTypes: { type: 'array', max: LIMITS.tableColumns, items: { type: 'enum', values: COLUMN_TYPES } },
      searchable: { type: 'boolean' },
      filterable: { type: 'boolean' },
      exportable: { type: 'boolean' },
      columns: { type: 'array', items: { type: 'string' }, max: LIMITS.tableColumns },
      rows: {
        type: 'array', max: LIMITS.tableRows,
        items: { type: 'array', items: { type: 'scalar' }, max: LIMITS.tableColumns },
      },
      caption: { type: 'string' },
      sortable: { type: 'boolean' },
      filterField: { type: 'string', max: 200 },
      filterValue: { type: 'string', max: 500 },
    },
  },
  Chart: {
    children: false,
    props: {
      kind: { type: 'enum', required: true, values: CHART_KINDS },
      dataRef: DATA_REF,
      labelColumn: { type: 'number', min: 0, max: 23 },
      valueColumns: { type: 'array', max: 12, items: { type: 'number', min: 0, max: 23 } },
      labels: { type: 'array', items: { type: 'scalar' }, max: LIMITS.chartPoints },
      series: {
        type: 'array', max: LIMITS.chartSeries,
        items: {
          type: 'object',
          props: {
            name: { type: 'string', required: true },
            values: {
              type: 'array', required: true, max: LIMITS.chartPoints,
              items: { type: 'union', label: 'number', anyOf: [{ type: 'number' }, COMPUTED_REF] },
            },
          },
        },
      },
      title: { type: 'string' },
      unit: { type: 'string' },
      stacked: { type: 'boolean' },
      height: { type: 'number', min: 120, max: 600 },
      exportable: { type: 'boolean' },
    },
  },
  Scatter: {
    children: false,
    props: {
      series: {
        type: 'array', required: true, max: LIMITS.chartSeries,
        items: {
          type: 'object',
          props: {
            name: { type: 'string', required: true },
            points: {
              type: 'array', required: true, max: LIMITS.scatterPoints,
              items: { type: 'object', props: { x: { type: 'scalar', required: true }, y: { type: 'scalar', required: true }, label: { type: 'string', max: 200 } } },
            },
          },
        },
      },
      title: { type: 'string' },
      xLabel: { type: 'string' },
      yLabel: { type: 'string' },
      xUnit: { type: 'string' },
      yUnit: { type: 'string' },
      height: { type: 'number', min: 160, max: 600 },
    },
  },
  Heatmap: {
    children: false,
    props: {
      xLabels: { type: 'array', required: true, items: { type: 'scalar' }, max: LIMITS.heatmapAxis },
      yLabels: { type: 'array', required: true, items: { type: 'scalar' }, max: LIMITS.heatmapAxis },
      values: { type: 'array', required: true, max: LIMITS.heatmapAxis, items: { type: 'array', items: { type: 'scalar' }, max: LIMITS.heatmapAxis } },
      title: { type: 'string' },
      unit: { type: 'string' },
      scale: { type: 'enum', values: ['sequential', 'diverging'] },
      min: { type: 'number' },
      max: { type: 'number' },
      showValues: { type: 'boolean' },
    },
  },
  CodeDiff: {
    children: false,
    props: {
      title: { type: 'string' },
      context: { type: 'number', min: 0, max: 20 },
      files: {
        type: 'array', required: true, max: LIMITS.diffFiles,
        items: {
          type: 'object',
          props: {
            path: { type: 'string', required: true, max: 500 },
            before: { type: 'string', max: LIMITS.diffChars },
            after: { type: 'string', max: LIMITS.diffChars },
            patch: { type: 'string', max: LIMITS.diffChars },
            language: { type: 'string', max: 40 },
          },
        },
      },
    },
  },
  FileTree: {
    children: false,
    props: {
      title: { type: 'string' },
      expandDepth: { type: 'number', min: 0, max: 32 },
      entries: {
        type: 'array', required: true, max: LIMITS.treeEntries,
        items: {
          type: 'object',
          props: {
            path: { type: 'string', required: true, max: 500 },
            status: { type: 'enum', values: ['added', 'modified', 'deleted', 'renamed'] },
            note: { type: 'string', max: 200 },
          },
        },
      },
    },
  },
  JsonView: {
    children: false,
    props: {
      data: { type: 'any', required: true },
      title: { type: 'string' },
      expandDepth: { type: 'number', min: 0, max: 32 },
    },
  },
  Map: {
    children: false,
    props: {
      markers: {
        type: 'array', max: LIMITS.mapMarkers,
        items: {
          type: 'object',
          props: {
            id: { type: 'string', required: true, max: 100 },
            lat: { type: 'number', required: true, min: -90, max: 90 },
            lon: { type: 'number', required: true, min: -180, max: 180 },
            label: { type: 'string', required: true, max: 200 },
            group: { type: 'string', max: 100 },
            note: { type: 'string', max: 1000 },
          },
        },
      },
      routes: {
        type: 'array', max: LIMITS.mapRoutes,
        items: {
          type: 'object',
          props: {
            points: { type: 'array', required: true, max: LIMITS.mapRoutePoints, items: { type: 'array', items: { type: 'number' } } },
            label: { type: 'string', max: 200 },
            dashed: { type: 'boolean' },
          },
        },
      },
      title: { type: 'string' },
      center: { type: 'object', props: { lat: { type: 'number', required: true, min: -90, max: 90 }, lon: { type: 'number', required: true, min: -180, max: 180 } } },
      zoom: { type: 'number', min: 0, max: 18 },
      height: { type: 'number', min: 200, max: 640 },
      selected: { type: 'string', max: 100 },
      basemap: { type: 'enum', values: ['auto', 'outline'] },
    },
  },
  Image: {
    children: false,
    props: {
      ...PHOTO_PROPS,
      height: { type: 'number', min: 80, max: 800 },
      fit: { type: 'enum', values: ['cover', 'contain'] },
    },
  },
  Gallery: {
    children: false,
    props: {
      images: { type: 'array', required: true, max: LIMITS.galleryImages, items: { type: 'object', props: PHOTO_PROPS } },
      title: { type: 'string' },
      columns: { type: 'number', min: 1, max: 6 },
    },
  },
  Video: {
    children: false,
    props: {
      src: { ...URL_SPEC, required: true },
      title: { type: 'string', max: 300 },
      poster: URL_SPEC,
      caption: { type: 'string', max: 1000 },
      credit: { type: 'string', max: 300 },
      creditUrl: URL_SPEC,
      start: { type: 'number', min: 0, max: 86400 },
      aspectRatio: { type: 'enum', values: ['16:9', '4:3', '1:1', '9:16'] },
    },
  },
  Button: {
    children: false,
    props: {
      label: { type: 'string', required: true },
      prompt: { type: 'string' },
      sessionTarget: { type: 'enum', values: ['current', 'new'] },
      action: ACTION,
      variant: { type: 'enum', values: ['primary', 'secondary'] },
    },
  },
  Choice: {
    children: false,
    props: {
      question: { type: 'string', required: true, max: 300 },
      submitLabel: { type: 'string', max: 200 },
      sessionTarget: { type: 'enum', values: ['current', 'new'] },
      recommended: { type: 'string', max: 100 },
      multiple: { type: 'boolean' },
      minSelect: { type: 'number', min: 1, max: LIMITS.choiceOptions },
      maxSelect: { type: 'number', min: 1, max: LIMITS.choiceOptions },
      variant: { type: 'enum', values: ['cards', 'chips'] },
      options: {
        type: 'array', required: true, max: LIMITS.choiceOptions,
        items: { type: 'object', props: {
          id: { type: 'string', max: 100 },
          label: { type: 'string', required: true, max: 200 },
          description: { type: 'string', max: 1200 },
          prompt: { type: 'string', required: true, max: LIMITS.text },
        } },
      },
    },
  },
  Form: {
    children: false,
    props: {
      title: { type: 'string' },
      localOnly: { type: 'boolean' },
      submitLabel: { type: 'string' },
      prompt: { type: 'string' },
      sessionTarget: { type: 'enum', values: ['current', 'new'] },
      bindKey: BIND_KEY,
      fields: {
        type: 'array', required: true, max: LIMITS.formFields,
        items: {
          type: 'object',
          props: {
            name: { type: 'string', required: true },
            label: { type: 'string', required: true },
            type: { type: 'enum', required: true, values: FORM_FIELD_TYPES },
            options: { type: 'array', items: { type: 'string' }, max: 100 },
            required: { type: 'boolean' },
            placeholder: { type: 'string' },
            default: FORM_DEFAULT_SPEC,
            min: { type: 'number' },
            max: { type: 'number' },
            step: { type: 'number', min: 0 },
            maxTags: { type: 'number', min: 1, max: 50 },
            searchable: { type: 'boolean' },
            bindKey: BIND_KEY,
          },
        },
      },
    },
  },
  Timeline: {
    children: false,
    props: {
      items: {
        type: 'array', required: true, max: LIMITS.timelineItems,
        items: {
          type: 'object',
          props: {
            title: { type: 'string', required: true },
            time: { type: 'string' },
            text: { type: 'string' },
            tone: { type: 'enum', values: TONES },
          },
        },
      },
    },
  },
  Plot: {
    children: false,
    props: {
      functions: {
        type: 'array', required: true, max: LIMITS.plotFunctions,
        items: { type: 'object', props: { expr: { type: 'string', required: true, max: 500 }, label: { type: 'string' } } },
      },
      xMin: { type: 'number' },
      xMax: { type: 'number' },
      yMin: { type: 'number' },
      yMax: { type: 'number' },
      params: {
        type: 'array', max: LIMITS.plotParams,
        items: {
          type: 'object',
          props: {
            name: { type: 'string', required: true },
            label: { type: 'string', max: 200 },
            min: { type: 'number', required: true },
            max: { type: 'number', required: true },
            step: { type: 'number', min: 0 },
            value: { type: 'number', required: true },
          },
        },
      },
      title: { type: 'string' },
      xLabel: { type: 'string' },
      yLabel: { type: 'string' },
      height: { type: 'number', min: 160, max: 600 },
    },
  },
  Math: {
    children: false,
    props: {
      tex: { type: 'string', required: true, max: 5000 },
      display: { type: 'boolean' },
    },
  },
  Mermaid: {
    children: false,
    props: {
      code: { type: 'string', required: true, max: LIMITS.text },
    },
  },
  Accordion: {
    children: true,
    props: {
      title: { type: 'string' },
      multiple: { type: 'boolean' },
      items: {
        type: 'array', required: true, max: LIMITS.accordionItems,
        items: {
          type: 'object',
          props: {
            id: { type: 'string', max: 100 },
            title: { type: 'string', required: true, max: 300 },
            subtitle: { type: 'string', max: 500 },
            text: { type: 'string', max: LIMITS.text },
            badge: { type: 'string', max: 100 },
            tone: { type: 'enum', values: TONES },
            defaultOpen: { type: 'boolean' },
          },
        },
      },
    },
  },
  Steps: {
    children: false,
    props: {
      title: { type: 'string' },
      current: { type: 'number', min: 0, max: 23 },
      items: {
        type: 'array', required: true, max: LIMITS.stepsItems,
        items: {
          type: 'object',
          props: {
            id: { type: 'string', max: 100 },
            title: { type: 'string', required: true, max: 300 },
            description: { type: 'string', max: 2000 },
            status: { type: 'enum', values: ['done', 'active', 'pending', 'error'] },
          },
        },
      },
    },
  },
  KeyValue: {
    children: false,
    props: {
      title: { type: 'string' },
      columns: { type: 'number', min: 1, max: 3 },
      items: {
        type: 'array', required: true, max: LIMITS.keyValueItems,
        items: {
          type: 'object',
          props: {
            key: { type: 'string', required: true, max: 200 },
            value: { ...scalarOrComputed('string, number, boolean or null'), required: true },
            hint: { type: 'string', max: 500 },
            tone: { type: 'enum', values: TONES },
            copyable: { type: 'boolean' },
          },
        },
      },
    },
  },
  EmptyState: {
    children: false,
    props: {
      title: { type: 'string', required: true, max: 300 },
      description: { type: 'string', max: 2000 },
      tone: { type: 'enum', values: TONES },
      actionLabel: { type: 'string', max: 200 },
      prompt: { type: 'string', max: LIMITS.text },
      sessionTarget: { type: 'enum', values: ['current', 'new'] },
      action: ACTION,
    },
  },
  FollowUp: {
    children: false,
    props: {
      title: { type: 'string', max: 200 },
      items: {
        type: 'array', required: true, max: LIMITS.followUpItems,
        items: {
          type: 'object',
          props: {
            id: { type: 'string', max: 100 },
            label: { type: 'string', required: true, max: 200 },
            prompt: { type: 'string', required: true, max: LIMITS.text },
            sessionTarget: { type: 'enum', values: ['current', 'new'] },
          },
        },
      },
    },
  },
  Sources: {
    children: false,
    props: {
      title: { type: 'string', max: 200 },
      items: {
        type: 'array', required: true, max: LIMITS.sourceItems,
        items: {
          type: 'object',
          props: {
            id: { type: 'string', max: 100 },
            title: { type: 'string', required: true, max: 300 },
            url: URL_SPEC,
            source: { type: 'string', max: 200 },
            note: { type: 'string', max: 500 },
          },
        },
      },
    },
  },
  Segmented: {
    children: false,
    props: {
      label: { type: 'string', max: 200 },
      title: { type: 'string', max: 200 },
      bindKey: BIND_KEY,
      defaultValue: { type: 'scalar' },
      options: {
        type: 'array', required: true, max: LIMITS.segmentedOptions,
        items: {
          type: 'object',
          props: {
            value: { type: 'scalar', required: true },
            label: { type: 'string', required: true, max: 200 },
          },
        },
      },
    },
  },
  Calendar: {
    children: false,
    props: {
      title: { type: 'string', max: 300 },
      view: { type: 'enum', values: ['day', 'week', 'agenda'] },
      timeZone: { type: 'string', required: true, max: 100 },
      start: { type: 'string', max: 40 },
      events: {
        type: 'array', required: true, max: LIMITS.calendarEvents,
        items: {
          type: 'object',
          props: {
            id: { type: 'string', required: true, max: 100 },
            title: { type: 'string', required: true, max: 300 },
            start: { type: 'string', required: true, max: 40 },
            end: { type: 'string', required: true, max: 40 },
            group: { type: 'string', max: 100 },
            note: { type: 'string', max: 1000 },
            location: { type: 'string', max: 200 },
          },
        },
      },
    },
  },
  Audio: {
    children: false,
    props: {
      src: { ...URL_SPEC, required: true },
      title: { type: 'string', max: 300 },
      caption: { type: 'string', max: 1000 },
      credit: { type: 'string', max: 300 },
      creditUrl: URL_SPEC,
    },
  },
});

/** Host-only model prompt descriptions for each built-in catalog component. */
const CATALOG_DESCRIPTIONS = /* @__PURE__ */ Object.freeze({
  Card: 'Bordered container with optional title/subtitle/footer; children stack vertically.',
  Stack: 'Lays out children vertically (default) or horizontally.',
  Grid: 'Responsive grid; `columns` is the column count on wide screens (1-6).',
  Tabs: 'Tabbed panels: labels[i] titles children[i].',
  Text: 'Text with a markdown subset (**bold**, *italic*, `code`, [link](https://...), line breaks).',
  Code: 'Monospaced code block.',
  Alert: 'Callout box with a tone.',
  Badge: 'Small inline label.',
  Divider: 'Horizontal rule.',
  Stat: 'KPI tile: label, big value, optional delta with trend.',
  Progress: 'Progress bar; value out of max (default 100). `value` may be a computed reference {"$computed":"id"} instead of a literal number.',
  List: 'Bulleted or numbered list of short markdown-subset strings.',
  Table: 'Data table / data grid. rows[i][j] belongs to columns[j]. Optional local, model-free interactions: sortable (typed: numbers, ISO 8601 dates `YYYY-MM-DD[THH:mm]`, booleans; empty values last), searchable, filterable (per-column contains / min-max range), pageSize, exportable (CSV/Markdown of the filtered rows). columnTypes overrides inferred types. Or use a host-registered dataRef for shared local search/filter/sort/paging.',
  Chart: 'SVG chart. Use dataRef with labelColumn and valueColumns (zero-based) for local linked data; otherwise labels are the x categories (pie: slice names); each series has one value per label.',
  Scatter: 'Scatter plot of real numeric observations: each point has continuous x and y (not category indexes). Use for correlation/distribution between two measures. Points with a null coordinate are hidden and counted. Hover, tap or arrow keys show a point; legend toggles series.',
  Heatmap: 'Matrix heatmap: values[r][c] belongs to yLabels[r] × xLabels[c]. Use null for missing data (drawn hatched, never as 0). scale "diverging" centres on 0 (negative red, positive blue); default "sequential". Optional fixed min/max.',
  CodeDiff: 'Read-only code diff viewer for one or more files: give each file before/after full text (the diff is computed, unchanged runs collapse to expandable context) or a unified diff `patch`. Shows line numbers and +/- counts; large files start collapsed. Content is shown as text, never executed. For displaying changes, not applying them.',
  FileTree: 'Collapsible file/directory tree built from slash-separated paths (a trailing / marks an empty directory), with optional per-entry status (added/modified/deleted/renamed) and short note. Labels only: nothing is read from disk.',
  JsonView: 'Collapsible JSON tree for any JSON value (`data`), with per-node path ($.a[0].b) and copy path / copy value. Use to inspect API responses, configs or tool output.',
  Map: 'Geographic map of real places: markers at WGS84 lat/lon degrees (look the coordinates up; never guess), optional routes as [lat, lon] point lists drawn as straight segments (an itinerary sketch, not road directions; set dashed when illustrative). Pan, zoom, tap a marker for its note. Works offline with a built-in world outline; uses the Host tile basemap when configured. group colours markers and adds a legend.',
  Image: 'One photo or picture from an absolute https URL that you know exists (given by the user, a tool result or a page you read); never invent or guess image URLs. alt describes the picture (shown if it cannot load); credit/creditUrl name the author, source or license. Tap opens a full-size viewer.',
  Gallery: 'Grid of 1–24 photos (same rules as Image) with a full-size viewer: tap a photo, then arrow keys or buttons step through them. Use for destinations, products, comparisons of several pictures.',
  Video: 'One video: a YouTube, Bilibili or Vimeo page link (played in the official embed player after the user presses play) or a direct https .mp4/.webm file. Only links you have actually seen (user, tool result, page); never invent video ids. start skips to a second; poster is an https image. Always shows a link to open the original.',
  Button: 'Button sends prompt on explicit user click: sessionTarget defaults to current; new starts an independent Agent session in the same workspace. Or invokes a host-registered action {actionId,args}. Never invent action ids.',
  Choice: 'Single or multi-choice decision card with 2-8 options. Selection is local; the primary action continues in the current session and an optional secondary action starts a new session. When multiple Choice cards appear in the same UI or turn with compatible sessionTarget, users may pick in any order and one confirmation submits all chosen answers together. Set sessionTarget only for an explicitly chosen fixed destination. Give options stable ids; recommended marks an id without selecting it. Set multiple:true for multi-select (with optional minSelect/maxSelect) and variant:"chips" for compact pills. Every prompt must preserve user constraints and be self-contained for a new session. New-session retries retain the first confirmed task. No registered actions.',
  Form: 'Use localOnly:true for live calculators and filters without submission (omit prompt, submitLabel and sessionTarget). Otherwise submit sends all field values prefixed by prompt. sessionTarget defaults to current; new creates an independent session in the same workspace and submits automatically. For new, prompt must contain complete task context and user constraints; conversation history is not copied. bindKey (on the form or a field) names the value in the computed scope; a field without bindKey binds to its name. A form-level bindKey only applies to a single-field form; give each field its own bindKey otherwise.',
  Timeline: 'Vertical timeline of events/steps in order.',
  Plot: 'Function plot y = f(x) drawn natively. `params` become sliders the user drags; the curves update instantly in the browser (no message to you). Expressions use x, the param names, pi, e, + - * / ^, and functions like sin, cos, exp, ln, sqrt, abs.',
  Math: 'LaTeX math typeset with KaTeX (block by default). Put related equations in one node (e.g. \\begin{aligned}...\\end{aligned}). In JSON, escape each backslash (\\\\frac).',
  Mermaid: 'Diagram from Mermaid source (flowchart, sequenceDiagram, classDiagram, stateDiagram, erDiagram, gantt, timeline, mindmap, pie).',
  Accordion: 'Collapsible sections; items[i] titles children[i] (when children are given) or renders inline items[i].text. Local expand/collapse survives patches and reloads.',
  Steps: 'Step-by-step progress or workflow tracker with per-step status (done/active/pending/error) or zero-based `current` index.',
  KeyValue: 'Compact key-value specification grid (1-3 columns) with optional per-item hint, tone and one-click copy.',
  EmptyState: 'Standardized empty or uninitialized state callout with optional next-step action button.',
  FollowUp: 'Lightweight closing follow-up suggestion chips (1-6 items); clicking a chip sends its prompt immediately.',
  Sources: 'Structured citation list of https web links or plain-text literature/document references (never accesses local files).',
  Segmented: 'Local segmented control (2-12 options) that updates shared state via `bindKey` to drive computed values, Charts or Table filters without calling the model.',
  Calendar: 'Read-only schedule view (day, week or agenda) with explicit IANA timeZone; events are positioned by real duration with overlap splitting and local detail inspection.',
  Audio: 'One audio clip from an absolute https URL you have actually seen (governed by mediaAllowedOrigins); never invent audio URLs.',
});

/**
 * Combined catalog declaration table (`{ description, children, props }`)
 * preserved for 100% backwards compatibility.
 */
export const CATALOG = /* @__PURE__ */ (() => Object.freeze(
  Object.fromEntries(
    Object.entries(CATALOG_SCHEMAS).map(([type, spec]) => [
      type,
      Object.freeze({ description: CATALOG_DESCRIPTIONS[type], ...spec }),
    ]),
  ),
))();

/** Component type names in catalog order. */
export const COMPONENT_TYPES = /* @__PURE__ */ Object.freeze(Object.keys(CATALOG_SCHEMAS));

/** Runtime schema lookup (omits host-only descriptions for built-ins). */
export function componentSchema(type) {
  return Object.hasOwn(CATALOG_SCHEMAS, type) ? CATALOG_SCHEMAS[type] : extensionEntry(type);
}

export function componentEntry(type) {
  return Object.hasOwn(CATALOG, type) ? CATALOG[type] : extensionEntry(type);
}

export function componentTypes() {
  return [...COMPONENT_TYPES, ...extensionTypes()];
}

export function specTypeSummary(s) {
  if (!s) return 'any';
  if (s.label !== undefined) return s.label;
  if (s.type === 'enum') return s.values.join(' | ');
  if (s.type === 'union') return (s.anyOf ?? []).map(specTypeSummary).join(' | ');
  if (s.type === 'object') return `{${formatSpecFields(s.props || {})}}`;
  if (s.type === 'array') {
    if (!s.items) return 'array';
    return s.items.type === 'object' ? `[{${formatSpecFields(s.items.props || {})}}]` : `${specTypeSummary(s.items)}[]`;
  }
  return s.type;
}

function formatSpecFields(specs) {
  return Object.entries(specs)
    .map(([k, s]) => `${k}${s.required ? '' : '?'}: ${specTypeSummary(s)}`)
    .join(', ');
}

export function formatAllowedProps(specs) {
  const keys = Object.keys(specs || {});
  if (keys.length === 0) return 'accepts no props';
  return `{${formatSpecFields(specs)}}`;
}

/**
 * One-line catalog reference for the model (tool description / guidance).
 * @returns {string}
 */
export function catalogReference() {
  const typeName = (s) => (s.label !== undefined ? s.label
    : s.type === 'enum' ? s.values.join('|')
      : s.type === 'union' ? (s.anyOf ?? []).map(typeName).join('|')
        : s.type === 'object' ? `{${fmt(s.props || {})}}`
          : s.type === 'array' ? (s.items ? (s.items.type === 'object' ? `[{${fmt(s.items.props)}}]` : `${typeName(s.items)}[]`) : 'array')
            : s.type);
  const fmt = (specs) => Object.entries(specs).map(([k, s]) => `${k}${s.required ? '' : '?'}: ${typeName(s)}`).join(', ');
  return componentTypes().map((name) => {
    const e = componentEntry(name);
    if (e.propsSchema) return `- ${name} (componentVersion: ${e.version}${e.children ? ', children' : ''}) propsSchema=${JSON.stringify(e.propsSchema)}: ${e.description}${e.actions.length ? `; allowed host actionIds: ${e.actions.join(', ')}` : ''}`;
    return `- ${name}${e.children ? ' (children)' : ''} {${fmt(e.props)}}: ${e.description}`;
  }).join('\n');
}
