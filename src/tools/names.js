/**
 * Tool names only, in a zero-dependency leaf module so browser bundles can
 * reference them without pulling in host tool implementations or `src/config.js`
 * (and its Schemastery / Cosmokit schema dependencies).
 * @module deepseek-harness-intelligent-ui/tools/names
 */
export const RENDER_TOOL = 'ui_render';
export const PATCH_TOOL = 'ui_patch';
export const WIDGET_TOOL = 'ui_render_widget';
