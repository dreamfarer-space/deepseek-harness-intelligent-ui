/**
 * Pure declarative catalog node dispatcher and built-in component renderer
 * registry.
 *
 * Host-stateful / bridge-coupled interactive components live in
 * `./host-components.tsx`; shared `UiNode` / `RenderEnv` contracts live in
 * `./types.ts` (re-exported here for backwards compatibility).
 */
import { memo, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { componentSchema } from '../../src/catalog/schema.js'
import { validateProps, validateComponentVersion } from '../../src/catalog/validator.js'
import { resolveComputedProps } from '../../src/catalog/computed.js'
import { subscribeCatalog } from '../../src/catalog/extensions.js'
import { ExtensionBoundary, ExtensionSurface, extensionRenderer } from './extensions.tsx'
import { BlueprintSlot } from '../blueprint.tsx'
import type { ChoiceProps } from './choice-group.tsx'
import { Chart, type ChartProps } from './Chart.tsx'
import { Inline } from './inline.tsx'
import { LibFrame } from './LibFrame.tsx'
import { Plot, type PlotProps } from './Plot.tsx'
import { CodeDiff, FileTree, JsonView } from './CodeView.tsx'
import { Heatmap, Scatter, type HeatmapProps, type ScatterProps } from './Scatter.tsx'
import { GeoMap, type GeoMapProps } from './GeoMap.tsx'
import { Gallery, PhotoImage, type Photo } from './Photo.tsx'
import { Video, type VideoProps } from './Video.tsx'
import { Audio, type AudioProps } from './Audio.tsx'
import { Calendar, type CalendarProps } from './Calendar.tsx'
import { Accordion, EmptyState, KeyValue, Segmented, Sources, Steps } from './Structure.tsx'
import { ExportButtons, Table, type Cell } from './Table.tsx'
import { ActionButton, BoundData, Choice, ControlledButton, FollowUpCard, Form, Tabs } from './host-components.tsx'
import type { RenderEnv, UiNode } from './types.ts'

export { compareCells } from './Table.tsx'
export type { RenderEnv, UiNode } from './types.ts'

type BuiltinRenderer = (p: Record<string, any>, env: RenderEnv, children: ReactNode[], node: UiNode) => ReactNode

function alignOf(a: unknown): string | undefined {
  return a === 'start' ? 'flex-start' : a === 'end' ? 'flex-end' : typeof a === 'string' ? a : undefined
}

/** Declarative registry mapping each built-in catalog type to its renderer. */
export const BUILTIN_RENDERERS: Readonly<Record<string, BuiltinRenderer>> = Object.freeze({
  Card: (p, _env, children) => (
    <section className="diui-card">
      {(p.title || p.subtitle) && (
        <header className="diui-card-head">
          {p.title && <h3 className="diui-card-title">{p.title}</h3>}
          {p.subtitle && <p className="diui-card-subtitle">{p.subtitle}</p>}
        </header>
      )}
      <div className="diui-stack" style={{ gap: 12 }}>{children}</div>
      {p.footer && <footer className="diui-card-foot"><Inline text={p.footer} /></footer>}
    </section>
  ),
  Stack: (p, _env, children) => (
    <div
      className="diui-stack"
      data-direction={p.direction ?? 'vertical'}
      style={{ gap: p.gap ?? 12, flexWrap: p.wrap ? 'wrap' : undefined, alignItems: alignOf(p.align) }}
    >
      {children}
    </div>
  ),
  Grid: (p, _env, children) => {
    const gap = typeof p.gap === 'number' && Number.isFinite(p.gap) && p.gap >= 0 && p.gap <= 64 ? p.gap : undefined
    return <div className="diui-grid" style={{ ['--diui-cols' as string]: Math.round(p.columns), ...(gap !== undefined ? { gap } : {}) }}>{children}</div>
  },
  Tabs: (p, env, children, node) => <Tabs labels={p.labels} env={env} nodeId={node.id} childIds={node.children}>{children}</Tabs>,
  Text: (p) => {
    const Tag = p.variant === 'title' ? 'h2' : p.variant === 'heading' ? 'h4' : 'p'
    return <Tag className="diui-text" data-variant={p.variant ?? 'body'} data-tone={p.tone ?? 'default'}><Inline text={p.text} /></Tag>
  },
  Code: (p) => <pre className="diui-code" data-language={p.language}><code>{p.code}</code></pre>,
  Alert: (p) => (
    <div className="diui-alert" data-tone={p.tone ?? 'info'} role="note">
      {p.title && <strong className="diui-alert-title">{p.title}</strong>}
      <div><Inline text={p.text} /></div>
    </div>
  ),
  Badge: (p) => <span className="diui-badge" data-tone={p.tone ?? 'default'}>{p.text}</span>,
  Divider: () => <hr className="diui-divider" />,
  Stat: (p) => (
    <div className="diui-stat">
      <div className="diui-stat-label">{p.label}</div>
      <div className="diui-stat-value">{String(p.value ?? '')}</div>
      {p.delta && <div className="diui-stat-delta" data-trend={p.trend ?? 'flat'}>{p.trend === 'up' ? '▲ ' : p.trend === 'down' ? '▼ ' : ''}{p.delta}</div>}
      {p.hint && <div className="diui-stat-hint">{p.hint}</div>}
    </div>
  ),
  Progress: (p) => {
    const max = p.max && p.max > 0 ? p.max : 100
    // A computed value can be missing (formula error): fall back to 0, never NaN.
    const value = typeof p.value === 'number' && Number.isFinite(p.value) ? p.value : 0
    const pct = Math.max(0, Math.min(100, (value / max) * 100))
    return (
      <div className="diui-progress" data-tone={p.tone ?? 'default'} data-value={value}>
        {p.label && <div className="diui-progress-label"><span>{p.label}</span><span>{Math.round(pct)}%</span></div>}
        <div className="diui-progress-track" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
          <div className="diui-progress-bar" style={{ width: `${pct}%` }} />
        </div>
      </div>
    )
  },
  List: (p) => {
    const Tag = p.ordered ? 'ol' : 'ul'
    return <Tag className="diui-list">{(p.items as string[]).map((it, i) => <li key={i}><Inline text={it} /></li>)}</Tag>
  },
  Table: (p, env, _children, node) => (
    p.dataRef
      ? <BoundData kind="Table" props={p} env={env} nodeId={node.id} />
      : <Table columns={p.columns} rows={p.rows} caption={p.caption} sortable={p.sortable} columnTypes={p.columnTypes}
          searchable={p.searchable} filterable={p.filterable} pageSize={p.pageSize} exportable={p.exportable}
          filterField={p.filterField} filterValue={p.filterValue} t={env.t} callId={env.callId} sessionId={env.sessionId} nodeId={node.id} />
  ),
  Chart: (p, env, _children, node) => {
    if (p.dataRef) return <BoundData kind="Chart" props={p} env={env} nodeId={node.id} />
    // A computed series value resolves to a number; a formula that failed
    // leaves the slot empty instead of inventing a data point.
    const series = Array.isArray(p.series) ? p.series as ChartProps['series'] : []
    const labels = Array.isArray(p.labels) ? p.labels as Cell[] : []
    return (
      <div className="diui-chart-block">
        <Chart {...(p as ChartProps)} labels={labels} series={series} emptyText={env.t('chart.empty')} />
        {p.exportable && <ExportButtons columns={['', ...series.map(x => x.name)]} name={p.title}
          rows={labels.map((l, i) => [l, ...series.map(x => x.values[i] ?? null)])} t={env.t} />}
      </div>
    )
  },
  Scatter: (p, env) => <Scatter {...(p as ScatterProps)} emptyText={env.t('chart.empty')} missingText={count => env.t('chart.missingPoints', { count })} />,
  Heatmap: (p, env) => <Heatmap {...(p as HeatmapProps)} emptyText={env.t('chart.empty')} noDataText={env.t('chart.noData')} />,
  CodeDiff: (p, env, _children, node) => <CodeDiff files={p.files} title={p.title} context={p.context} t={env.t} callId={env.callId} sessionId={env.sessionId} nodeId={node.id} />,
  FileTree: (p, env, _children, node) => <FileTree entries={p.entries} title={p.title} expandDepth={p.expandDepth} t={env.t} callId={env.callId} sessionId={env.sessionId} nodeId={node.id} />,
  JsonView: (p, env, _children, node) => <JsonView data={p.data} title={p.title} expandDepth={p.expandDepth} t={env.t} callId={env.callId} sessionId={env.sessionId} nodeId={node.id} />,
  Map: (p, env, _children, node) => <GeoMap {...(p as Omit<GeoMapProps, 'tiles' | 'nodeId' | 't'>)} tiles={env.policy.mapTiles} callId={env.callId} sessionId={env.sessionId} nodeId={node.id} t={env.t} />,
  Image: (p, env) => <PhotoImage {...(p as Photo & { height?: number; fit?: 'cover' | 'contain' })} policy={env.policy} t={env.t} />,
  Gallery: (p, env) => <Gallery images={p.images as Photo[]} title={p.title} columns={p.columns} policy={env.policy} t={env.t} />,
  Video: (p, env) => <Video key={p.src} {...(p as VideoProps)} policy={env.policy} t={env.t} />,
  Button: (p, env, _children, node) => (
    p.action
      ? <ControlledButton label={p.label} action={p.action} env={env} />
      : <ActionButton label={p.label} prompt={p.prompt} variant={p.variant} sessionTarget={p.sessionTarget} env={env} nodeId={node.id} />
  ),
  Choice: (p, env, _children, node) => <Choice props={p as ChoiceProps} env={env} nodeId={node.id} />,
  Form: (p, env, _children, node) => <Form props={p} env={env} nodeId={node.id} />,
  Timeline: (p) => (
    <ol className="diui-timeline">
      {(p.items as { title: string; time?: string; text?: string; tone?: string }[]).map((it, i) => (
        <li key={i} className="diui-timeline-item" data-tone={it.tone ?? 'default'}>
          <span className="diui-timeline-dot" aria-hidden="true" />
          <div className="diui-timeline-body">
            {it.time && <div className="diui-timeline-time">{it.time}</div>}
            <div className="diui-timeline-title"><Inline text={it.title} /></div>
            {it.text && <div className="diui-timeline-text"><Inline text={it.text} /></div>}
          </div>
        </li>
      ))}
    </ol>
  ),
  Plot: (p, env, _children, node) => <Plot {...(p as PlotProps)} callId={env.callId} sessionId={env.sessionId} nodeId={node.id} t={env.t} />,
  Math: (p, env, _children, node) => (
    env.streaming
      ? <pre className="diui-code diui-src-preview">{p.tex}</pre>
      : <LibFrame kind="math" source={p.tex} display={p.display} surfaceId={`${env.callId ?? ''}:${node.id}`} sessionId={env.sessionId} policy={env.policy} title={env.t('lib.math')} pendingText={env.t('lib.pending')} />
  ),
  Mermaid: (p, env, _children, node) => (
    env.streaming
      ? <pre className="diui-code diui-src-preview">{p.code}</pre>
      : <LibFrame kind="mermaid" source={p.code} surfaceId={`${env.callId ?? ''}:${node.id}`} sessionId={env.sessionId} policy={env.policy} title={env.t('lib.diagram')} loadingText={env.t('lib.diagramLoading')} pendingText={env.t('lib.pending')} />
  ),
  Accordion: (p, env, children, node) => <Accordion title={p.title} multiple={p.multiple} items={p.items} env={env} nodeId={node.id}>{children}</Accordion>,
  Steps: (p, env) => <Steps title={p.title} current={p.current} items={p.items} env={env} />,
  KeyValue: (p, env) => <KeyValue title={p.title} columns={p.columns} items={p.items} env={env} />,
  EmptyState: (p, env, _children, node) => {
    let actionNode: ReactNode
    if (p.action && typeof p.actionLabel === 'string') {
      actionNode = <ControlledButton label={p.actionLabel} action={p.action} env={env} />
    } else if (typeof p.prompt === 'string' && typeof p.actionLabel === 'string') {
      actionNode = <ActionButton label={p.actionLabel} prompt={p.prompt} variant="primary" sessionTarget={p.sessionTarget} env={env} nodeId={node.id} />
    }
    return <EmptyState title={p.title} description={p.description} tone={p.tone} actionNode={actionNode} />
  },
  FollowUp: (p, env, _children, node) => <FollowUpCard props={p} env={env} nodeId={node.id} />,
  Sources: (p, env) => <Sources title={p.title} items={p.items} env={env} />,
  Segmented: (p, env, _children, node) => <Segmented label={p.label} title={p.title} bindKey={p.bindKey} defaultValue={p.defaultValue} options={p.options} env={env} nodeId={node.id} />,
  Calendar: (p, env, _children, node) => <Calendar {...(p as Omit<CalendarProps, 'callId' | 'nodeId' | 't'>)} callId={env.callId} sessionId={env.sessionId} nodeId={node.id} t={env.t} />,
  Audio: (p, env) => <Audio key={p.src} {...(p as AudioProps)} policy={env.policy} t={env.t} />,
})

const EMPTY_TRAIL: ReadonlySet<string> = new Set()
const EMPTY_ERRORS: readonly string[] = Object.freeze([])

/** Render one node by id (recursively). */
export function renderNode(id: string, env: RenderEnv, depth = 0, trail: ReadonlySet<string> = EMPTY_TRAIL): ReactNode {
  return <CatalogNode key={id} id={id} env={env} depth={depth} trail={trail} />
}

const CatalogNode = memo(function CatalogNode({ id, env, depth, trail }: { id: string; env: RenderEnv; depth: number; trail: ReadonlySet<string> }): ReactNode {
  const node = env.nodes.get(id)
  const entry = useSyncExternalStore(subscribeCatalog, () => componentSchema(node?.type), () => componentSchema(node?.type))
  const entryGeneration = entry?.generation
  const validationErrors = useMemo(() => {
    void entryGeneration
    if (!node) return EMPTY_ERRORS
    return [...validateProps(node.type, node.props), ...validateComponentVersion(node.type, node.componentVersion)]
  }, [node, entryGeneration])
  const nextTrail = useMemo(() => new Set(trail).add(id), [trail, id])
  if (!node) {
    if (env.stopped) return null
    return env.streaming ? <BlueprintSlot key={id} id={id} label={env.t('blueprint.slotLoading')} /> : <div key={id} className="diui-node-error">{env.t('node.missing', { id })}</div>
  }
  if (trail.has(id) || depth > 24) return null
  const renderer = extensionRenderer(node.type)
  const errors = entry?.propsSchema && !renderer
    ? [...validationErrors, 'Extension renderer unavailable']
    : validationErrors
  if (errors.length) {
    // Invalid installed extensions fail visibly, including interrupted previews.
    if (env.streaming && !node.type.includes('/')) return env.stopped ? null : <BlueprintSlot key={id} id={id} label={env.t('blueprint.slotLoading')} />
    return <div key={id} className="diui-node-error" title={errors.join('\n')}>{env.t('node.invalid', { id, type: node.type })}</div>
  }
  // Components consume resolved props: `{"$computed":"pct"}` becomes 85 and
  // `{{total}}` becomes its formatted text, in this node and its children.
  const shaped = env.computed ? resolveComputedProps(node, env.computed) : node
  const kids = entry?.children
    ? (node.children ?? []).map(c => renderNode(c, env, depth + 1, nextTrail))
    : []
  if (renderer) return <ExtensionBoundary key={`${node.type}:${node.componentVersion}:${entry.generation}`}><ExtensionSurface renderer={renderer} node={shaped} env={env}>{kids}</ExtensionSurface></ExtensionBoundary>
  return <Component key={id} node={shaped} env={env}>{kids}</Component>
})

function Component({ node, env, children }: { node: UiNode; env: RenderEnv; children: ReactNode[] }) {
  const render = Object.hasOwn(BUILTIN_RENDERERS, node.type) ? BUILTIN_RENDERERS[node.type] : undefined
  return render ? render((node.props ?? {}) as Record<string, any>, env, children, node) : null
}
