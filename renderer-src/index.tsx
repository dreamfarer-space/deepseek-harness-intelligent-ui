/**
 * Host-neutral browser entry for remote clients.
 * Contract: mount(element, {sendPrompt, onHeight}), render(snapshot), setTheme(), dispose().
 * No DSH session, Remote credentials or RPC APIs enter the renderer.
 */
import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { catalogRevision, subscribeCatalog } from '../src/catalog/extensions.js'
import { validateTree } from '../src/catalog/catalog.js'
import { validateWidget } from '../src/tools/widget-validation.js'
import { BridgeGuard } from '../client-src/bridge.ts'
import { BlueprintFrame } from '../client-src/blueprint.tsx'
import { DEFAULT_POLICY, PENDING_POLICY, policyFromMeta } from '../client-src/policy.ts'
import { STYLES } from '../client-src/styles.ts'
import { themePalette } from '../client-src/theme.ts'
import { en, zh } from '../client-src/locales.ts'
import { renderNode, type UiNode, type RenderEnv } from '../client-src/catalog/components.tsx'
import { ChoiceGroup } from '../client-src/catalog/choice-group.tsx'
import { collectBindings, useComputedContext } from '../client-src/catalog/computed-context.ts'
import { WidgetWithErrors } from '../client-src/widget/WidgetWithErrors.tsx'
import { Markdown } from '../client-src/compose/Markdown.tsx'
import type { WidgetPolicy } from '../client-src/policy.ts'
import type { Translate } from '../client-src/types/dsh.ts'

export interface PortableUiArtifact {
  kind: 'declarative' | 'widget' | 'composition'
  uiId: string
  version: number
  title?: string
  definition: Record<string, unknown>
  policy?: WidgetPolicy
  /** Optional streaming indicator for progressive/pending remote rendering. */
  streaming?: boolean
}
export { resourceMode } from '../client-src/resources.ts'
export { createControlledRuntime } from '../src/controlled/runtime.js'
export interface RendererHost {
  controlled?: import('../client-src/controlled.ts').ControlledRuntime
  sessionId?: string
  locale?: string
  sendPrompt(text: string): Promise<void>
  onHeight?(height: number): void
}
export interface MountedRenderer {
  render(artifact: PortableUiArtifact): void
  setTheme(mode: 'light' | 'dark'): void
  setLocale?(locale: string): void
  dispose(): void
}

const MAX_WIDGET_BYTES = 480_000
const baseCss = [
  'html,body{margin:0;padding:0}',
  '.diui-remote{padding:8px;background:var(--ui-bg);color:var(--ui-text);font-size:14px;line-height:1.5;font-family:var(--ui-font);overflow-wrap:anywhere;container-type:inline-size}',
  '.diui-remote-title{font-weight:500;margin:0 0 8px;color:var(--ui-text)}',
  '.diui-remote-error{padding:12px;color:var(--ui-error)}',
  '.diui-remote-widget{max-width:100%}',
].join('')
const CSS = STYLES + '\n' + baseCss
const readDefinition = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** Index a catalog tree's components by id (first definition wins). */
function treeNodes(list: unknown): Map<string, UiNode> {
  const map = new Map<string, UiNode>()
  if (Array.isArray(list)) {
    for (const node of list) {
      if (!isRecord(node) || typeof node.id !== 'string' || typeof node.type !== 'string') continue
      if (!map.has(node.id as string)) map.set(node.id as string, node as unknown as UiNode)
    }
  }
  return map
}

function Surface({ artifact, host, theme, locale = 'en' }: { artifact: PortableUiArtifact; host: RendererHost; theme: 'light' | 'dark'; locale?: string }) {
  const catalogVersion = useSyncExternalStore(subscribeCatalog, catalogRevision, catalogRevision)
  const definition = readDefinition(artifact.definition)
  const streaming = artifact.streaming === true
  const policy = useMemo(() => streaming ? PENDING_POLICY : policyFromMeta({ policy: artifact.policy ?? DEFAULT_POLICY }), [streaming, artifact.policy])
  const guard = useMemo(() => new BridgeGuard({ policy, armDelayMs: 200, minIntervalMs: 1000 }), [policy])
  const activeLocale = locale || host.locale || 'en'
  const dict = activeLocale.toLowerCase().startsWith('zh') ? zh : en
  const t = useMemo<Translate>(() => ((key: keyof typeof zh, vars?: Record<string, string | number>) => {
    let v: string = dict[key] ?? en[key] ?? key
    for (const [name, value] of Object.entries(vars ?? {})) v = v.replaceAll('{' + name + '}', () => String(value))
    return v
  }) as Translate, [dict])
  const vars = useMemo(() => themePalette(theme), [theme])
  const title = artifact.title || (artifact.kind === 'widget' ? 'Widget' : 'UI')
  const treeValidation = useMemo(() => {
    void catalogVersion
    return !streaming && artifact.kind === 'declarative' && definition ? validateTree(definition) : undefined
  }, [streaming, artifact.kind, definition, catalogVersion])
  const widgetErrors = useMemo(
    () => !streaming && artifact.kind === 'widget' && definition ? validateWidget(definition, { maxWidgetBytes: MAX_WIDGET_BYTES }) : [],
    [streaming, artifact.kind, definition],
  )
  const invalid = !streaming && (!definition || (artifact.kind === 'declarative' && !treeValidation?.ok)
    || (artifact.kind === 'widget' && widgetErrors.length > 0)
    || (artifact.kind === 'composition' && !Array.isArray(definition.blocks)))
  const invalidMessage = !definition
    ? 'Unsupported or invalid UI definition: missing definition'
    : (treeValidation && !treeValidation.ok)
      ? `Unsupported or invalid UI definition: ${treeValidation.errors.join('; ')}`
      : (artifact.kind === 'widget' && widgetErrors.length > 0)
        ? `Unsupported or invalid UI definition: ${widgetErrors.join('; ')}`
        : (artifact.kind === 'composition' && !Array.isArray(definition.blocks))
          ? 'Unsupported or invalid UI definition: composition blocks must be an array'
          : 'Unsupported or invalid UI definition'
  const nodes = useMemo(() => new Map<string, UiNode>(
    Array.isArray(definition?.components)
      ? definition.components.filter((node): node is UiNode =>
          !!node && typeof node === 'object' && typeof node.id === 'string' && typeof node.type === 'string'
        ).map(node => [node.id, node])
      : [],
  ), [definition])
  // Linkage (Issue #84, Phase 2): one field pool and one evaluated `computed`
  // context per artifact, shared by every catalog block of a composition.
  const blocks = useMemo(
    () => (Array.isArray(definition?.blocks) ? definition.blocks.filter(isRecord) : []),
    [definition],
  )
  const blockNodes = useMemo(() => {
    const out = new Map<string, Map<string, UiNode>>()
    for (const block of blocks) {
      if (block.type === 'catalog' && typeof block.id === 'string') out.set(block.id, treeNodes(block.components))
    }
    return out
  }, [blocks])
  const bindings = useMemo(() => {
    const all = new Map<string, unknown>()
    // A composition shares one pool across its catalog blocks; a declarative
    // artifact renders its own single tree into the same pool. Either way only
    // nodes reachable from a tree's root can publish a value.
    const trees: { nodes: Map<string, UiNode>; root: unknown }[] = artifact.kind === 'composition'
      ? blocks
        .filter(block => block.type === 'catalog' && typeof block.id === 'string')
        .map(block => ({ nodes: blockNodes.get(block.id as string) ?? new Map<string, UiNode>(), root: block.root }))
      : [{ nodes, root: definition?.root }]
    for (const tree of trees) {
      const root = typeof tree.root === 'string' ? tree.root : undefined
      for (const [key, value] of collectBindings(tree.nodes.values(), root)) if (!all.has(key)) all.set(key, value)
    }
    return all
  }, [artifact.kind, blocks, blockNodes, definition, nodes])
  const computedSpecs = useMemo(
    () => artifact.kind === 'composition'
      ? blocks.filter(block => Array.isArray(block.computed)).map(block => block.computed as unknown[])
      : [Array.isArray(definition?.computed) ? definition.computed : []],
    [artifact.kind, blocks, definition],
  )
  const computed = useComputedContext(artifact.uiId, bindings, computedSpecs)
  const env = useMemo<RenderEnv>(() => ({
    nodes, streaming, t, callId: artifact.uiId, policy,
    computed,
    controlled: host.controlled, sessionId: host.sessionId,
    send: streaming
      ? () => Promise.reject(new Error(t('render.notReady')))
      : text => host.sendPrompt(guard.admitPrompt(text)),
  }), [nodes, streaming, t, artifact.uiId, policy, computed, host, guard])
  const blockEnvs = useMemo(() => {
    const out = new Map<string, RenderEnv>()
    for (const block of blocks) {
      if (block.type === 'catalog') {
        const blockId = String(block.id)
        if (!out.has(blockId)) {
          out.set(blockId, { ...env, nodes: blockNodes.get(blockId) ?? new Map(), callId: `${artifact.uiId}#${blockId}` })
        }
      }
    }
    return out
  }, [blocks, blockNodes, env, artifact.uiId])
  const wrapChoices = (content: ReactNode) => (
    <ChoiceGroup
      scope="surface"
      storageCallId={artifact.uiId}
      streaming={streaming}
      t={t}
      policy={policy}
      send={env.send}
    >
      {content}
    </ChoiceGroup>
  )
  const streamRoot = typeof definition?.root === 'string' && definition.root ? definition.root : undefined
  const streamHeight = typeof definition?.initialHeight === 'number' && Number.isFinite(definition.initialHeight) ? definition.initialHeight : undefined
  const streamMessages = Array.isArray(definition?.placeholderMessages) ? definition.placeholderMessages.filter((m): m is string => typeof m === 'string') : []
  return (
    <div className="diui diui-remote" style={vars}>
      <div className="diui-remote-title">{title}</div>
      {invalid ? <div className="diui-remote-error">{invalidMessage}</div>
        : artifact.kind === 'declarative'
          ? wrapChoices(
              <BlueprintFrame
                kind="render"
                active={streaming}
                fallback={t('render.generating')}
                label={t('blueprint.assembling', { ready: nodes.size })}
              >
                {streaming && (!streamRoot || nodes.size === 0)
                  ? null
                  : <div className="diui-render">{renderNode(String(definition!.root), env)}</div>}
              </BlueprintFrame>,
            )
          : artifact.kind === 'composition'
            ? wrapChoices(
                <BlueprintFrame
                  kind="compose"
                  active={streaming}
                  fallback={t('compose.generating')}
                  label={t('blueprint.composing')}
                >
                  {streaming && blocks.length === 0
                    ? null
                    : (
                        <div className="diui-compose">
                          {blocks.map((block, i) => {
                            if (block.type === 'markdown') return <Markdown key={i} text={typeof block.text === 'string' ? block.text : ''} />
                            if (block.type === 'catalog') {
                              const blockId = String(block.id)
                              return <div className="diui-render" key={i}>{renderNode(String(block.root), blockEnvs.get(blockId) ?? env)}</div>
                            }
                            if (block.type !== 'widget') return null
                            const blockHtml = typeof block.html === 'string' ? block.html : ''
                            if (streaming && blockHtml.length === 0) {
                              const blockMessages = Array.isArray(block.placeholderMessages)
                                ? block.placeholderMessages.filter((m): m is string => typeof m === 'string')
                                : []
                              const blockHeight = typeof block.initialHeight === 'number' && Number.isFinite(block.initialHeight)
                                ? block.initialHeight
                                : undefined
                              return <BlueprintFrame key={i} kind="widget" active messages={blockMessages} fallback={t('widget.generating')} height={blockHeight} />
                            }
                            const blockErrors = streaming ? [] : validateWidget(block, { maxWidgetBytes: MAX_WIDGET_BYTES })
                            if (blockErrors.length > 0) {
                              return <div className="diui-remote-error" key={i}>{`Unsupported or invalid UI definition: ${blockErrors.join('; ')}`}</div>
                            }
                            return (
                              <div className="diui-remote-widget" key={i}>
                                <WidgetWithErrors
                                  t={t}
                                  controlled={host.controlled}
                                  sessionId={host.sessionId}
                                  callId={`${artifact.uiId}#${block.id}`}
                                  title={typeof block.title === 'string' ? block.title : 'Widget'}
                                  mode={streaming ? 'preview' : 'final'}
                                  persist={false}
                                  css={typeof block.css === 'string' ? block.css : ''}
                                  html={blockHtml}
                                  jsFunctions={streaming ? '' : (typeof block.jsFunctions === 'string' ? block.jsFunctions : '')}
                                  jsExpressions={streaming ? [] : (Array.isArray(block.jsExpressions) ? block.jsExpressions.filter((s: unknown): s is string => typeof s === 'string') : [])}
                                  initialHeight={typeof block.initialHeight === 'number' ? block.initialHeight : undefined}
                                  policy={policy}
                                  sendPrompt={host.sendPrompt}
                                />
                              </div>
                            )
                          })}
                        </div>
                      )}
                </BlueprintFrame>,
              )
          : streaming && (typeof definition?.html !== 'string' || definition.html.length === 0)
            ? <BlueprintFrame kind="widget" active messages={streamMessages} fallback={t('widget.generating')} height={streamHeight} />
            : typeof definition?.html !== 'string' || definition.html.length === 0
              ? <div className="diui-remote-error">Invalid widget</div>
              : <div className="diui-remote-widget">
                  <WidgetWithErrors
                    t={t}
                    controlled={host.controlled}
                    sessionId={host.sessionId}
                    callId={artifact.uiId}
                    title={title}
                    mode={streaming ? 'preview' : 'final'}
                    persist={false}
                    css={typeof definition.css === 'string' ? definition.css : ''}
                    html={definition.html}
                    jsFunctions={streaming ? '' : (typeof definition.jsFunctions === 'string' ? definition.jsFunctions : '')}
                    jsExpressions={streaming ? [] : (Array.isArray(definition.jsExpressions) ? definition.jsExpressions.filter((s): s is string => typeof s === 'string') : [])}
                    initialHeight={typeof definition.initialHeight === 'number' ? definition.initialHeight : undefined}
                    policy={policy}
                    sendPrompt={host.sendPrompt}
                  />
                </div>}
    </div>
  )
}

/** Mount exactly once per WebView page; render() is safe to repeat for ui_patch. */
export function mount(element: HTMLElement, host: RendererHost): MountedRenderer {
  const root = createRoot(element)
  const css = document.createElement('style')
  css.textContent = CSS
  document.head.appendChild(css)
  let disposed = false
  let current: PortableUiArtifact | undefined
  let theme: 'light' | 'dark' = 'light'
  let locale = host.locale || 'en'
  const prevColorScheme = document.documentElement.style.colorScheme
  document.documentElement.style.colorScheme = theme
  const observer = new ResizeObserver(() => host.onHeight?.(Math.ceil(document.documentElement.scrollHeight)))
  observer.observe(document.documentElement)
  const paint = () => {
    if (!disposed && current) root.render(<Surface key={current.uiId} artifact={current} host={host} theme={theme} locale={locale} />)
  }
  return {
    render(value) {
      if (disposed) return
      if (value.version < 1 || !Number.isSafeInteger(value.version) || !value.uiId) return
      if (current && value.uiId === current.uiId && value.version < current.version) return
      current = value
      paint()
    },
    setTheme(value) {
      if (disposed) return
      document.documentElement.style.colorScheme = value
      if (theme !== value) { theme = value; paint() }
    },
    setLocale(value) { if (!disposed && locale !== value) { locale = value; paint() } },
    dispose() { if (disposed) return; disposed = true; observer.disconnect(); root.unmount(); css.remove(); document.documentElement.style.colorScheme = prevColorScheme },
  }
}

export { registerComponentExtension, CATALOG_API_VERSION } from '../client-src/catalog/extensions.tsx'
export type { CatalogExtension, ComponentDefinition, ExtensionHandle, InferProps, ExtensionRenderContext, ExtensionRenderers } from '../client-src/catalog/extensions.tsx'
