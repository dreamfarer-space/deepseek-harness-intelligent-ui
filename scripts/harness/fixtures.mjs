/**
 * Comprehensive frontend showcase & audit fixtures for Stitch Loop.
 *
 * Covers all 39 native catalog components (`src/catalog/catalog.js`),
 * `ui_compose`, declarative `computed` linkage, and sandboxed `Widget`
 * across normal, empty, long-text (CJK + unbreakable Latin), error/loading/locked,
 * and large-data stress states. Zero external API calls.
 */
import { COMPONENT_TYPES, validateTree } from '../../src/catalog/catalog.js'

export const MOCK_MEDIA_ORIGIN = 'https://media.harness.test'
export const MOCK_TILE_URL = 'https://tiles.harness.test/{z}/{x}/{y}.png'

function makeStressTableRows(count = 500) {
  const regions = ['华东', '华南', '华北', '西南', '海外']
  const rows = []
  for (let i = 0; i < count; i++) {
    const month = String((i % 12) + 1).padStart(2, '0')
    const day = String((i % 28) + 1).padStart(2, '0')
    rows.push([
      `SKU-${String(i + 1).padStart(4, '0')}`,
      regions[i % regions.length],
      Number(((i * 37.25) % 9800 + 120).toFixed(2)),
      `2026-${month}-${day}`,
      i % 3 !== 0,
    ])
  }
  return rows
}

function makeStressScatterPoints(count = 2000) {
  const ptsA = []
  const ptsB = []
  for (let i = 0; i < count / 2; i++) {
    const x = Number(((i * 1.37) % 100).toFixed(2))
    const y = Number((Math.sin(i * 0.13) * 40 + 50 + (i % 7)).toFixed(2))
    ptsA.push({ x, y, label: `A-${i}` })
    ptsB.push({ x: Number(((i * 1.91) % 100).toFixed(2)), y: Number((Math.cos(i * 0.11) * 35 + 45).toFixed(2)), label: `B-${i}` })
  }
  return [
    { name: 'Cluster A', points: ptsA },
    { name: 'Cluster B', points: ptsB },
  ]
}

function makeStressHeatmap(size = 60) {
  const xLabels = Array.from({ length: size }, (_, i) => `C${i + 1}`)
  const yLabels = Array.from({ length: size }, (_, i) => `R${i + 1}`)
  const values = Array.from({ length: size }, (_, r) =>
    Array.from({ length: size }, (_, c) => ((r + c) % 17 === 0 ? null : Number((((r - c) / size) * 100).toFixed(1)))),
  )
  return { xLabels, yLabels, values }
}

function makeStressMapMarkers(count = 500) {
  const groups = ['Hub', 'Depot', 'Store', 'Port']
  const markers = []
  for (let i = 0; i < count; i++) {
    const lat = Number((-50 + ((i * 7.31) % 110)).toFixed(4))
    const lon = Number((-165 + ((i * 19.73) % 330)).toFixed(4))
    markers.push({
      id: `m-${i}`,
      lat,
      lon,
      label: `Node ${i + 1}`,
      group: groups[i % groups.length],
      note: `Capacity ${((i * 13) % 900) + 100} units`,
    })
  }
  return markers
}

/**
 * Full fixture list consumed by `audit-frontend.mjs` and `perf-and-streaming.mjs`.
 * Each entry produces a `PortableUiArtifact` compatible with `renderer/renderer.js`.
 */
export function createHarnessFixtures() {
  const stressHeat = makeStressHeatmap(60)
  return [
    {
      id: 'core-layout-text-kpi',
      state: 'normal',
      quick: true,
      covers: ['Card', 'Stack', 'Grid', 'Tabs', 'Text', 'Code', 'Alert', 'Badge', 'Divider', 'Stat', 'Progress', 'List', 'Timeline', 'Button'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-core-layout',
        version: 1,
        title: 'Q1 Operations Overview',
        definition: {
          title: 'Q1 Operations Overview',
          root: 'root',
          components: [
            { id: 'root', type: 'Card', props: { title: 'Operational Dashboard', subtitle: 'All core layout, text & KPI primitives', footer: 'Updated 2026-10-20 · Local-first view' }, children: ['heading', 'badges', 'kpis', 'divider', 'alert', 'progress', 'tabs', 'actions'] },
            { id: 'heading', type: 'Text', props: { text: 'Core **system metrics** with `inline code` and [status link](https://example.com).', variant: 'heading' } },
            { id: 'badges', type: 'Stack', props: { direction: 'horizontal', gap: 8, wrap: true }, children: ['b1', 'b2', 'b3', 'b4'] },
            { id: 'b1', type: 'Badge', props: { text: 'Healthy', tone: 'success' } },
            { id: 'b2', type: 'Badge', props: { text: 'Degraded', tone: 'warning' } },
            { id: 'b3', type: 'Badge', props: { text: 'Alert', tone: 'error' } },
            { id: 'b4', type: 'Badge', props: { text: 'v0.2.17', tone: 'info' } },
            { id: 'kpis', type: 'Grid', props: { columns: 3 }, children: ['s1', 's2', 's3'] },
            { id: 's1', type: 'Stat', props: { label: 'Revenue', value: '¥4.28M', delta: '+14.2%', trend: 'up', hint: 'vs Q4' } },
            { id: 's2', type: 'Stat', props: { label: 'Latency p95', value: '38 ms', delta: '-6 ms', trend: 'down', hint: 'browser exec' } },
            { id: 's3', type: 'Stat', props: { label: 'Active Nodes', value: 128, delta: '0%', trend: 'flat' } },
            { id: 'divider', type: 'Divider', props: {} },
            { id: 'alert', type: 'Alert', props: { title: 'Maintenance Window', text: 'Scheduled offline pack verification at **03:00 UTC**.', tone: 'info' } },
            { id: 'progress', type: 'Progress', props: { label: 'Rollout Completion', value: 78, max: 100, tone: 'success' } },
            { id: 'tabs', type: 'Tabs', props: { labels: ['Checklist', 'Timeline', 'Snippet'] }, children: ['list', 'timeline', 'code'] },
            { id: 'list', type: 'List', props: { ordered: false, items: ['Verify sandbox isolation', 'Check dual-theme contrast', 'Inspect mobile overflow'] } },
            {
              id: 'timeline',
              type: 'Timeline',
              props: {
                items: [
                  { title: 'Schema validated', time: '09:00', text: 'All 39 catalog components checked', tone: 'success' },
                  { title: 'Bundle built', time: '09:05', text: 'Client & portable renderer synced', tone: 'info' },
                  { title: 'Canary warning', time: '09:12', text: 'High p95 on narrow viewport', tone: 'warning' },
                  { title: 'Release ready', time: '09:30', text: 'Zero critical regressions', tone: 'default' },
                ],
              },
            },
            { id: 'code', type: 'Code', props: { language: 'ts', code: 'export function greet(name: string): string {\n  return `Hello, ${name}!`\n}' } },
            { id: 'actions', type: 'Stack', props: { direction: 'horizontal', gap: 8, wrap: true }, children: ['btn1', 'btn2'] },
            { id: 'btn1', type: 'Button', props: { label: 'Drill into Q1 metrics', prompt: 'Show Q1 breakdown', variant: 'primary' } },
            { id: 'btn2', type: 'Button', props: { label: 'Compare with Q4', prompt: 'Compare Q1 vs Q4', variant: 'secondary' } },
          ],
        },
      },
    },
    {
      id: 'data-table-charts',
      state: 'normal',
      quick: true,
      covers: ['Table', 'Chart', 'Scatter', 'Heatmap', 'Plot'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-data-charts',
        version: 1,
        title: 'Data Grid & Charts Showcase',
        definition: {
          title: 'Data Grid & Charts Showcase',
          root: 'stack',
          components: [
            { id: 'stack', type: 'Stack', props: { direction: 'vertical', gap: 12 }, children: ['tbl', 'bar', 'line', 'pie', 'scatter', 'heatmap', 'plot'] },
            {
              id: 'tbl',
              type: 'Table',
              props: {
                caption: 'EV Benchmark Comparison',
                sortable: true,
                searchable: true,
                filterable: true,
                exportable: true,
                pageSize: 4,
                columns: ['Model', 'Range (km)', '0-100 (s)', 'Launch Date', 'AWD'],
                columnTypes: ['text', 'number', 'number', 'date', 'boolean'],
                rows: [
                  ['Model Alpha', 680, 3.8, '2026-01-15', true],
                  ['Model Beta', 750, 4.9, '2026-03-22', false],
                  ['Model Gamma', 610, 3.1, '2026-02-10', true],
                  ['Model Delta', 540, 6.2, '2025-11-08', false],
                  ['Model Epsilon', 820, 2.9, '2026-06-01', true],
                ],
              },
            },
            {
              id: 'bar',
              type: 'Chart',
              props: {
                kind: 'bar',
                title: 'Quarterly Channel Revenue',
                unit: 'M',
                exportable: true,
                labels: ['Q1', 'Q2', 'Q3', 'Q4'],
                series: [
                  { name: 'Online', values: [120, 135, 150, 170] },
                  { name: 'Offline', values: [90, 95, 88, 100] },
                ],
              },
            },
            {
              id: 'line',
              type: 'Chart',
              props: {
                kind: 'area',
                title: 'Cumulative Users',
                stacked: true,
                labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'],
                series: [
                  { name: 'Web', values: [12, 18, 25, 31, 40, 48] },
                  { name: 'Desktop', values: [8, 11, 15, 22, 29, 35] },
                ],
              },
            },
            {
              id: 'pie',
              type: 'Chart',
              props: {
                kind: 'pie',
                title: 'Traffic Share',
                unit: '%',
                labels: ['Web', 'Desktop', 'Remote', 'Portable'],
                series: [{ name: 'Share', values: [48, 27, 15, 10] }],
              },
            },
            {
              id: 'scatter',
              type: 'Scatter',
              props: {
                title: 'Latency vs Throughput',
                xLabel: 'Throughput',
                yLabel: 'Latency',
                xUnit: 'rps',
                yUnit: 'ms',
                series: [
                  { name: 'v1', points: [{ x: 100, y: 42, label: 'low' }, { x: 250, y: 55, label: 'mid' }, { x: 400, y: 92, label: 'high' }, { x: null, y: 30 }] },
                  { name: 'v2', points: [{ x: 120, y: 24, label: 'low-v2' }, { x: 280, y: 31, label: 'mid-v2' }, { x: 450, y: 49, label: 'high-v2' }] },
                ],
              },
            },
            {
              id: 'heatmap',
              type: 'Heatmap',
              props: {
                title: 'Correlation Matrix',
                scale: 'diverging',
                showValues: true,
                xLabels: ['CPU', 'Mem', 'IO', 'Net'],
                yLabels: ['Latency', 'Errors', 'FPS'],
                values: [
                  [0.82, 0.41, null, 0.55],
                  [0.35, -0.15, 0.62, 0.0],
                  [-0.78, -0.44, -0.21, -0.33],
                ],
              },
            },
            {
              id: 'plot',
              type: 'Plot',
              props: {
                title: 'Damped Oscillation',
                xMin: 0,
                xMax: 12,
                xLabel: 't (s)',
                yLabel: 'y(t)',
                functions: [{ expr: 'A * exp(-k * x) * cos(w * x)', label: 'Displacement' }],
                params: [
                  { name: 'A', label: 'Amplitude', min: 0.5, max: 3, step: 0.1, value: 1.5 },
                  { name: 'k', label: 'Damping', min: 0.05, max: 1, step: 0.05, value: 0.25 },
                  { name: 'w', label: 'Frequency', min: 1, max: 6, step: 0.2, value: 3 },
                ],
              },
            },
          ],
        },
      },
    },
    {
      id: 'code-tree-json-choice-form',
      state: 'normal',
      quick: true,
      covers: ['CodeDiff', 'FileTree', 'JsonView', 'Choice', 'Form'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-code-forms',
        version: 1,
        title: 'Code Review & Interaction Controls',
        definition: {
          title: 'Code Review & Interaction Controls',
          root: 'stack',
          components: [
            { id: 'stack', type: 'Stack', props: { direction: 'vertical', gap: 12 }, children: ['diff', 'tree', 'json', 'choice', 'form'] },
            {
              id: 'diff',
              type: 'CodeDiff',
              props: {
                title: 'PR #42 Diff',
                files: [
                  {
                    path: 'src/config.js',
                    before: 'const timeout = 1000;\nconst retries = 1;\nexport { timeout, retries };\n',
                    after: 'const timeout = 5000;\nconst retries = 3;\nconst backoff = true;\nexport { timeout, retries, backoff };\n',
                  },
                ],
              },
            },
            {
              id: 'tree',
              type: 'FileTree',
              props: {
                title: 'Changed Files',
                expandDepth: 3,
                entries: [
                  { path: 'src/config.js', status: 'modified', note: '+2 -1' },
                  { path: 'src/redact.js', status: 'added', note: 'shared scrubber' },
                  { path: 'docs/legacy.md', status: 'deleted' },
                  { path: 'scripts/harness/', note: 'empty dir marker' },
                ],
              },
            },
            {
              id: 'json',
              type: 'JsonView',
              props: {
                title: 'Policy Snapshot',
                expandDepth: 2,
                data: { allowNetwork: false, maxWidgetHeight: 2400, origins: ['https://esm.sh'], nested: { ok: true, count: 3, empty: null } },
              },
            },
            {
              id: 'choice',
              type: 'Choice',
              props: {
                question: 'Choose the next rollout strategy',
                recommended: 'canary',
                options: [
                  { id: 'canary', label: 'Canary 10%', description: 'Monitor metrics for 24h before full rollout', prompt: 'Proceed with 10% canary rollout discussion only.' },
                  { id: 'staged', label: 'Staged by OS', description: 'Ship Linux first, then macOS and Windows', prompt: 'Discuss staged OS rollout.' },
                ],
              },
            },
            {
              id: 'form',
              type: 'Form',
              props: {
                title: 'Release Parameters',
                submitLabel: 'Apply forecast',
                prompt: 'Evaluate forecast parameters',
                fields: [
                  { name: 'region', label: 'Region', type: 'select', options: ['APAC', 'EMEA', 'NA'], default: 'APAC', required: true },
                  { name: 'quarters', label: 'Quarters', type: 'number', min: 1, max: 8, default: 4 },
                  { name: 'confidence', label: 'Confidence', type: 'range', min: 50, max: 99, step: 1, default: 90 },
                  { name: 'releaseDate', label: 'Target Date', type: 'date', default: '2026-11-01' },
                  { name: 'notify', label: 'Send digest email', type: 'checkbox', default: true },
                  { name: 'notes', label: 'Notes', type: 'textarea', placeholder: 'Add context...' },
                ],
              },
            },
          ],
        },
      },
    },
    {
      id: 'geo-media-math-mermaid',
      state: 'normal',
      quick: true,
      covers: ['Map', 'Image', 'Gallery', 'Video', 'Math', 'Mermaid'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-geo-media',
        version: 1,
        title: 'Geo, Media & Embedded Libraries',
        policy: {
          cdn: ['https://cdn.jsdelivr.net'],
          allowNetwork: false,
          maxHeight: 2400,
          sendPromptMaxChars: 4000,
          openLinkOrigins: [],
          mapTiles: null,
          allowMedia: true,
          mediaOrigins: [],
        },
        definition: {
          title: 'Geo, Media & Embedded Libraries',
          root: 'stack',
          components: [
            { id: 'stack', type: 'Stack', props: { direction: 'vertical', gap: 12 }, children: ['map', 'img', 'gallery', 'video', 'math', 'mermaid'] },
            {
              id: 'map',
              type: 'Map',
              props: {
                title: 'Kyoto Itinerary Sketch',
                basemap: 'outline',
                markers: [
                  { id: 'kyoto', lat: 34.9858, lon: 135.7588, label: 'Kyoto Station', group: 'Transit', note: 'Start at 08:30' },
                  { id: 'fushimi', lat: 34.9671, lon: 135.7727, label: 'Fushimi Inari', group: 'Shrine', note: 'Arrive early' },
                  { id: 'kiyomizu', lat: 34.9949, lon: 135.7850, label: 'Kiyomizu-dera', group: 'Temple', note: 'Afternoon walk' },
                ],
                routes: [
                  { label: 'Itinerary sketch', dashed: true, points: [[34.9858, 135.7588], [34.9671, 135.7727], [34.9949, 135.7850]] },
                ],
              },
            },
            {
              id: 'img',
              type: 'Image',
              props: {
                src: `${MOCK_MEDIA_ORIGIN}/photo-1.png`,
                alt: 'Kyoto Torii Gates at Sunrise',
                caption: 'Fushimi Inari Taisha pathway',
                credit: 'Harness Mock Studio',
                creditUrl: 'https://example.com/credit',
                height: 180,
                fit: 'cover',
              },
            },
            {
              id: 'gallery',
              type: 'Gallery',
              props: {
                title: 'Destination Gallery',
                columns: 2,
                images: [
                  { src: `${MOCK_MEDIA_ORIGIN}/gallery-1.png`, alt: 'Bamboo Grove', caption: 'Arashiyama' },
                  { src: `${MOCK_MEDIA_ORIGIN}/gallery-2.png`, alt: 'Kinkaku-ji Pavilion', caption: 'Golden Pavilion' },
                ],
              },
            },
            {
              id: 'video',
              type: 'Video',
              props: {
                src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
                title: 'Architecture Walkthrough',
                poster: `${MOCK_MEDIA_ORIGIN}/poster.png`,
                caption: 'Facade loads player only on click',
                credit: 'Mock Channel',
                aspectRatio: '16:9',
              },
            },
            {
              id: 'math',
              type: 'Math',
              props: { tex: 'e^{i\\pi} + 1 = 0', display: true },
            },
            {
              id: 'mermaid',
              type: 'Mermaid',
              props: { code: 'flowchart LR\n  A[Prompt] --> B[Validate] --> C[Render]' },
            },
          ],
        },
      },
    },
    {
      id: 'workflow-schedule-audio',
      state: 'normal',
      quick: true,
      covers: ['Accordion', 'Steps', 'KeyValue', 'EmptyState', 'FollowUp', 'Sources', 'Segmented', 'Calendar', 'Audio'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-workflow-schedule',
        version: 1,
        title: 'Workflow, Schedule, Citations & Audio',
        policy: {
          cdn: [],
          allowNetwork: false,
          maxHeight: 2400,
          sendPromptMaxChars: 4000,
          openLinkOrigins: [],
          mapTiles: null,
          allowMedia: true,
          mediaOrigins: [],
        },
        definition: {
          title: 'Workflow, Schedule, Citations & Audio',
          root: 'stack',
          components: [
            { id: 'stack', type: 'Stack', props: { direction: 'vertical', gap: 12 }, children: ['seg', 'steps', 'kv', 'acc', 'cal', 'audio', 'sources', 'empty', 'followup'] },
            {
              id: 'seg',
              type: 'Segmented',
              props: {
                label: 'Release Channel',
                bindKey: 'channel',
                defaultValue: 'stable',
                options: [
                  { value: 'stable', label: 'Stable' },
                  { value: 'canary', label: 'Canary' },
                  { value: 'offline', label: 'Offline' },
                ],
              },
            },
            {
              id: 'steps',
              type: 'Steps',
              props: {
                title: 'Rollout Checklist',
                items: [
                  { id: 's1', title: 'Build bundles', description: 'Sync client.js & renderer.js', status: 'done' },
                  { id: 's2', title: 'Run Stitch Loop audit', description: 'Verify visual, a11y & perf', status: 'active' },
                  { id: 's3', title: 'Publish release', description: 'Tag & verify OIDC provenance', status: 'pending' },
                ],
              },
            },
            {
              id: 'kv',
              type: 'KeyValue',
              props: {
                title: 'Build Metadata',
                columns: 2,
                items: [
                  { key: 'Version', value: '0.2.17', tone: 'info', copyable: true },
                  { key: 'Node Floor', value: '>=22.13.0', hint: 'DSH 0.2.2+ requires 24.9+' },
                  { key: 'Sandbox Checks', value: '39/39', tone: 'success' },
                  { key: 'Offline Bundle', value: true },
                ],
              },
            },
            {
              id: 'acc',
              type: 'Accordion',
              props: {
                title: 'Release Notes',
                multiple: true,
                items: [
                  { id: 'a1', title: 'Lenient validation mode', badge: 'v0.2.17', tone: 'info', defaultOpen: true, text: 'Automatically normalizes recoverable model schema mistakes with warnings.' },
                  { id: 'a2', title: 'New workflow & media components', badge: '9 new', text: 'Adds Accordion, Steps, KeyValue, EmptyState, FollowUp, Sources, Segmented, Calendar and Audio.' },
                ],
              },
            },
            {
              id: 'cal',
              type: 'Calendar',
              props: {
                title: 'Sprint Schedule',
                view: 'agenda',
                timeZone: 'Asia/Shanghai',
                start: '2026-10-20',
                events: [
                  { id: 'e1', title: 'Design System Review', start: '2026-10-20T09:30:00+08:00', end: '2026-10-20T10:30:00+08:00', group: 'Review', location: 'Room A' },
                  { id: 'e2', title: 'Canary Cutover', start: '2026-10-20T14:00:00+08:00', end: '2026-10-20T15:30:00+08:00', group: 'Release', note: 'Monitor CLS & INP' },
                ],
              },
            },
            {
              id: 'audio',
              type: 'Audio',
              props: {
                src: `${MOCK_MEDIA_ORIGIN}/briefing.wav`,
                title: 'Release Briefing Audio',
                caption: 'Synthetic offline WAV fixture (no network)',
                credit: 'Harness Audio Mock',
              },
            },
            {
              id: 'sources',
              type: 'Sources',
              props: {
                title: 'References',
                items: [
                  { id: 'src1', title: 'DeepSeek Harness Intelligent UI', url: 'https://example.com/dsh-ui', source: 'Docs', note: 'Core architecture guide' },
                  { id: 'src2', title: 'CSP Sandbox Audit Report', source: 'Internal Spec', note: '39/39 browser boundary checks' },
                ],
              },
            },
            {
              id: 'empty',
              type: 'EmptyState',
              props: {
                title: 'No Pending Alerts',
                description: 'All Stitch Loop guardrails are currently green.',
                tone: 'success',
                actionLabel: 'Run Deep Audit',
                prompt: 'Run a full deep audit summary.',
              },
            },
            {
              id: 'followup',
              type: 'FollowUp',
              props: {
                title: 'Next Steps',
                items: [
                  { id: 'f1', label: 'Inspect token parity', prompt: 'Show token parity findings' },
                  { id: 'f2', label: 'Check mobile touch targets', prompt: 'List touch targets under 44px' },
                ],
              },
            },
          ],
        },
      },
    },
    {
      id: 'computed-compose-widget',
      state: 'normal',
      quick: true,
      covers: ['ui_compose', 'computed', 'Widget'],
      artifact: {
        kind: 'composition',
        uiId: 'fx-compose-computed',
        version: 1,
        title: 'Interactive Cost & Simulation Walkthrough',
        definition: {
          title: 'Interactive Cost & Simulation Walkthrough',
          blocks: [
            { id: 'intro', type: 'markdown', text: '## Interactive Estimator\n\nAdjust the slider below to recalculate cost and filter options **locally**.' },
            {
              id: 'calc',
              type: 'catalog',
              title: 'Estimator Controls',
              root: 'box',
              computed: [
                { id: 'monthly', expr: 'seats * unitPrice', format: { style: 'currency', currency: 'USD' } },
                { id: 'annual', expr: 'monthly * 12 * 0.85', format: { style: 'currency', currency: 'USD' } },
                { id: 'utilization', expr: 'min(100, seats * 4)' },
              ],
              components: [
                { id: 'box', type: 'Stack', props: { direction: 'vertical', gap: 10 }, children: ['ctrl', 'kpi', 'prog', 'chart'] },
                {
                  id: 'ctrl',
                  type: 'Form',
                  props: {
                    fields: [
                      { name: 'seats', label: 'Team Seats', type: 'range', min: 1, max: 30, step: 1, default: 10, bindKey: 'seats' },
                      { name: 'unitPrice', label: 'Price per Seat ($)', type: 'number', min: 5, max: 200, default: 25, bindKey: 'unitPrice' },
                    ],
                  },
                },
                { id: 'kpi', type: 'Stat', props: { label: 'Annual (15% off)', value: '{{annual}}', hint: 'Monthly: {{monthly}}' } },
                { id: 'prog', type: 'Progress', props: { label: 'Tier Utilization', value: { $computed: 'utilization' }, max: 100 } },
                { id: 'chart', type: 'Chart', props: { kind: 'bar', title: 'Cost Projection', labels: ['Monthly', 'Annual'], series: [{ name: 'USD', values: [{ $computed: 'monthly' }, { $computed: 'annual' }] }] } },
              ],
            },
            { id: 'mid', type: 'markdown', text: 'Below is a live sandboxed widget embedded in the same composition.' },
            {
              id: 'sim',
              type: 'widget',
              title: 'Live Canvas Pulse',
              initialHeight: 140,
              css: '.box{display:flex;align-items:center;justify-content:space-between;gap:12px} canvas{border:1px solid var(--ui-border);border-radius:6px}',
              html: '<div class="box"><canvas id="c" width="220" height="80"></canvas><button id="bump" class="primary">Pulse</button></div>',
              jsFunctions: 'function drawPulse(v){ const c=document.getElementById("c"); if(!c) return; const ctx=c.getContext("2d"); ctx.clearRect(0,0,220,80); ctx.fillStyle=UI.color("accent","#4176e6"); ctx.fillRect(10, 20, Math.min(200, 40 + v*20), 40); }',
              jsExpressions: ['let n=1; drawPulse(n); document.getElementById("bump")?.addEventListener("click",()=>{ n=(n%6)+1; drawPulse(n); });'],
            },
          ],
        },
      },
    },
    {
      id: 'state-empty',
      state: 'empty',
      quick: false,
      covers: ['Table', 'Chart', 'Scatter', 'Heatmap', 'FileTree', 'CodeDiff', 'List'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-empty',
        version: 1,
        title: 'Empty States',
        definition: {
          title: 'Empty States',
          root: 's',
          components: [
            { id: 's', type: 'Stack', props: { gap: 10 }, children: ['t', 'c', 'sc', 'hm', 'ft', 'cd', 'ls'] },
            { id: 't', type: 'Table', props: { columns: ['Name', 'Value'], rows: [], searchable: true } },
            { id: 'c', type: 'Chart', props: { kind: 'bar', labels: [], series: [] } },
            { id: 'sc', type: 'Scatter', props: { series: [{ name: 'Empty', points: [] }] } },
            { id: 'hm', type: 'Heatmap', props: { xLabels: [], yLabels: [], values: [] } },
            { id: 'ft', type: 'FileTree', props: { entries: [] } },
            { id: 'cd', type: 'CodeDiff', props: { files: [{ path: 'same.txt', before: 'unchanged\n', after: 'unchanged\n' }] } },
            { id: 'ls', type: 'List', props: { items: [] } },
          ],
        },
      },
    },
    {
      id: 'state-long-text',
      state: 'long-text',
      quick: true,
      covers: ['Card', 'Stat', 'Table', 'Chart', 'Tabs', 'Choice', 'Form', 'Timeline', 'Badge', 'CodeDiff', 'FileTree', 'JsonView', 'Map'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-long-text',
        version: 1,
        title: '极端超长中英文文案与无空格长词压力测试',
        definition: {
          title: '极端超长中英文文案与无空格长词压力测试',
          root: 'root',
          components: [
            {
              id: 'root',
              type: 'Card',
              props: {
                title: '这是一个非常长非常长非常长用于在窄屏360像素环境下检验标题折行和溢出行为的中文标题SupercalifragilisticexpialidociousTokenWithoutAnySpacesAtAll',
                subtitle: 'https://very-long-subdomain.example.com/a/very/deep/path/without/spaces/segment_0123456789_abcdefghijklmnopqrstuvwxyz_9876543210',
              },
              children: ['stat', 'badge', 'tabs', 'chart', 'table', 'choice', 'json'],
            },
            { id: 'stat', type: 'Stat', props: { label: '超长指标名称用于检测卡片内布局是否溢出容器边界', value: '¥999,999,999,999.99', delta: '+12345.67%同比大幅度增长', trend: 'up' } },
            { id: 'badge', type: 'Badge', props: { text: 'SuperLongUnbreakableStatusBadgeIdentifierWithoutSpaces2026', tone: 'warning' } },
            { id: 'tabs', type: 'Tabs', props: { labels: ['第一个非常长的标签页名称', '第二个超长标签页名称用于测试横向滚动', 'ThirdSuperLongTabLabelWithoutBreaks', '第四个标签页'] }, children: ['t1', 't2', 't3', 't4'] },
            { id: 't1', type: 'Text', props: { text: '超长无空格URL测试：https://example.com/supercalifragilisticexpialidocious_unbreakable_identifier_for_overflow_testing_20261212 以及连续中文段落确保在三百六十像素手机宽度下自动折行而不产生水平滚动条。' } },
            { id: 't2', type: 'Text', props: { text: 'Tab 2 content' } },
            { id: 't3', type: 'Text', props: { text: 'Tab 3 content' } },
            { id: 't4', type: 'Text', props: { text: 'Tab 4 content' } },
            {
              id: 'chart',
              type: 'Chart',
              props: {
                kind: 'bar',
                title: '超长分类标签柱状图测试',
                labels: ['第一季度线上华东区域', '第二季度线上华南区域', '第三季度线下华北区域', '第四季度海外直营渠道', '年度汇总特别促销阶段'],
                series: [{ name: '总营业额（人民币万元）', values: [1280, 1540, 1390, 2120, 3450] }],
              },
            },
            {
              id: 'table',
              type: 'Table',
              props: {
                sortable: true,
                columns: ['超长标识列名称', '无空格超长令牌字段', '数值'],
                rows: [
                  ['中文超长单元格内容测试自动折行表现', 'unbreakable_token_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 1024],
                ],
              },
            },
            {
              id: 'choice',
              type: 'Choice',
              props: {
                question: '在极窄屏幕下验证超长选项描述与按钮换行是否造成水平溢出？',
                options: [
                  { id: 'o1', label: '方案一：超长标题SupercalifragilisticexpialidociousOptionLabel', description: '详细描述包含无空格链接 https://example.com/extremely_long_unbreakable_url_path_segment_1234567890', prompt: 'Option 1' },
                  { id: 'o2', label: '方案二：保持最小改动', description: '简短说明', prompt: 'Option 2' },
                ],
              },
            },
            {
              id: 'json',
              type: 'JsonView',
              props: { data: { longValue: 'unbreakable_json_value_'.repeat(6), nested: { description: '中文长字符串检验 JSON 树折行' } } },
            },
          ],
        },
      },
    },
    {
      id: 'state-error-blocked-locked',
      state: 'error-locked',
      quick: false,
      covers: ['Image', 'Video', 'Form', 'Choice'],
      seedStorage: {
        'diui:v2:ui:_:fx-error-locked': {
          t: Date.now(),
          v: {
            'lockedForm:submitted': true,
            'lockedChoice:picked': 'a',
            'lockedChoice:done': 'current',
          },
        },
      },
      artifact: {
        kind: 'declarative',
        uiId: 'fx-error-locked',
        version: 1,
        title: 'Error, Blocked Media & Locked Form/Choice States',
        policy: {
          cdn: [],
          allowNetwork: false,
          maxHeight: 2400,
          sendPromptMaxChars: 4000,
          openLinkOrigins: [],
          mapTiles: null,
          allowMedia: true,
          mediaOrigins: ['https://allowed-only.harness.test'],
        },
        definition: {
          title: 'Error, Blocked Media & Locked States',
          root: 's',
          components: [
            { id: 's', type: 'Stack', props: { gap: 10 }, children: ['blockedImg', 'failedImg', 'blockedVideo', 'lockedForm', 'lockedChoice'] },
            { id: 'blockedImg', type: 'Image', props: { src: `${MOCK_MEDIA_ORIGIN}/blocked.png`, alt: 'Blocked origin image' } },
            { id: 'failedImg', type: 'Image', props: { src: 'https://allowed-only.harness.test/missing-404.png', alt: 'Missing 404 photo' } },
            { id: 'blockedVideo', type: 'Video', props: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Blocked Video' } },
            {
              id: 'lockedForm',
              type: 'Form',
              props: {
                title: 'Submitted Form (Locked)',
                fields: [{ name: 'name', label: 'Name', type: 'text', default: 'Alice' }],
              },
            },
            {
              id: 'lockedChoice',
              type: 'Choice',
              props: {
                question: 'Completed Choice (Locked)',
                options: [
                  { id: 'a', label: 'Selected Option', prompt: 'A' },
                  { id: 'b', label: 'Unselected Option', prompt: 'B' },
                ],
              },
            },
          ],
        },
      },
    },
    {
      id: 'state-invalid-definition',
      state: 'error',
      quick: false,
      expectInvalid: true,
      covers: ['error-boundary'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-invalid',
        version: 1,
        title: 'Invalid Schema Fallback',
        definition: { root: 'missing_root', components: [] },
      },
    },
    {
      id: 'stress-large-data',
      state: 'stress',
      quick: false,
      covers: ['Table', 'Scatter', 'Heatmap', 'Map'],
      artifact: {
        kind: 'declarative',
        uiId: 'fx-stress',
        version: 1,
        title: 'Large Data Stress (500 rows, 2000 pts, 60x60 heatmap, 500 markers)',
        definition: {
          title: 'Large Data Stress',
          root: 's',
          components: [
            { id: 's', type: 'Stack', props: { gap: 12 }, children: ['tbl', 'sc', 'hm', 'mp'] },
            {
              id: 'tbl',
              type: 'Table',
              props: {
                caption: '500-Row Stress Table',
                sortable: true,
                searchable: true,
                filterable: true,
                exportable: true,
                pageSize: 25,
                columns: ['SKU', 'Region', 'Revenue', 'Date', 'Active'],
                columnTypes: ['text', 'text', 'number', 'date', 'boolean'],
                rows: makeStressTableRows(500),
              },
            },
            {
              id: 'sc',
              type: 'Scatter',
              props: {
                title: '2,000-Point Scatter',
                xLabel: 'X',
                yLabel: 'Y',
                series: makeStressScatterPoints(2000),
              },
            },
            {
              id: 'hm',
              type: 'Heatmap',
              props: {
                title: '60x60 Heatmap',
                scale: 'diverging',
                showValues: false,
                xLabels: stressHeat.xLabels,
                yLabels: stressHeat.yLabels,
                values: stressHeat.values,
              },
            },
            {
              id: 'mp',
              type: 'Map',
              props: {
                title: '500-Marker Map',
                basemap: 'outline',
                markers: makeStressMapMarkers(500),
              },
            },
          ],
        },
      },
    },
  ]
}

/** Validate that every non-error declarative fixture passes `validateTree` and all CATALOG types are covered. */
export function verifyFixtureCoverage(fixtures = createHarnessFixtures()) {
  const coveredTypes = new Set()
  const errors = []
  for (const fx of fixtures) {
    if (fx.expectInvalid) continue
    if (fx.artifact.kind === 'declarative') {
      const check = validateTree(fx.artifact.definition)
      if (!check.ok) errors.push(`${fx.id}: ${check.errors.join('; ')}`)
      for (const c of fx.artifact.definition.components ?? []) coveredTypes.add(c.type)
    } else if (fx.artifact.kind === 'composition') {
      for (const b of fx.artifact.definition.blocks ?? []) {
        if (b.type === 'catalog') {
          for (const c of b.components ?? []) coveredTypes.add(c.type)
        }
      }
    }
  }
  const missingCatalogTypes = COMPONENT_TYPES.filter(t => !coveredTypes.has(t))
  return {
    totalCatalogTypes: COMPONENT_TYPES.length,
    coveredCatalogTypes: COMPONENT_TYPES.length - missingCatalogTypes.length,
    missingCatalogTypes,
    validationErrors: errors,
    ok: missingCatalogTypes.length === 0 && errors.length === 0,
  }
}
