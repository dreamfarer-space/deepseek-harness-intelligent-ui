/**
 * Declarative component catalog shared by the Host tool (`ui_render`
 * validation) and the browser renderer (per-node validation while streaming).
 *
 * The DSH tool-schema subset has no `$ref`/recursion, so a UI tree travels as a
 * flat node list: `{ root, components: [{ id, type, props, children }] }`.
 * Static component specifications live in {@link ./schema.js}; runtime prop and
 * tree validation live in {@link ./validator.js}. This module re-exports the
 * complete public catalog surface for 100% backwards compatibility.
 * @module deepseek-harness-intelligent-ui/catalog
 */

export {
  CATALOG,
  CHART_KINDS,
  COLUMN_TYPES,
  COMPONENT_TYPES,
  DECORATIVE_PROPS,
  FORM_FIELD_TYPES,
  HARMLESS_NOTES,
  LIMITS,
  catalogReference,
  componentEntry,
  componentTypes,
  formatAllowedProps,
} from './schema.js';

export {
  httpsUrlProblem,
  validateComponentVersion,
  validateProps,
  validateTree,
} from './validator.js';
