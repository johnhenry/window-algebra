/**
 * Requested versus resolved geometry, physical versus logical edges, and the coordinate spaces a window's
 * rectangle can be expressed in. Everything here is pure: no DOM reads, no clock. Where a number cannot be
 * known without measuring (a tiled window, a CSS length), the answer says so explicitly instead of guessing.
 */
import { isVisible, inTiledBase } from "../state/queries.mjs";

/** Why a window has no numeric rectangle (see `windowGeometry`). */
export const GEOMETRY_UNAVAILABLE_REASONS = Object.freeze([
  "unknown-window",
  "not-shown",
  "tiled",
  "css-positioned",
  "css-placement",
  "no-stage",
  "foreign-reference",
]);

/**
 * The label of the space every rectangle here is in: the stage element's own CSS pixels, origin at its
 * top-left, Y growing downwards. Structurally the same `CoordinateSpace` ecmanim and Constrain export.
 */
export const STAGE_SPACE = Object.freeze({ name: "stage", units: "px", origin: "top-left", yAxis: "down" });

/** Geometry that is not there to report is `missing` (a query failure, not a refusal); see docs/api/errors.md. */
const unavailable = (reason) => ({ ok: false, reason, category: "missing" });
const available = (rect, source) => ({ ok: true, rect, source, space: STAGE_SPACE });
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const rtl = (direction) => direction === "rtl";

/** The requested placement of a window (`x` may be a CSS length or `"center"`), or `undefined` for an unknown id. */
export const placementOf = (state, id) => state?.windows?.[id]?.placement;

/**
 * One placement coordinate as a number along an axis of `extent` px, for a window of `length` px. Numbers pass
 * through; `"center"` and `"<n>px"` resolve; `"<n>%"` is a percentage of the window's *own* size (the renderer places it with CSS `translate`, whose percentages refer to the element's own box, not the stage); every other string (`calc()`, `vw`, `em`,
 * ...) is a CSS length only the browser can resolve. `null` means unresolvable; `NaN` means the stage was needed.
 */
const coordinate = (value, length, extent) => {
  if (finite(value)) return value;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "center") return extent === undefined ? Number.NaN : (extent - length) / 2;
  const px = /^(-?\d+(?:\.\d+)?)px$/.exec(text);
  if (px) return Number(px[1]);
  const percent = /^(-?\d+(?:\.\d+)?)%$/.exec(text);
  if (percent) return (Number(percent[1]) / 100) * length;
  return null;
};

/**
 * Resolve a requested placement to a numeric rectangle in the stage's own space (physical axes, origin at the
 * stage's top-left), without reading the DOM. `x` is measured from the inline-start edge, so under `rtl` it is
 * mirrored against the stage width. Returns `{ ok: true, rect, source, space }`, or `{ ok: false, reason }` with
 * `"css-placement"` (a length only CSS can resolve) or `"no-stage"` (centering or `rtl` needs the
 * stage size and none was given). Never throws.
 *
 * @param {{ x: number|string, y: number|string, width: number, height: number }} placement
 * @param {{ width: number, height: number }} [stage] the stage's size
 * @param {{ direction?: "ltr"|"rtl" }} [options]
 */
export const resolvePlacement = (placement, stage, { direction = "ltr" } = {}) => {
  if (!placement || !finite(placement.width) || !finite(placement.height)) return unavailable("css-placement");
  const x = coordinate(placement.x, placement.width, stage?.width);
  const y = coordinate(placement.y, placement.height, stage?.height);
  if (x === null || y === null) return unavailable("css-placement");
  if (Number.isNaN(x) || Number.isNaN(y)) return unavailable("no-stage");
  if (rtl(direction) && !finite(stage?.width)) return unavailable("no-stage");
  const left = rtl(direction) ? stage.width - x - placement.width : x;
  return available({ x: left, y, width: placement.width, height: placement.height }, "placement");
};

/**
 * The numeric rectangle of a window in its stage's space, or the reason there is none. Order of answers:
 *
 * 1. a `measured` rect (the renderer's `measure()`), exact and preferred over everything but `not-shown`: `source: "measured"`;
 * 2. a floating window's requested placement, resolved against `stage`: `source: "placement"`;
 * 3. a maximized or fullscreen window's stage rectangle (needs `stage`): `source: "stage"`;
 * 4. otherwise `{ ok: false, reason }`: `"unknown-window"`, `"not-shown"` (minimized, popped out, on
 *    another workspace or hidden in the scratchpad: nothing is mounted), `"tiled"` (CSS decides, only a
 *    measurement knows), `"css-positioned"` (centred dialogs, anchored popovers and notifications are placed by
 *    CSS), `"css-placement"` (a CSS length in `placement`) or `"no-stage"` (the stage size is required). The manager adds
 *    `"foreign-reference"` for a reference that belongs to another manager.
 *
 * `not-shown` outranks a measurement (a window nothing is mounted for has no rectangle, whatever a stale
 * measurement says). With `stale: true` (the manager sets it while a render commit is still pending, so the
 * measurement describes the previous state) the measurement is ignored and the answer carries `stale: true`.
 *
 * @param {object} state
 * @param {string} id
 * @param {{ measured?: Record<string, object>, stage?: { width: number, height: number }, stale?: boolean }} [options]
 */
export const windowGeometry = (state, id, { measured, stage, stale = false } = {}) => {
  const win = state?.windows?.[id];
  if (!win) return unavailable("unknown-window");
  if (!isVisible(state, id)) return unavailable("not-shown");
  const m = measured?.[id];
  const usable = m && [m.x, m.y, m.width, m.height].every(finite);
  if (usable && !stale) return available({ x: m.x, y: m.y, width: m.width, height: m.height }, "measured");
  const answer = placed(state, win, id, stage);
  return usable && stale ? { ...answer, stale: true } : answer;
};

/**
 * What decides where a window is, as a stable word: `"stage"` (maximized or fullscreen: the whole stage), `"layout"` (a
 * tiled window: its workspace's layout), `"css"` (a dialog, sheet or notification, and an anchored popover, menu or
 * tooltip: CSS positions it) or `"placement"` (a floating window: its own `placement`). Pure.
 */
export const positionedBy = (state, win) => {
  if (win.status === "maximized" || win.status === "fullscreen") return "stage";
  if (inTiledBase(state, win)) return "layout";
  // Mirrors `derive`'s presentFloating: a popover, menu or tooltip is anchored only to `anchor.to` or a *visible* parent.
  const anchored = win.anchor?.to || (win.parent && isVisible(state, win.parent));
  const positioned = win.role === "dialog" || win.role === "sheet" || win.role === "notification" || (["popover", "menu", "tooltip"].includes(win.role) && anchored);
  return positioned ? "css" : "placement";
};

/** The answer without a measurement: stage rectangle, CSS-decided, or the resolved placement. */
const placed = (state, win, id, stage) => {
  const how = positionedBy(state, win);
  if (how === "stage") return finite(stage?.width) && finite(stage?.height) ? available({ x: 0, y: 0, width: stage.width, height: stage.height }, "stage") : unavailable("no-stage");
  if (how === "layout") return unavailable("tiled");
  if (how === "css") return unavailable("css-positioned");
  return resolvePlacement(win.placement, stage, { direction: state.config?.direction });
};

// ------------------------------------------------------------------ physical and logical edges

/** Under `rtl` the mirror needs the stage width: say so plainly instead of failing on `undefined.width`. */
const needStage = (stage, direction, name) => {
  if (rtl(direction) && !finite(stage?.width)) throw new TypeError(`${name}() needs the stage size ({ width, height }) under rtl.`);
};

/** The physical edge (`left`, `right`, `top`, `bottom`) a logical edge is on in a given direction. */
export const physicalEdge = (edge, direction = "ltr") =>
  ({ "inline-start": rtl(direction) ? "right" : "left", "inline-end": rtl(direction) ? "left" : "right", "block-start": "top", "block-end": "bottom" })[edge];

/** The logical edge (`inline-start`, ...) a physical edge is, in a given direction. */
export const logicalEdge = (edge, direction = "ltr") =>
  ({ left: rtl(direction) ? "inline-end" : "inline-start", right: rtl(direction) ? "inline-start" : "inline-end", top: "block-start", bottom: "block-end" })[edge];

/** The coordinates of a rectangle's four sides in its own space: `{ left, right, top, bottom }`. */
export const physicalEdges = (rect) => ({ left: rect.x, right: rect.x + rect.width, top: rect.y, bottom: rect.y + rect.height });

/**
 * A rectangle's logical edges as insets from the same-named edges of the stage: `inlineStart` is what a
 * placement's `x` means, `blockStart` is `y`. `rect` is physical (left-origin) and `stage` gives the size.
 */
export const logicalEdges = (rect, stage, direction = "ltr") => {
  needStage(stage, direction, "logicalEdges");
  const physical = physicalEdges(rect);
  return {
    inlineStart: rtl(direction) ? stage.width - physical.right : physical.left,
    inlineEnd: rtl(direction) ? physical.left : stage.width - physical.right,
    blockStart: physical.top,
    blockEnd: stage.height - physical.bottom,
  };
};

/**
 * The same rectangle with `x` flipped between measuring from the left edge (physical, what `measure()` and
 * `getBoundingClientRect` report) and from the inline-start edge (logical, what `placement.x` means). The
 * two are the same under `ltr` and mirror images under `rtl`, so this is its own inverse.
 */
export const mirrorInline = (rect, stage, direction = "ltr") => {
  needStage(stage, direction, "toLogicalRect/toPhysicalRect");
  return rtl(direction) ? { ...rect, x: stage.width - rect.x - rect.width } : { ...rect };
};

/** A physical (left-origin) rectangle as a placement-style rectangle whose `x` is from the inline-start edge. */
export const toLogicalRect = mirrorInline;
/** The inverse of `toLogicalRect`. */
export const toPhysicalRect = mirrorInline;

// ------------------------------------------------------------------ coordinate spaces

export const COORDINATE_SPACES = Object.freeze(["stage", "output", "viewport", "desktop"]);

const isHook = (value) => value && typeof value.toStage === "function";

/** Normalize a viewport description (`{ x, y, scale }` or a `coordinates` hook) to `{ x, y, scale }`. */
const viewportOf = (viewport) => {
  if (viewport == null) return { x: 0, y: 0, scale: 1 };
  if (isHook(viewport)) {
    const origin = viewport.toStage(0, 0);
    const scale = typeof viewport.scale === "function" ? Number(viewport.scale()) : 1 / (viewport.toStage(1, 0).x - origin.x);
    const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
    return { x: -origin.x * s, y: -origin.y * s, scale: s };
  }
  const scale = viewport.scale ?? 1;
  if (!finite(scale) || scale <= 0) throw new TypeError("A viewport scale must be a positive finite number.");
  return { x: viewport.x ?? 0, y: viewport.y ?? 0, scale };
};

/**
 * Conversions between the four coordinate spaces a window rectangle can live in. All are physical (left-origin)
 * and use translation and a uniform scale only (the limit of the renderer's `coordinates` hook).
 *
 * - **stage**: the stage element's own CSS pixels, origin at its top-left. A floating window's placement and
 *   `measure()` are in stage units (`placement.x` is then flipped under `rtl`; see `toLogicalRect`).
 * - **output**: the space of one output's stage. Every output has its own stage, so this is the same axes and units
 *   as `stage`; the name exists for calls that say which output they mean.
 * - **viewport**: client pixels (`getBoundingClientRect`, pointer events): `viewport = offset + scale * stage`.
 * - **desktop**: one plane shared by every output (and by an application's pannable canvas): `desktop = origin +
 *   stage`, where `origin` is the output's position in the arrangement.
 *
 * @param {{ outputs?: Record<string, { desktop?: {x:number,y:number}, viewport?: object }>, output?: string }} [options]
 *   per-output `desktop` origin and `viewport` transform (`{ x, y, scale }` or a `coordinates` hook); `output` is
 *   the default output for calls that omit one
 */
export const createCoordinateSpaces = ({ outputs = {}, output: defaultOutput } = {}) => {
  const ids = Object.keys(outputs);
  const resolveOutput = (id) => {
    const key = id ?? defaultOutput ?? (ids.length === 1 ? ids[0] : undefined);
    if (key === undefined) {
      if (ids.length === 0) return { desktop: { x: 0, y: 0 }, viewport: viewportOf(null) };
      throw new TypeError("Which output? Pass { output } (several are configured and none is the default).");
    }
    const config = outputs[key];
    if (config === undefined && ids.length > 0) throw new TypeError(`Unknown output "${key}".`);
    return { desktop: { x: config?.desktop?.x ?? 0, y: config?.desktop?.y ?? 0 }, viewport: viewportOf(config?.viewport) };
  };
  const check = (space) => {
    if (!COORDINATE_SPACES.includes(space)) throw new TypeError(`Unknown coordinate space "${space}".`);
  };
  /** A point from `from` to `to`, going through stage space. */
  const convert = (point, from, to, { output } = {}) => {
    check(from);
    check(to);
    const o = resolveOutput(output);
    let stage;
    if (from === "stage" || from === "output") stage = { x: point.x, y: point.y };
    else if (from === "viewport") stage = { x: (point.x - o.viewport.x) / o.viewport.scale, y: (point.y - o.viewport.y) / o.viewport.scale };
    else stage = { x: point.x - o.desktop.x, y: point.y - o.desktop.y };
    if (to === "stage" || to === "output") return stage;
    if (to === "viewport") return { x: o.viewport.x + stage.x * o.viewport.scale, y: o.viewport.y + stage.y * o.viewport.scale };
    return { x: o.desktop.x + stage.x, y: o.desktop.y + stage.y };
  };
  /** A rectangle between spaces. Position converts as a point; size scales only across the viewport. */
  const convertRect = (rect, from, to, options = {}) => {
    const topLeft = convert(rect, from, to, options);
    const o = resolveOutput(options.output);
    const scaleOf = (space) => (space === "viewport" ? o.viewport.scale : 1);
    const factor = scaleOf(to) / scaleOf(from);
    return { x: topLeft.x, y: topLeft.y, width: rect.width * factor, height: rect.height * factor };
  };
  return Object.freeze({ convert, convertRect });
};
