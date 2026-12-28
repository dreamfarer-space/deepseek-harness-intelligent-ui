// Compile this against the same declarations shipped to external extensions.
import type { CatalogExtension, InferProps } from 'deepseek-harness-intelligent-ui/catalog'
import { registerComponentExtension, type ExtensionRenderers } from 'deepseek-harness-intelligent-ui/client'
import type { DshIntelligentUiRendererGlobal } from 'deepseek-harness-intelligent-ui/renderer/renderer.js'
const manifest = {
  apiVersion: 1, namespace: 'typed.control', version: '1.0.0', components: [{
    name: 'RootLocusPlot', description: 'Typed poles',
    propsSchema: { type: 'object', additionalProperties: false, required: ['gain'], properties: {
      gain: { type: 'number', minimum: 0 }, caption: { type: 'string' },
      mode: { type: 'string', enum: ['real', 'complex'] },
      points: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['x'], properties: { x: { type: 'number' } } } },
    } },
  }],
} as const satisfies CatalogExtension
const renderers: ExtensionRenderers<typeof manifest> = {
  RootLocusPlot({ props, h }) {
    const gain: number = props.gain
    const caption: string | undefined = props.caption
    const mode: 'real' | 'complex' | undefined = props.mode
    // @ts-expect-error Unknown props must not lose type safety.
    props.arbitrary
    // @ts-expect-error Numeric props cannot be assigned to strings.
    const wrong: string = props.gain
    return h('p', null, `${gain} ${caption} ${mode} ${props.points?.[0]?.x}`)
  },
}
const inlineContextHandle = registerComponentExtension(manifest, {
  RootLocusPlot(context) {
    const gain: number = context.props.gain
    const caption: string | undefined = context.props.caption
    const mode: 'real' | 'complex' | undefined = context.props.mode
    // @ts-expect-error Unknown props must not lose type safety on inline context callbacks.
    context.props.arbitrary
    // @ts-expect-error Numeric props cannot be assigned to strings on inline context callbacks.
    const wrong: string = context.props.gain
    return context.h('p', null, `${gain} ${caption} ${mode} ${context.props.points?.[0]?.x}`)
  },
})
const inlineDestructuredHandle = registerComponentExtension(manifest, {
  RootLocusPlot({ props, h }) {
    const gain: number = props.gain
    const caption: string | undefined = props.caption
    const mode: 'real' | 'complex' | undefined = props.mode
    // @ts-expect-error Unknown props must not lose type safety on destructured callbacks.
    props.arbitrary
    // @ts-expect-error Numeric props cannot be assigned to strings on destructured callbacks.
    const wrong: string = props.gain
    return h('p', null, `${gain} ${caption} ${mode} ${props.points?.[0]?.x}`)
  },
})
const multiManifest = {
  apiVersion: 1, namespace: 'typed.multi', version: '1.0.0', components: [
    {
      name: 'RootLocusPlot', description: 'Typed poles',
      propsSchema: { type: 'object', additionalProperties: false, required: ['gain'], properties: {
        gain: { type: 'number', minimum: 0 },
      } },
    },
    {
      name: 'BodePlot', description: 'Frequency response',
      propsSchema: { type: 'object', additionalProperties: false, required: ['unit'], properties: {
        unit: { type: 'string', enum: ['rad/s', 'Hz'] },
        logScale: { type: 'boolean' },
      } },
    },
  ],
} as const satisfies CatalogExtension
const multiHandle = registerComponentExtension(multiManifest, {
  RootLocusPlot({ props, h }) {
    const gain: number = props.gain
    // @ts-expect-error Props from sibling component must not leak into RootLocusPlot.
    props.unit
    return h('p', null, gain)
  },
  BodePlot(context) {
    const unit: 'rad/s' | 'Hz' = context.props.unit
    const logScale: boolean | undefined = context.props.logScale
    // @ts-expect-error Props from sibling component must not leak into BodePlot.
    context.props.gain
    return context.h('p', null, `${unit} ${logScale}`)
  },
})
// @ts-expect-error Missing renderer key must be rejected for multi-component manifests.
const missingRendererHandle = registerComponentExtension(multiManifest, {
  RootLocusPlot({ props, h }) {
    return h('p', null, props.gain)
  },
})
const extraRendererHandle = registerComponentExtension(manifest, {
  RootLocusPlot({ props, h }) {
    return h('p', null, props.gain)
  },
  // @ts-expect-error Extra unknown renderer key must be rejected.
  UnknownPlot() {
    return null
  },
})
const widenedManifest: CatalogExtension = manifest
const widenedHandle = registerComponentExtension(widenedManifest, {
  RootLocusPlot(context) {
    const props: Record<string, unknown> = context.props
    // @ts-expect-error Widened props must remain unknown rather than degrading to any or never.
    const badGain: number = props.gain
    void badGain
    return context.h('p', null, String(props.gain))
  },
})
const mappedManifest = {
  apiVersion: 1,
  namespace: 'typed.mapped',
  version: '1.0.0',
  components: (['LinePlot', 'AreaPlot'] as const).map(name => ({
    name,
    description: name,
    propsSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['series'],
      properties: {
        series: { type: 'array', items: { type: 'number' } },
        smooth: { type: 'boolean' },
      },
    },
  }) as const),
} as const satisfies CatalogExtension
const mappedRenderers: ExtensionRenderers<typeof mappedManifest> = {
  LinePlot({ props, h }) {
    const series: number[] = props.series
    const smooth: boolean | undefined = props.smooth
    // @ts-expect-error Mapped manifest props must not degrade to any or never.
    const wrong: string = props.series
    void wrong
    return h('p', null, `${series.length} ${smooth}`)
  },
  AreaPlot(context) {
    const series: number[] = context.props.series
    // @ts-expect-error Unknown props must be rejected on mapped manifests.
    context.props.unknownProp
    return context.h('p', null, series.length)
  },
}
const mappedHandle = registerComponentExtension(mappedManifest, {
  LinePlot({ props, h }) {
    const series: number[] = props.series
    // @ts-expect-error Inline mapped manifest props must stay strictly typed.
    const wrong: string = props.series
    void wrong
    return h('p', null, series.length)
  },
  AreaPlot(context) {
    const smooth: boolean | undefined = context.props.smooth
    // @ts-expect-error Unknown props must be rejected on inline mapped manifests.
    context.props.unknownProp
    return context.h('p', null, String(smooth))
  },
})
const emptyManifest = {
  apiVersion: 1, namespace: 'typed.empty', version: '1.0.0', components: [],
} as const satisfies CatalogExtension
const emptyRenderers: ExtensionRenderers<typeof emptyManifest> = {}
const emptyHandle = registerComponentExtension(emptyManifest, {})
const extraOnEmptyHandle = registerComponentExtension(emptyManifest, {
  // @ts-expect-error Empty components manifest must reject arbitrary renderer keys.
  ExtraPlot() {
    return null
  },
})
// @ts-expect-error Empty components manifest must not accept primitive values.
const primitiveEmptyRenderers: ExtensionRenderers<typeof emptyManifest> = 123
const inlineLiteralHandle = registerComponentExtension({
  apiVersion: 1,
  namespace: 'typed.inline',
  version: '1.0.0',
  components: [{
    name: 'StepResponsePlot',
    description: 'Step response',
    propsSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['damping'],
      properties: {
        damping: { type: 'number' },
        label: { type: 'string' },
      },
    },
  }],
}, {
  StepResponsePlot({ props, h }) {
    const damping: number = props.damping
    const label: string | undefined = props.label
    // @ts-expect-error Direct inline literal props must reject unknown keys.
    props.arbitrary
    // @ts-expect-error Direct inline literal props must preserve number types.
    const wrong: string = props.damping
    void wrong
    return h('p', null, `${damping} ${label}`)
  },
})
declare const registerViaRendererGlobal: DshIntelligentUiRendererGlobal['registerComponentExtension']
const globalInlineHandle = registerViaRendererGlobal({
  apiVersion: 1,
  namespace: 'typed.global',
  version: '1.0.0',
  components: [{
    name: 'NyquistPlot',
    description: 'Nyquist contour',
    propsSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['points'],
      properties: {
        points: { type: 'array', items: { type: 'number' } },
        title: { type: 'string' },
      },
    },
  }],
}, {
  NyquistPlot({ props, h }) {
    const points: number[] = props.points
    const title: string | undefined = props.title
    // @ts-expect-error Renderer global inline props must reject unknown keys.
    props.arbitrary
    // @ts-expect-error Renderer global inline props must preserve array types.
    const wrong: number = props.points
    void wrong
    return h('p', null, `${points.length} ${title}`)
  },
})
type Props = InferProps<typeof manifest.components[0]['propsSchema']>
// @ts-expect-error Required gain is not optional.
const missing: Props = {}
// @ts-expect-error Enum literals remain specific.
const invalid: Props = { gain: 1, mode: 'unknown' }
void [
  renderers, inlineContextHandle, inlineDestructuredHandle, multiHandle,
  missingRendererHandle, extraRendererHandle, widenedHandle,
  mappedRenderers, mappedHandle, emptyRenderers, emptyHandle,
  extraOnEmptyHandle, primitiveEmptyRenderers, inlineLiteralHandle, globalInlineHandle,
]
