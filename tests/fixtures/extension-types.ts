// Compile this against the same declarations shipped to external extensions.
import type { CatalogExtension, InferProps } from 'deepseek-harness-intelligent-ui/catalog'
import { registerComponentExtension, type ExtensionRenderers } from 'deepseek-harness-intelligent-ui/client'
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
    return context.h('p', null, String(props.gain))
  },
})
type Props = InferProps<typeof manifest.components[0]['propsSchema']>
// @ts-expect-error Required gain is not optional.
const missing: Props = {}
// @ts-expect-error Enum literals remain specific.
const invalid: Props = { gain: 1, mode: 'unknown' }
void [renderers, inlineContextHandle, inlineDestructuredHandle, multiHandle, missingRendererHandle, extraRendererHandle, widenedHandle]
