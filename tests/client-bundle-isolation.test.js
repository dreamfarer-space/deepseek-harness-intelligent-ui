import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { resourcePackPlugin } from '../scripts/offline/build-plugin.mjs'
import { PATCH_TOOL, RENDER_TOOL, WIDGET_TOOL } from '../src/tools/names.js'
import { PATCH_TOOL as PATCH_TOOL_REEXPORT } from '../src/tools/patch.js'
import { RENDER_TOOL as RENDER_TOOL_REEXPORT } from '../src/tools/render.js'
import { validateWidget, widgetSize } from '../src/tools/widget-validation.js'
import {
  WIDGET_TOOL as WIDGET_TOOL_REEXPORT,
  validateWidget as validateWidgetReexport,
  widgetSize as widgetSizeReexport,
} from '../src/tools/widget.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Mirrors PLATFORM_MODULES in scripts/build-client.mjs. */
const PLATFORM_MODULES = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]

/** Mirrors idiomorphSource plugin in scripts/build-client.mjs. */
const idiomorphSource = {
  name: 'idiomorph-source',
  setup(b) {
    b.onResolve({ filter: /^idiomorph-source$/ }, () => ({
      path: resolve(root, 'node_modules/idiomorph/dist/idiomorph.min.js'),
      namespace: 'idiomorph-source',
    }))
    b.onLoad({ filter: /.*/, namespace: 'idiomorph-source' }, async args => ({
      contents: `export default ${JSON.stringify(await readFile(args.path, 'utf8'))}`,
      loader: 'js',
    }))
  },
}

const FORBIDDEN_INPUT_PATTERNS = [
  { label: 'src/config.js', match: /(?:^|\/)src\/config\.js$/ },
  { label: '@deepseek-ai/schemastery', match: /(?:^|\/)@deepseek-ai\/schemastery(?:\/|$)/ },
  { label: '@deepseek-ai/cosmokit', match: /(?:^|\/)@deepseek-ai\/cosmokit(?:\/|$)/ },
  { label: 'src/tools/render.js', match: /(?:^|\/)src\/tools\/render\.js$/ },
  { label: 'src/tools/patch.js', match: /(?:^|\/)src\/tools\/patch\.js$/ },
  { label: 'src/tools/widget.js', match: /(?:^|\/)src\/tools\/widget\.js$/ },
]

describe('client bundle dependency isolation', () => {
  it('excludes server config, schema libraries, and host tool modules from client-src/index.ts', async () => {
    const result = await build({
      entryPoints: [resolve(root, 'client-src/index.ts')],
      bundle: true,
      format: 'cjs',
      platform: 'browser',
      target: ['es2020'],
      jsx: 'automatic',
      external: PLATFORM_MODULES,
      plugins: [idiomorphSource, resourcePackPlugin(root, false)],
      minify: true,
      legalComments: 'eof',
      charset: 'utf8',
      metafile: true,
      write: false,
      logLevel: 'silent',
    })

    const inputs = Object.keys(result.metafile.inputs).map(p => p.replace(/\\/g, '/'))
    expect(inputs.some(p => /(?:^|\/)src\/tools\/names\.js$/.test(p))).toBe(true)

    const leaked = []
    for (const { label, match } of FORBIDDEN_INPUT_PATTERNS) {
      const hits = inputs.filter(p => match.test(p))
      if (hits.length > 0) leaked.push(`${label}: ${hits.join(', ')}`)
    }
    expect(leaked).toEqual([])
  })

  it('preserves backward-compatible re-exports on host tool modules', () => {
    expect(RENDER_TOOL_REEXPORT).toBe(RENDER_TOOL)
    expect(PATCH_TOOL_REEXPORT).toBe(PATCH_TOOL)
    expect(WIDGET_TOOL_REEXPORT).toBe(WIDGET_TOOL)
    expect(validateWidgetReexport).toBe(validateWidget)
    expect(widgetSizeReexport).toBe(widgetSize)
  })
})
