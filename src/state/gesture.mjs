/**
 * Gesture intent for floating move and resize.
 *
 * A final rectangle alone cannot say which edge the user grabbed, or whether the window is still being dragged.
 * The adapters (and any host) attach an `intent` to the `window/move` and `window/resize` commands of a gesture:
 *
 *   { id, kind: "move" | "resize" | "snap", phase: "start" | "update" | "commit" | "cancel" | "restore",
 *     edge?, logical?, direction?, origin, source }
 *
 * The phases are a field of the ordinary geometry commands, never commands of their own, so a gesture still logs
 * and undoes as the single step its `gesture` token makes it, and a gesture that changes nothing leaves no trace.
 *
 * Pure: no DOM, timers or randomness.
 */

/**
 * The phases of a gesture, in order. `cancel` and `commit` are exclusive endings. `restore` puts a window back for a
 * reason other than the user cancelling (it was dropped on another workspace, or its commit was refused); like a
 * cancel it is never second-guessed by a policy.
 */
export const GESTURE_PHASES = Object.freeze(["start", "update", "commit", "cancel", "restore"]);
/** What a gesture does to the window: `snap` is a zone or magnet commit (a resize that was proposed by a snap path). */
export const GESTURE_KINDS = Object.freeze(["move", "resize", "snap"]);
/** Where a gesture came from: a pointer device, the document keyboard, or a program (`wm.move`, a script). */
export const GESTURE_SOURCES = Object.freeze(["mouse", "touch", "pen", "keyboard", "programmatic"]);
/**
 * The grabbed edge or corner of a resize, as a physical compass point on screen; `"pinch"` is a two-finger pinch,
 * which grabs no single edge (every edge moves, the window scales around the fingers' midpoint) and has no logical sides.
 */
export const RESIZE_EDGES = Object.freeze(["n", "s", "e", "w", "ne", "nw", "se", "sw", "pinch"]);

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Is `intent` a well-formed gesture intent? (`origin` is the placement the window had when the gesture began.) */
export const validIntent = (intent) =>
  isObject(intent) &&
  (intent.id === undefined || (typeof intent.id === "string" && intent.id !== "")) &&
  GESTURE_KINDS.includes(intent.kind) &&
  GESTURE_PHASES.includes(intent.phase) &&
  (intent.edge === undefined || RESIZE_EDGES.includes(intent.edge)) &&
  (intent.source === undefined || GESTURE_SOURCES.includes(intent.source)) &&
  (intent.origin === undefined || isObject(intent.origin)) &&
  (intent.direction === undefined || intent.direction === "ltr" || intent.direction === "rtl");

/**
 * The logical side(s) a physical edge or corner is on: `{ inline?: "start" | "end", block?: "start" | "end" }`.
 * Under `rtl` the physical east edge is the inline-start one, so a host can write direction-independent rules.
 */
export const logicalSides = (edge, direction = "ltr") => {
  if (edge === undefined) return undefined;
  if (edge === "pinch") return {};
  const rtl = direction === "rtl";
  const sides = {};
  if (edge.includes("w")) sides.inline = rtl ? "end" : "start";
  if (edge.includes("e")) sides.inline = rtl ? "start" : "end";
  if (edge.includes("n")) sides.block = "start";
  if (edge.includes("s")) sides.block = "end";
  return sides;
};

/**
 * Build an intent. `origin` is copied (a placement as stored: `x` is measured from the inline-start edge, so it can
 * be `"center"` or a CSS length). A resize carries the `edge` that was grabbed and its `logical` sides.
 */
export const createGestureIntent = ({ id, kind, phase = "update", edge, origin, source = "programmatic", direction = "ltr" }) => {
  const intent = { ...(id === undefined ? {} : { id }), kind, phase, ...(edge === undefined ? {} : { edge, logical: logicalSides(edge, direction) }), ...(origin === undefined ? {} : { origin: { ...origin } }), source, direction };
  if (!validIntent(intent)) throw new TypeError(`createGestureIntent(): invalid intent ${JSON.stringify(intent)}.`);
  return intent;
};

/** The intent of a command that carries none: one programmatic step that is its own gesture (phase `commit`). */
export const implicitIntent = (command) => ({
  kind: command?.type === "window/resize" || command?.type === "window/detach" ? "resize" : "move",
  phase: "commit",
  source: "programmatic",
  implicit: true,
});

/** `intent` with another phase (the same gesture id, edge and origin). */
export const withPhase = (intent, phase) => ({ ...intent, phase });
