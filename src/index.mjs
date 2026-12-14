// @ts-self-types="./index.d.mts"
// Layout algebra: primitives
export {
  view,
  row,
  column,
  grid,
  stack,
  overlay,
  place,
  size,
  gap,
  inset,
  anchor,
  container,
  modifier,
  isNode,
  isContainer,
  isModifier,
  isView,
  validate,
  fromJSON,
  NODE_KINDS,
  CONTAINER_KINDS,
  MODIFIER_KINDS,
} from "./algebra/nodes.mjs";

// Layout algebra: tree transformations
export {
  transform,
  walk,
  fold,
  views,
  find,
  mapViews,
  replace,
  remove,
  mirror,
  flip,
  rotate,
  reverse,
  swap,
  count,
  equals,
} from "./algebra/transforms.mjs";

// Derived layouts (sugar over the primitives)
export * from "./layouts/index.mjs";

// Geometry and interaction (pure)
export * as geometry from "./geometry/rect.mjs";
export {
  placementOf,
  resolvePlacement,
  windowGeometry,
  physicalEdge,
  logicalEdge,
  physicalEdges,
  logicalEdges,
  mirrorInline,
  toLogicalRect,
  toPhysicalRect,
  createCoordinateSpaces,
  COORDINATE_SPACES,
  STAGE_SPACE,
  GEOMETRY_UNAVAILABLE_REASONS,
  positionedBy,
} from "./geometry/space.mjs";
export { positionPopup, SIDES as POPUP_SIDES } from "./geometry/positioner.mjs";
export { createDrag, updateDrag, createResize, updateResize, updateRatio, EDGES } from "./interaction/drag.mjs";
export { createPinch, updatePinch, swipeOf, PINCH_MIN_SIZE } from "./interaction/pinch.mjs";
export { dropZoneAt, dropTargetAt, previewDrop, zoneRect } from "./interaction/drop.mjs";
export { proposeEdit, EDIT_KINDS, EDIT_MODIFIERS } from "./interaction/edit.mjs";
export { snapZoneAt, snapZoneRect, magnetize, magnetizeResize, SNAP_ZONES } from "./interaction/snap.mjs";

// Logical state: update / derive
export {
  createState,
  createWorkspace,
  createOutput,
  createWindowRecord,
  LAYERS,
  ROLES,
  STATUSES,
  DEFAULT_CONFIG,
  DEFAULT_OUTPUT,
  STATE_VERSION,
} from "./state/create.mjs";
export { migrate, MIGRATIONS } from "./state/migrate.mjs";
export { createExtensionData, WindowAlgebraError, MAX_EXTENSION_BYTES, MAX_NAMESPACE_LENGTH, MAX_EXTENSION_NAMESPACES, MAX_EXTENSION_SLOT_BYTES } from "./state/extension-data.mjs";
export { update, reduce, replay, COMMANDS } from "./state/update.mjs";
export { batch } from "./state/batch.mjs";
export { GESTURE_PHASES, GESTURE_KINDS, GESTURE_SOURCES, RESIZE_EDGES, validIntent, createGestureIntent, logicalSides } from "./state/gesture.mjs";
export { createGeometryPipeline, describePolicies, POLICY_KINDS, PIPELINE_COMMANDS, MAX_COMPANION_DEPTH } from "./state/policies.mjs";
export { defineHandlers } from "./state/handlers.mjs";
export { derive, presentationContext, LAYOUTS } from "./state/derive.mjs";
export { MODIFIERS, MODIFIER_TYPES, withModifiers, suppressesGaps, applyModifiersToOps, validModifiers } from "./state/modifiers.mjs";
export {
  DROPS,
  DROP_ZONES,
  DRAG_MODES,
  orderDrops,
  createDropHandler,
  dropInterpreterFor,
  mirrorZone,
  dragMode,
  opAllowed,
  tiledOrder,
  isDroppable,
  reorder,
} from "./state/drops.mjs";
export * from "./state/queries.mjs";
export { snapshot, diffStates } from "./state/diff.mjs";
export { createHistory, record, undo, redo, canUndo, canRedo } from "./state/history.mjs";

// CSS compilation (pure)
export { compile, toHTML, styleText, tracks, px, anchorName, BASE_CSS, RULES_CSS, CHROME_CSS, THEME_CSS, THEME_TOKENS, SPLITTER_SIZE, tabId, panelId } from "./css/compile.mjs";

// Command palette data (pure): the catalog of commands, fuzzy matching, field prompting
export { COMMAND_CATALOG, REQUIREMENTS, paletteEntries, fuzzyMatch, fieldChoices, defaultValue, parseField, buildCommand, isTextField, isAvailable } from "./palette/catalog.mjs";

// Imperative facade
export { createWindowManager } from "./manager.mjs";
